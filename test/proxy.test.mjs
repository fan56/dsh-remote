import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { RemoteProxyServer, StateStore, resolveTlsMaterial } from '../lib/index.js'
import { RemoteAuthManager } from '../lib/auth.js'

function wsAcceptKey(key) {
  return createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
}

function encodeWsTextFrame(text) {
  const payload = Buffer.from(text, 'utf8')
  return Buffer.concat([Buffer.from([0x81, payload.byteLength]), payload])
}

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return server.address().port
}

async function close(server) {
  server.closeAllConnections?.()
  await new Promise((resolve) => server.close(() => resolve()))
}

test('RemoteProxyServer gates HTTP, rewrites headers, streams SSE, tunnels WS, and drops sockets on kick', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-remote-proxy-'))
  let seenHeaders = null
  const setCookiesReceived = []

  const upstreamServer = http.createServer((req, res) => {
    seenHeaders = req.headers
    if (req.url === '/echo') {
      const chunks = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => {
        res.writeHead(200, {
          'content-type': 'application/json',
          'set-cookie': 'dsh-auth-secret=upstream-only; HttpOnly; SameSite=Strict',
        })
        res.end(JSON.stringify({
          host: req.headers.host,
          origin: req.headers.origin,
          cookie: req.headers.cookie,
          spoofed: req.headers['x-dsh-remote-proxy-auth'],
          fetchSite: req.headers['sec-fetch-site'],
          body: Buffer.concat(chunks).toString('utf8'),
        }))
      })
      return
    }
    if (req.url === '/redirect') {
      const port = upstreamServer.address().port
      res.writeHead(302, { location: `http://127.0.0.1:${port}/target?a=1` })
      res.end()
      return
    }
    if (req.url === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: first\n\n')
      setTimeout(() => {
        res.write('data: second\n\n')
        res.end()
      }, 30)
      return
    }
    res.writeHead(404)
    res.end('nope')
  })

  const upstreamWsSockets = new Set()
  upstreamServer.on('upgrade', (req, socket) => {
    if (req.url !== '/api/remote.mux' || req.headers['x-dsh-remote-proxy-auth'] !== 'proxy-trusted') {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    upstreamWsSockets.add(socket)
    socket.once('close', () => upstreamWsSockets.delete(socket))
    socket.once('end', () => socket.destroy())
    socket.once('error', () => socket.destroy())
    const key = req.headers['sec-websocket-key']
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${wsAcceptKey(key)}`,
      '',
      '',
    ].join('\r\n'))
    socket.on('data', (chunk) => {
      if (chunk.byteLength > 2) socket.write(encodeWsTextFrame('pong'))
    })
  })

  const upstreamPort = await listen(upstreamServer)
  const auth = new RemoteAuthManager({ store: new StateStore(path.join(dir, 'state.json')) })
  await auth.init()

  const proxy = new RemoteProxyServer({
    bindHost: '127.0.0.1',
    port: 0,
    auth,
    upstream: {
      mode: 'in-process',
      endpoint: { protocol: 'http:', host: '127.0.0.1', port: upstreamPort },
      async getAuthHeaders() { return { 'x-dsh-remote-proxy-auth': 'proxy-trusted' } },
      onUpstreamSetCookie(deviceId, list) { setCookiesReceived.push({ deviceId, list }) },
      revokeDevice() {},
      async dispose() {},
    },
  })
  const proxyPort = await proxy.listen()
  const base = `http://127.0.0.1:${proxyPort}`

  try {
    // 1. Unauthenticated access rejected with 401.
    const unauthHtml = await fetch(`${base}/`)
    assert.equal(unauthHtml.status, 401)
    assert.match(await unauthHtml.text(), /_remote_auth\/login/)

    const unauthApi = await fetch(`${base}/echo`, { headers: { accept: 'application/json' } })
    assert.equal(unauthApi.status, 401)

    // 2. Token login via GET /?remote_token=...
    const loginRes = await fetch(`${base}/?remote_token=${encodeURIComponent(auth.getAccessToken())}`, { redirect: 'manual' })
    assert.equal(loginRes.status, 303)
    assert.equal(loginRes.headers.get('location'), '/')
    const setCookie = loginRes.headers.get('set-cookie') ?? ''
    assert.match(setCookie, /dsh_remote_session=/)
    assert.match(setCookie, /SameSite=Lax/)
    const lanCookie = setCookie.split(';', 1)[0]

    // 3. Header sanitization + upstream Set-Cookie stripping + POST body forwarding.
    const echoRes = await fetch(`${base}/echo`, {
      method: 'POST',
      headers: {
        cookie: `${lanCookie}; extra=leak`,
        origin: base,
        'x-dsh-remote-proxy-auth': 'evil-spoof',
        'content-type': 'text/plain',
      },
      body: 'hello-proxy',
    })
    assert.equal(echoRes.status, 200)
    assert.equal(echoRes.headers.get('set-cookie'), null)
    const echoed = await echoRes.json()
    assert.equal(echoed.host, `127.0.0.1:${upstreamPort}`)
    assert.equal(echoed.origin, `http://127.0.0.1:${upstreamPort}`)
    assert.equal(echoed.cookie, undefined)
    assert.equal(echoed.spoofed, 'proxy-trusted')
    assert.equal(echoed.fetchSite, 'same-origin')
    assert.equal(echoed.body, 'hello-proxy')
    assert.equal(setCookiesReceived.length, 1)

    // 4. Loopback Location header rewritten to relative URL.
    const redirRes = await fetch(`${base}/redirect`, {
      headers: { cookie: lanCookie },
      redirect: 'manual',
    })
    assert.equal(redirRes.status, 302)
    assert.equal(redirRes.headers.get('location'), '/target?a=1')

    // 5. SSE streaming arrives incrementally.
    const sseRes = await fetch(`${base}/events`, { headers: { cookie: lanCookie } })
    assert.equal(sseRes.status, 200)
    const sseText = await sseRes.text()
    assert.match(sseText, /data: first/)
    assert.match(sseText, /data: second/)
    assert.ok(seenHeaders !== null)

    // 6. WebSocket bidirectional tunnel + immediate drop on kick.
    const wsKey = Buffer.from('0123456789abcdef').toString('base64')
    const socket = net.connect(proxyPort, '127.0.0.1')
    await new Promise((resolve) => socket.once('connect', resolve))
    let received = Buffer.alloc(0)
    const pongPromise = new Promise((resolve, reject) => {
      const onData = (chunk) => {
        received = Buffer.concat([received, chunk])
        if (received.toString('latin1').includes('101 Switching Protocols') && received.includes(Buffer.from('pong'))) {
          socket.off('data', onData)
          resolve()
        }
      }
      socket.on('data', onData)
      socket.once('error', reject)
    })
    socket.write([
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
    await new Promise((resolve) => setTimeout(resolve, 40))
    socket.write(Buffer.from([0x81, 0x82, 0x00, 0x00, 0x00, 0x00, 0x68, 0x69]))
    await pongPromise
    socket.resume()

    const closedPromise = new Promise((resolve) => socket.once('close', resolve))
    const devices = auth.listDevices()
    assert.equal(devices.length, 1)
    assert.equal(auth.kickDevice(devices[0].id), true)
    await closedPromise

    // 7. Subsequent request with kicked cookie gets 401.
    const afterKick = await fetch(`${base}/echo`, { headers: { cookie: lanCookie, accept: 'application/json' } })
    assert.equal(afterKick.status, 401)
  } finally {
    await proxy.close()
    for (const s of upstreamWsSockets) s.destroy()
    await close(upstreamServer)
    await rm(dir, { recursive: true, force: true })
  }
})

test('RemoteProxyServer supports single-use QR redeem endpoint', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-remote-qr-'))
  const upstreamServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('upstream-ok')
  })
  const upstreamPort = await listen(upstreamServer)
  const auth = new RemoteAuthManager({ store: new StateStore(path.join(dir, 'state.json')) })
  await auth.init()

  const proxy = new RemoteProxyServer({
    bindHost: '127.0.0.1',
    port: 0,
    auth,
    upstream: {
      mode: 'in-process',
      endpoint: { protocol: 'http:', host: '127.0.0.1', port: upstreamPort },
      async getAuthHeaders() { return {} },
      revokeDevice() {},
      async dispose() {},
    },
  })
  const proxyPort = await proxy.listen()
  const base = `http://127.0.0.1:${proxyPort}`

  try {
    const ticket = auth.createQrTicket(base, 60_000)
    const rawTicket = new URL(ticket.url).hash.slice(1)

    const qrPage = await fetch(`${base}/_remote_auth/qr`)
    assert.equal(qrPage.status, 200)
    assert.match(await qrPage.text(), /\/_remote_auth\/redeem/)

    const okRes = await fetch(`${base}/_remote_auth/redeem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ ticket: rawTicket }),
    })
    assert.equal(okRes.status, 200)
    const cookie = (okRes.headers.get('set-cookie') ?? '').split(';', 1)[0]
    assert.match(cookie, /^dsh_remote_session=/)

    const replayRes = await fetch(`${base}/_remote_auth/redeem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ ticket: rawTicket }),
    })
    assert.equal(replayRes.status, 401)

    const authed = await fetch(`${base}/`, { headers: { cookie } })
    assert.equal(authed.status, 200)
    assert.equal(await authed.text(), 'upstream-ok')
  } finally {
    await proxy.close()
    await close(upstreamServer)
    await rm(dir, { recursive: true, force: true })
  }
})

