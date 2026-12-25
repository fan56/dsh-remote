#!/usr/bin/env node
/**
 * Live end-to-end smoke test against the installed `@deepseek-ai/dsh` web profile:
 * Runs BOTH HTTP and HTTPS (`self-signed` local Root CA) proxies against a real
 * loopback `dsh --profile web --no-open --host 127.0.0.1 --port 0` child.
 */

import assert from 'node:assert/strict'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { RemoteProxyServer, ManagedWebUpstream, StateStore, resolveTlsMaterial } from '../lib/index.js'
import { RemoteAuthManager } from '../lib/auth.js'

const dshBin = process.env.DSH_BIN || 'dsh'
const profile = process.env.DSH_SMOKE_PROFILE || 'web'
const tempDir = await mkdtemp(path.join(tmpdir(), 'dsh-remote-smoke-'))
let upstream
let childPid

function httpsRequest({ port, ca, path: urlPath, method = 'GET', headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname: '127.0.0.1', port, path: urlPath, method, headers, ca }, (res) => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks),
      }))
    })
    req.once('error', reject)
    req.end()
  })
}

async function runProxySuite({ label, useTls, upstreamTarget }) {
  const auth = new RemoteAuthManager({ store: new StateStore(path.join(tempDir, `state-${label}.json`)) })
  await auth.init()
  const tlsMaterial = useTls
    ? await resolveTlsMaterial({ mode: 'self-signed', tlsDir: path.join(tempDir, 'tls'), sans: ['127.0.0.1'] })
    : undefined

  const proxy = new RemoteProxyServer({
    bindHost: '127.0.0.1',
    port: 0,
    auth,
    upstream: upstreamTarget,
    ...(tlsMaterial === undefined ? {} : {
      tls: { cert: tlsMaterial.cert, key: tlsMaterial.key, caCert: tlsMaterial.caCert },
    }),
    onError: (msg, err) => console.warn(`[smoke:${label}]`, msg, err ?? ''),
  })
  const proxyPort = await proxy.listen()
  const scheme = useTls ? 'https' : 'http'
  const base = `${scheme}://127.0.0.1:${proxyPort}`
  console.log(`[smoke:${label}] proxy listening at ${base}`)

  const req = (urlPath, headers = {}) => useTls
    ? httpsRequest({ port: proxyPort, ca: tlsMaterial.caCert, path: urlPath, headers })
    : fetch(`${base}${urlPath}`, { headers, redirect: 'manual' }).then(async (res) => ({
      status: res.status,
      headers: Object.fromEntries(res.headers.entries()),
      setCookie: res.headers.get('set-cookie') ?? '',
      body: Buffer.from(await res.arrayBuffer()),
    }))

  try {
    // 0. If HTTPS, verify /_remote_auth/ca.crt download.
    if (useTls) {
      const caRes = await req('/_remote_auth/ca.crt')
      assert.equal(caRes.status, 200)
      assert.match(caRes.body.toString('utf8'), /BEGIN CERTIFICATE/)
      console.log(`[smoke:${label}] OK: /_remote_auth/ca.crt -> 200`)
    }

    // 1. Unauthenticated / -> 401.
    const r0 = await req('/')
    assert.equal(r0.status, 401, `expected 401 on unauthenticated /, got ${r0.status}`)
    console.log(`[smoke:${label}] OK: unauthenticated / -> 401`)

    // 2. Token login via ?remote_token=...
    const rLogin = await req(`/?remote_token=${encodeURIComponent(auth.getAccessToken())}`)
    assert.equal(rLogin.status, 303, `expected 303 on token login, got ${rLogin.status}`)
    const setCookie = useTls
      ? String(rLogin.headers['set-cookie']?.[0] ?? '')
      : rLogin.setCookie
    assert.match(setCookie, /dsh_remote_session=/)
    assert.match(setCookie, /HttpOnly/)
    assert.match(setCookie, /SameSite=Lax/)
    if (useTls) assert.match(setCookie, /; Secure\b/)
    const lanCookie = setCookie.split(';', 1)[0]
    console.log(`[smoke:${label}] OK: token login issued dsh_remote_session${useTls ? ' (Secure)' : ''}`)

    // 3. Authenticated / -> 200 with real window.__DSH_BOOT__ HTML and no leaked upstream Set-Cookie.
    const rIndex = await req('/', { cookie: lanCookie })
    assert.equal(rIndex.status, 200, `expected 200 on /, got ${rIndex.status}`)
    assert.equal(rIndex.headers['set-cookie'], undefined, 'upstream Set-Cookie leaked to LAN browser')
    const html = rIndex.body.toString('utf8')
    assert.match(html, /window\.__DSH_BOOT__|__DSH_BOOT__/, 'index.html missing __DSH_BOOT__')
    console.log(`[smoke:${label}] OK: proxied / -> 200 (${html.length} bytes, __DSH_BOOT__ present)`)

    // 4. Fetch a real static asset or plugin bundle from index.html.
    const assetMatch = /(?:src|href)=["'](\.?\/(?:assets|plugins)\/[^"']+)["']/i.exec(html)
    assert.ok(assetMatch, 'could not find /assets/ or /plugins/ URL in index.html')
    const assetPath = assetMatch[1].startsWith('./') ? assetMatch[1].slice(1) : assetMatch[1]
    const rAsset = await req(assetPath, { cookie: lanCookie })
    assert.equal(rAsset.status, 200, `expected 200 on ${assetPath}, got ${rAsset.status}`)
    assert.ok(rAsset.body.byteLength > 0, `asset ${assetPath} was empty`)
    console.log(`[smoke:${label}] OK: proxied ${assetPath} -> 200 (${rAsset.body.byteLength} bytes)`)

    // 5. Real WebSocket (WS / WSS) upgrade to /api/remote.mux -> 101 Switching Protocols.
    const wsKey = Buffer.from('dsh-remote-test!').toString('base64')
    const wsSocket = useTls
      ? tls.connect({ host: '127.0.0.1', port: proxyPort, ca: tlsMaterial.caCert })
      : net.connect(proxyPort, '127.0.0.1')
    await new Promise((resolve, reject) => {
      wsSocket.once(useTls ? 'secureConnect' : 'connect', resolve)
      wsSocket.once('error', reject)
    })
    const wsHeaders = await new Promise((resolve, reject) => {
      let buf = ''
      const timer = setTimeout(() => reject(new Error(`WS handshake timed out; received: ${buf}`)), 8000)
      const onData = (chunk) => {
        buf += chunk.toString('latin1')
        const end = buf.indexOf('\r\n\r\n')
        if (end !== -1) {
          clearTimeout(timer)
          wsSocket.off('data', onData)
          resolve(buf.slice(0, end))
        }
      }
      wsSocket.on('data', onData)
      wsSocket.once('error', (err) => { clearTimeout(timer); reject(err) })
      wsSocket.write([
        'GET /api/remote.mux HTTP/1.1',
        `Host: 127.0.0.1:${proxyPort}`,
        `Origin: ${base}`,
        `Cookie: ${lanCookie}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${wsKey}`,
        'Sec-WebSocket-Version: 13',
        '',
        '',
      ].join('\r\n'))
    })
    assert.match(wsHeaders, /^HTTP\/1\.1 101 /m, `expected 101 Switching Protocols, got:\n${wsHeaders}`)
    wsSocket.resume()
    console.log(`[smoke:${label}] OK: ${useTls ? 'WSS' : 'WS'} /api/remote.mux -> 101 Switching Protocols`)

    // 6. Kick device -> WS closes immediately and next request gets 401.
    const wsClosed = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WS socket did not close after kick')), 3000)
      wsSocket.once('close', () => { clearTimeout(timer); resolve() })
    })
    const devices = auth.listDevices()
    assert.equal(devices.length, 1)
    assert.equal(auth.kickDevice(devices[0].id), true)
    await wsClosed
    console.log(`[smoke:${label}] OK: kickDevice closed live ${useTls ? 'WSS' : 'WS'} socket immediately`)

    const rAfterKick = await req('/api/remote.mux', { cookie: lanCookie, accept: 'application/json' })
    assert.equal(rAfterKick.status, 401, `expected 401 after kick, got ${rAfterKick.status}`)
    console.log(`[smoke:${label}] OK: post-kick request -> 401`)
  } finally {
    await proxy.close().catch(() => undefined)
  }
}

try {
  console.log(`[smoke] starting real ManagedWebUpstream (${dshBin} --profile ${profile})...`)
  upstream = await ManagedWebUpstream.start({
    dshBin,
    profile,
    startupTimeoutMs: Number(process.env.DSH_SMOKE_TIMEOUT_MS) || 60_000,
    shutdownGraceMs: 4_000,
  })
  childPid = upstream.pid
  console.log(`[smoke] upstream ready at http://${upstream.endpoint.host}:${upstream.endpoint.port} (pid=${childPid})`)

  await runProxySuite({ label: 'http', useTls: false, upstreamTarget: upstream })
  await runProxySuite({ label: 'https', useTls: true, upstreamTarget: upstream })
} finally {
  if (upstream !== undefined) await upstream.dispose().catch(() => undefined)
  await rm(tempDir, { recursive: true, force: true })
}

if (childPid !== undefined) {
  let alive = false
  try {
    process.kill(childPid, 0)
    alive = true
  } catch {
    alive = false
  }
  assert.equal(alive, false, `managed upstream child pid ${childPid} is still alive after dispose`)
  console.log(`[smoke] OK: managed upstream child pid=${childPid} exited cleanly`)
}
console.log('[smoke] ALL HTTP + HTTPS CHECKS PASSED')
