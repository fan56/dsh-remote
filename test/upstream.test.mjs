import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, chmod } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  InProcessUpstream,
  ManagedWebUpstream,
  PROXY_AUTH_HEADER,
  UPSTREAM_CHILD_ENV,
  apply,
  resolveDshSpawn,
  resolveUpstreamMode,
} from '../lib/index.js'

test('resolveUpstreamMode selects in-process for web and managed-web for desktop/headless', () => {
  const webCtx = {
    get(key) {
      if (key === 'profileContext') return { name: 'web' }
      if (key === 'webServer') return { host: '127.0.0.1', port: 3080, protocol: 'http:' }
      if (key === 'webApp') return { getAdvertisedUrl: () => 'http://127.0.0.1:3080/' }
      if (key === 'connection') return { createPeer: () => ({ id: 'p1', signal: new AbortController().signal, dispose: async () => {} }) }
      if (key === 'connection.authentication') return { register: () => () => {} }
      return undefined
    },
  }
  assert.equal(resolveUpstreamMode('auto', webCtx), 'in-process')
  assert.equal(resolveUpstreamMode('managed-web', webCtx), 'managed-web')

  const desktopCtx = {
    get(key) {
      if (key === 'profileContext') return { name: 'desktop' }
      return webCtx.get(key)
    },
  }
  assert.equal(resolveUpstreamMode('auto', desktopCtx), 'managed-web')
  assert.equal(resolveUpstreamMode('in-process', desktopCtx), 'in-process')
})

test('InProcessUpstream authenticates HMAC headers, rejects tampered values, and disposes peers', async () => {
  let registeredProvider = null
  const disposedPeers = []
  let seq = 0

  const ctx = {
    get(key) {
      if (key === 'webServer') return { host: '::ffff:127.0.0.1', port: 3080, protocol: 'http:' }
      if (key === 'connection') {
        return {
          createPeer() {
            const ac = new AbortController()
            const id = `peer-${++seq}`
            return {
              id,
              signal: ac.signal,
              async dispose() {
                disposedPeers.push(id)
                ac.abort()
              },
            }
          },
        }
      }
      if (key === 'connection.authentication') {
        return {
          register(provider) {
            registeredProvider = provider
            return () => { registeredProvider = null }
          },
        }
      }
      return undefined
    },
  }

  const upstream = new InProcessUpstream(ctx)
  assert.equal(upstream.endpoint.host, '127.0.0.1')
  assert.equal(upstream.endpoint.port, 3080)
  assert.ok(registeredProvider !== null)

  const headers = await upstream.getAuthHeaders('dev-1')
  const peer = registeredProvider.authenticate({
    headers,
    socket: { remoteAddress: '127.0.0.1', destroyed: false },
  })
  assert.equal(peer?.id, 'peer-1')

  // Reject non-loopback remoteAddress and tampered HMAC.
  assert.equal(registeredProvider.authenticate({
    headers,
    socket: { remoteAddress: '192.168.1.99', destroyed: false },
  }), undefined)
  assert.equal(registeredProvider.authenticate({
    headers: { [PROXY_AUTH_HEADER]: `${headers[PROXY_AUTH_HEADER]}x` },
    socket: { remoteAddress: '127.0.0.1', destroyed: false },
  }), undefined)

  upstream.revokeDevice('dev-1')
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(disposedPeers, ['peer-1'])

  await upstream.dispose()
  assert.equal(registeredProvider, null)
})

test('ManagedWebUpstream spawns guarded child, mints cookie per device, and terminates cleanly', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-remote-managed-'))
  const stub = path.join(dir, 'fake-dsh.mjs')
  await writeFile(stub, `#!/usr/bin/env node
import http from 'node:http'
if (process.env.${UPSTREAM_CHILD_ENV} !== '1') {
  console.error('missing recursion guard')
  process.exit(2)
}
const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  if (url.pathname === '/' && url.searchParams.get('token') === 'secret-tok') {
    res.writeHead(303, {
      location: './',
      'set-cookie': 'dsh-auth-test=cookie-val-1; HttpOnly; SameSite=Strict',
    })
    res.end()
    return
  }
  res.writeHead(200)
  res.end('ok')
})
server.listen(0, '127.0.0.1', () => {
  const port = server.address().port
  console.log('dsh web: http://127.0.0.1:' + port + '/?token=secret-tok')
})
process.on('SIGTERM', () => {
  server.close(() => process.exit(0))
})
`)
  await chmod(stub, 0o755)

  const upstream = await ManagedWebUpstream.start({
    dshBin: stub,
    profile: 'web',
    startupTimeoutMs: 5000,
    shutdownGraceMs: 1000,
  })
  try {
    assert.equal(upstream.mode, 'managed-web')
    assert.equal(upstream.isAlive(), true)
    assert.ok(upstream.endpoint.port > 0)
    const headers = await upstream.getAuthHeaders('device-a')
    assert.equal(headers.cookie, 'dsh-auth-test=cookie-val-1')
    upstream.onUpstreamSetCookie('device-a', ['dsh-auth-test=cookie-val-2; HttpOnly'])
    assert.equal((await upstream.getAuthHeaders('device-a')).cookie, 'dsh-auth-test=cookie-val-2')
  } finally {
    await upstream.dispose()
  }
  assert.equal(upstream.isAlive(), false)
  await rm(dir, { recursive: true, force: true })
})

test('apply() is an immediate no-op when DSH_REMOTE_UPSTREAM_CHILD=1', () => {
  const prev = process.env[UPSTREAM_CHILD_ENV]
  process.env[UPSTREAM_CHILD_ENV] = '1'
  let touched = false
  try {
    apply({
      get() { touched = true; return undefined },
      inject() { touched = true },
      on() { touched = true },
      effect() { touched = true },
    }, {})
    assert.equal(touched, false)
  } finally {
    if (prev === undefined) delete process.env[UPSTREAM_CHILD_ENV]
    else process.env[UPSTREAM_CHILD_ENV] = prev
  }
})

test('resolveDshSpawn finds dsh in fallback dirs for minimal GUI PATH and keeps explicit paths', () => {
  const explicit = resolveDshSpawn('/custom/bin/dsh', { PATH: '/usr/bin:/bin' })
  assert.equal(explicit.command, '/custom/bin/dsh')
  assert.equal(explicit.env.PATH, '/usr/bin:/bin')

  const minimal = resolveDshSpawn('dsh', { PATH: '/usr/bin:/bin' })
  assert.match(minimal.command, /dsh$/)
  if (minimal.command.includes('/')) {
    const dir = path.dirname(minimal.command)
    assert.equal(minimal.env.PATH.split(path.delimiter)[0], dir)
  }
})
