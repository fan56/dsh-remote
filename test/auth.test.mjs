import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { StateStore, buildQrSvgData, renderTerminalQr } from '../lib/index.js'
import {
  RemoteAuthManager,
  extractTokenInput,
  isAllowedRemoteRequest,
  parseDeviceLabel,
} from '../lib/auth.js'

test('StateStore persists secrets with 0600 permissions and rotates cleanly', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-remote-auth-'))
  try {
    const file = path.join(dir, 'state.json')
    const store = new StateStore(file)
    const first = await store.load()
    assert.ok(first.accessToken.length >= 32)
    assert.ok(first.cookieSecret.length >= 32)
    const mode = (await stat(file)).mode & 0o777
    assert.equal(mode, 0o600)

    const reloaded = await new StateStore(file).load()
    assert.equal(reloaded.accessToken, first.accessToken)

    const rotated = await store.rotateAccessToken(true)
    assert.notEqual(rotated.accessToken, first.accessToken)
    assert.notEqual(rotated.cookieSecret, first.cookieSecret)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('RemoteAuthManager validates tokens, one-time QR tickets, cookies, kicks, and rotation', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-remote-auth2-'))
  try {
    let clock = 1_700_000_000_000
    const revoked = []
    const auth = new RemoteAuthManager({
      store: new StateStore(path.join(dir, 'state.json')),
      cookieMaxAgeDays: 7,
      onDeviceRevoked: id => revoked.push(id),
      now: () => clock,
    })
    await auth.init()

    const token = auth.getAccessToken()
    const url = auth.getTokenLoginUrl('http://192.168.1.10:3890')
    assert.equal(extractTokenInput(token), token)
    assert.equal(extractTokenInput(url), token)
    assert.equal(auth.verifyAccessToken(token), true)
    assert.equal(auth.verifyAccessToken(url), true)
    assert.equal(auth.verifyAccessToken(`${token}x`), false)
    assert.equal(auth.verifyAccessToken('wrong'), false)

    // QR ticket is single-use and expires strictly.
    const t1 = auth.createQrTicket('http://192.168.1.10:3890', 60_000)
    const raw1 = new URL(t1.url).hash.slice(1)
    assert.equal(auth.redeemQrTicket('wrong'), false)
    assert.equal(auth.redeemQrTicket(raw1), true)
    assert.equal(auth.redeemQrTicket(raw1), false)

    const t2 = auth.createQrTicket('http://192.168.1.10:3890', 60_000)
    const raw2 = new URL(t2.url).hash.slice(1)
    clock += 60_001
    assert.equal(auth.redeemQrTicket(raw2), false)

    // Session cookies + tamper rejection + kick destroying sockets.
    const { session, setCookie } = auth.issueSession({
      ip: '::ffff:192.168.1.50',
      userAgent: 'Mozilla/5.0 (Linux; Android 15) Chrome/131.0 Mobile Safari/537.36',
      authMethod: 'qr',
    })
    assert.match(setCookie, /HttpOnly/)
    assert.match(setCookie, /SameSite=Lax/)
    assert.equal(session.ip, '192.168.1.50')
    assert.equal(session.deviceLabel, 'Chrome · Android')

    const cookiePair = setCookie.split(';', 1)[0]
    assert.equal(auth.authenticateHeaders({ cookie: cookiePair })?.id, session.id)
    assert.equal(auth.authenticateHeaders({ cookie: `${cookiePair}tampered` }), undefined)

    const fakeSocket = new EventEmitter()
    let destroyed = false
    fakeSocket.destroy = () => { destroyed = true }
    auth.trackSocket(session, fakeSocket)
    assert.equal(auth.listDevices()[0].activeConnections, 1)

    assert.equal(auth.kickDevice(session.id), true)
    assert.equal(destroyed, true)
    assert.deepEqual(revoked, [session.id])
    assert.equal(auth.authenticateHeaders({ cookie: cookiePair }), undefined)

    const issued2 = auth.issueSession({ ip: '192.168.1.51', userAgent: 'curl/8.7', authMethod: 'token' })
    const cookie2 = issued2.setCookie.split(';', 1)[0]
    const nextToken = await auth.rotateAccessToken(true)
    assert.notEqual(nextToken, token)
    assert.equal(auth.verifyAccessToken(token), false)
    assert.equal(auth.authenticateHeaders({ cookie: cookie2 }), undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('parseDeviceLabel and CSRF/Origin fence behave accurately', () => {
  assert.equal(parseDeviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) CriOS/131.0'), 'Chrome · iPhone')
  assert.equal(parseDeviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X) Firefox/132.0'), 'Firefox · macOS')
  assert.equal(isAllowedRemoteRequest({ host: '192.168.1.10:3890', 'sec-fetch-site': 'cross-site' }, { method: 'POST' }), false)
  assert.equal(isAllowedRemoteRequest({ host: '192.168.1.10:3890', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' }, { method: 'GET', allowCrossSiteNavigation: true }), true)
  assert.equal(isAllowedRemoteRequest({ host: '192.168.1.10:3890', origin: 'http://evil.example' }, { method: 'GET' }), false)
  assert.equal(isAllowedRemoteRequest({ host: '192.168.1.10:3890', origin: 'http://192.168.1.10:3890' }, { method: 'POST' }), true)
})

test('QR helpers emit valid SVG path data and compact terminal art', () => {
  const url = 'http://192.168.1.25:3890/?remote_token=abc123'
  const svg = buildQrSvgData(url)
  assert.ok(svg.size > 0)
  assert.equal(svg.viewBoxSize, svg.size + svg.quietZone * 2)
  assert.match(svg.path, /^M\d+ \d+h\d+v1h-\d+z/)
  const tty = renderTerminalQr(url)
  assert.ok(tty.includes('\n'))
  assert.match(tty, /[█▀▄]/)
})