test('RemoteProxyServer serves HTTPS with Secure cookies, CA download, and WSS tunneling', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-remote-https-'))
  const upstreamServer = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end(`upstream:${req.url}`)
  })
  const upstreamWsSockets = new Set()
  upstreamServer.on('upgrade', (req, socket) => {
    upstreamWsSockets.add(socket)
    socket.once('close', () => upstreamWsSockets.delete(socket))
    socket.once('end', () => socket.destroy())
    socket.once('error', () => socket.destroy())
    const key = req.headers['sec-websocket-key']
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${wsAcceptKey(key)}`,
      '',
      '',
    ].join('\r\n'))
    socket.on('data', (chunk) => {
      if (chunk.byteLength > 2) socket.write(encodeWsTextFrame('wss-pong'))
    })
  })
  const upstreamPort = await listen(upstreamServer)
  const tlsMaterial = await resolveTlsMaterial({
    mode: 'self-signed',
    tlsDir: path.join(dir, 'tls'),
    sans: ['127.0.0.1'],
  })
  assert.ok(tlsMaterial?.caCert)
  const auth = new RemoteAuthManager({ store: new StateStore(path.join(dir, 'state.json')) })
  await auth.init()

  const proxy = new RemoteProxyServer({
    bindHost: '127.0.0.1',
    port: 0,
    auth,
    tls: { cert: tlsMaterial.cert, key: tlsMaterial.key, caCert: tlsMaterial.caCert },
    upstream: {
      mode: 'in-process',
      endpoint: { protocol: 'http:', host: '127.0.0.1', port: upstreamPort },
      async getAuthHeaders() { return {} },
      revokeDevice() {},
      async dispose() {},
    },
  })
  const proxyPort = await proxy.listen()
  assert.equal(proxy.protocol, 'https:')

  const httpsReq = (urlPath, opts = {}) => new Promise((resolve, reject) => {
    const req = https.request({
      hostname: '127.0.0.1',
      port: proxyPort,
      path: urlPath,
      method: opts.method ?? 'GET',
      headers: opts.headers,
      ca: tlsMaterial.caCert,
    }, (res) => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }))
    })
    req.once('error', reject)
    if (opts.body !== undefined) req.write(opts.body)
    req.end()
  })

  try {
    // 1. CA certificate download works anonymously with expected MIME.
    const caRes = await httpsReq('/_remote_auth/ca.crt')
    assert.equal(caRes.status, 200)
    assert.equal(caRes.headers['content-type'], 'application/x-x509-ca-cert')
    assert.match(caRes.body, /BEGIN CERTIFICATE/)

    // 2. Token login over HTTPS sets Secure flag on session cookie.
    const loginRes = await httpsReq(`/?remote_token=${encodeURIComponent(auth.getAccessToken())}`)
    assert.equal(loginRes.status, 303)
    const setCookie = String(loginRes.headers['set-cookie']?.[0] ?? '')
    assert.match(setCookie, /dsh_remote_session=/)
    assert.match(setCookie, /HttpOnly/)
    assert.match(setCookie, /SameSite=Lax/)
    assert.match(setCookie, /; Secure\b/)
    const lanCookie = setCookie.split(';', 1)[0]

    // 3. Authenticated HTTPS GET proxies upstream cleanly.
    const getRes = await httpsReq('/hello', { headers: { cookie: lanCookie } })
    assert.equal(getRes.status, 200)
    assert.equal(getRes.body, 'upstream:/hello')

    // 4. WSS upgrade verifies TLS against generated Root CA, exchanges frames, drops on kick.
    const wsKey = Buffer.from('0123456789abcdef').toString('base64')
    const socket = tls.connect({ host: '127.0.0.1', port: proxyPort, ca: tlsMaterial.caCert })
    await new Promise((resolve, reject) => {
      socket.once('secureConnect', resolve)
      socket.once('error', reject)
    })
    let received = Buffer.alloc(0)
    const pongPromise = new Promise((resolve, reject) => {
      const onData = (chunk) => {
        received = Buffer.concat([received, chunk])
        if (received.toString('latin1').includes('101 Switching Protocols') && received.includes(Buffer.from('wss-pong'))) {
          socket.off('data', onData)
          resolve()
        }
      }
      socket.on('data', onData)
      socket.once('error', reject)
    })
    socket.write([
      'GET /api/remote.mux HTTP/1.1',
      `Host: 127.0.0.1:${proxyPort}`,
      `Origin: https://127.0.0.1:${proxyPort}`,
      `Cookie: ${lanCookie}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Key: ${wsKey}`,
      'Sec-WebSocket-Version: 13',
      '',
      '',
    ].join('\r\n'))
    await new Promise((resolve) => setTimeout(resolve, 40))
    socket.write(Buffer.from([0x81, 0x82, 0x00, 0x00, 0x00, 0x00, 0x68, 0x69]))
    await pongPromise
    socket.resume()

    const closedPromise = new Promise((resolve) => socket.once('close', resolve))
    const devices = auth.listDevices()
    assert.equal(devices.length, 1)
    assert.equal(auth.kickDevice(devices[0].id), true)
    await closedPromise
  } finally {
    await proxy.close()
    for (const s of upstreamWsSockets) s.destroy()
    await close(upstreamServer)
    await rm(dir, { recursive: true, force: true })
  }
})

test('RemoteProxyServer accepts explicit listenOptions for dual-stack IPv6 binding', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-remote-listen-opts-'))
  const auth = new RemoteAuthManager({ store: new StateStore(path.join(dir, 'state.json')) })
  await auth.init()
  const proxy = new RemoteProxyServer({
    bindHost: '::',
    port: 0,
    auth,
    listenOptions: { ipv6Only: false },
    upstream: {
      mode: 'in-process',
      endpoint: { protocol: 'http:', host: '127.0.0.1', port: 1 },
      async getAuthHeaders() { return {} },
      revokeDevice() {},
      async dispose() {},
    },
  })
  let proxyPort
  try {
    proxyPort = await proxy.listen()
  } catch (error) {
    if (error?.code === 'EAFNOSUPPORT' || error?.code === 'EADDRNOTAVAIL' || error?.code === 'EPROTONOSUPPORT') {
      await proxy.close()
      await rm(dir, { recursive: true, force: true })
      t.skip(`IPv6 unavailable on this host: ${error.code}`)
      return
    }
    await proxy.close()
    await rm(dir, { recursive: true, force: true })
    throw error
  }
  try {
    assert.equal(proxy.boundHost, '::')
    const res = await fetch(`http://127.0.0.1:${proxyPort}/_remote_auth/login`)
    assert.equal(res.status, 200)
    await res.text()
  } finally {
    await proxy.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('RemoteProxyServer without listenOptions keeps positional listen(port, host, callback) call', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-remote-listen-pos-'))
  const auth = new RemoteAuthManager({ store: new StateStore(path.join(dir, 'state.json')) })
  await auth.init()
  const proxy = new RemoteProxyServer({
    bindHost: '127.0.0.1',
    port: 0,
    auth,
    upstream: {
      mode: 'in-process',
      endpoint: { protocol: 'http:', host: '127.0.0.1', port: 1 },
      async getAuthHeaders() { return {} },
      revokeDevice() {},
      async dispose() {},
    },
  })
  let capturedArgs = null
  const originalListen = proxy.server.listen.bind(proxy.server)
  proxy.server.listen = (...args) => {
    capturedArgs = args
    return originalListen(...args)
  }
  try {
    const port = await proxy.listen()
    assert.equal(typeof port, 'number')
    assert.equal(capturedArgs.length, 3)
    assert.equal(typeof capturedArgs[0], 'number')
    assert.equal(capturedArgs[1], '127.0.0.1')
    assert.equal(typeof capturedArgs[2], 'function')
    assert.equal(proxy.boundHost, '127.0.0.1')
  } finally {
    await proxy.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('RemoteProxyServer surfaces EADDRINUSE without retry and close() is safe afterwards', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-remote-listen-busy-'))
  const blocker = http.createServer()
  const occupiedPort = await listen(blocker)
  const auth = new RemoteAuthManager({ store: new StateStore(path.join(dir, 'state.json')) })
  await auth.init()
  const proxy = new RemoteProxyServer({
    bindHost: '127.0.0.1',
    port: occupiedPort,
    auth,
    upstream: {
      mode: 'in-process',
      endpoint: { protocol: 'http:', host: '127.0.0.1', port: 1 },
      async getAuthHeaders() { return {} },
      revokeDevice() {},
      async dispose() {},
    },
  })
  try {
    await assert.rejects(proxy.listen(), (error) => {
      assert.equal(error.code, 'EADDRINUSE')
      return true
    })
    assert.equal(proxy.port, undefined)
    assert.equal(proxy.boundHost, undefined)
    await proxy.close()
  } finally {
    await close(blocker)
    await rm(dir, { recursive: true, force: true })
  }
})
