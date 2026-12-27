import test from 'node:test'
import assert from 'node:assert/strict'
import { PANEL_ENDPOINTS, registerPanelRpc } from '../lib/panel-rpc.js'

function makeEnv(overrides = {}) {
  const routes = new Map()
  const baseStatus = {
    version: '0.1.0',
    state: 'running',
    enabled: true,
    configuredMode: 'auto',
    upstreamMode: 'in-process',
    upstreamProfile: 'web',
    origin: 'http://192.168.1.25:3890',
    port: 3890,
    devices: [],
    ts: Date.now(),
  }
  const calls = []
  const disposers = registerPanelRpc({
    connection: {
      fetch: {
        register(route) {
          routes.set(route.path, route)
          return () => routes.delete(route.path)
        },
      },
    },
  }, {
    getStatus: async () => { calls.push(['status']); return baseStatus },
    toggle: async (enabled) => { calls.push(['toggle', enabled]); return { ...baseStatus, enabled } },
    rotateToken: async (revoke) => { calls.push(['rotate', revoke]); return baseStatus },
    createQrTicket: async () => { calls.push(['qr', 'create']); return baseStatus },
    cancelQrTicket: async () => { calls.push(['qr', 'cancel']); return baseStatus },
    kickDevice: async (id) => { calls.push(['kick', id]); return { kicked: true, status: baseStatus } },
    kickAllDevices: async () => { calls.push(['kick-all']); return { kicked: 2, status: baseStatus } },
    restart: async () => { calls.push(['restart']); return baseStatus },
    getConfigEntry: () => ({ id: 'dsh-remote' }),
    editConfig: async (_entry, change) => { calls.push(['edit', change({ upstreamMode: 'auto' })]) },
    ...overrides,
  })

  const call = async (endpoint, payload = {}) => {
    const route = routes.get(`/api/dsh-remote/${endpoint}`)
    assert.ok(route, `missing route for ${endpoint}`)
    const res = await route.fetch(new Request(`http://127.0.0.1/api/dsh-remote/${endpoint}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'r-1', method: `dsh-remote/${endpoint}`, payload }),
    }))
    return { status: res.status, json: await res.json() }
  }

  return { routes, calls, disposers, call }
}

test('panel-rpc registers all 8 endpoints and enforces envelope & payload validation', async () => {
  const env = makeEnv()
  assert.equal(env.routes.size, PANEL_ENDPOINTS.length)

  assert.equal((await env.call('status', {})).json.result.ok, true)
  assert.equal((await env.call('toggle', { enabled: false })).json.result.value.enabled, false)
  assert.equal((await env.call('toggle', { enabled: 'bad' })).json.result.ok, false)
  assert.equal((await env.call('rotate-token', { revokeSessions: true })).json.result.ok, true)
  assert.equal((await env.call('qr-ticket', { action: 'create' })).json.result.ok, true)
  assert.equal((await env.call('qr-ticket', { action: 'cancel' })).json.result.ok, true)
  assert.equal((await env.call('kick-device', { deviceId: 'dev-1' })).json.result.value.kicked, true)
  assert.equal((await env.call('kick-all', {})).json.result.value.kicked, 2)
  assert.equal((await env.call('restart', {})).json.result.ok, true)

  // config/write accepts identity keys and rejects volatile keys.
  assert.equal((await env.call('config/write', { key: 'upstreamMode', value: 'managed-web' })).json.result.ok, true)
  assert.equal((await env.call('config/write', { key: 'port', value: 4000 })).json.result.ok, false)

  // Reject wrong content type.
  const route = env.routes.get('/api/dsh-remote/status')
  const badType = await route.fetch(new Request('http://127.0.0.1/api/dsh-remote/status', {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: '{}',
  }))
  assert.equal(badType.status, 415)

  // Disposers unregister routes cleanly.
  for (const d of env.disposers) d()
  assert.equal(env.routes.size, 0)
})

test('65 qr-ticket RPC reports not_running and address_unreachable errors', async () => {
  const runningStatus = {
    version: '0.2.0',
    state: 'running',
    enabled: true,
    configuredMode: 'auto',
    upstreamMode: 'in-process',
    upstreamProfile: 'web',
    origin: 'http://fakebox.tailfake.ts.net:3890',
    tokenLoginUrl: 'http://fakebox.tailfake.ts.net:3890/?token=fixture-token',
    port: 3890,
    devices: [],
    candidateUrls: [],
    tailscaleMode: true,
    ts: 1700000000000,
  }
  const tsPlan = { kind: 'tailscale', advertisedHost: 'fakebox.tailfake.ts.net' }

  const stoppedEnv = makeEnv({
    createQrTicket: async () => ({ ...runningStatus, state: 'stopped', advertisedReachable: false }),
  })
  const stopped = await stoppedEnv.call('qr-ticket', { action: 'create' })
  assert.equal(stopped.json.result.ok, false)
  assert.equal(stopped.json.result.error.code, 'not_running')
  assert.equal(stopped.json.result.error.message, 'dsh-remote is not running.')

  const unreachableStatus = {
    ...runningStatus,
    advertisedReachable: false,
    unreachableReason: 'address-gone',
    tailscalePlan: tsPlan,
    candidateUrls: ['http://192.168.50.10:3890', 'http://100.64.10.2:3890'],
  }
  const unreachableEnv = makeEnv({
    createQrTicket: async () => unreachableStatus,
  })
  const unreachable = await unreachableEnv.call('qr-ticket', { action: 'create' })
  assert.equal(unreachable.json.result.ok, false)
  assert.equal(unreachable.json.result.error.code, 'address_unreachable')
  assert.equal(
    unreachable.json.result.error.message,
    'dsh-remote is running, but its advertised address fakebox.tailfake.ts.net is unreachable (address-gone). Try: http://192.168.50.10:3890, http://100.64.10.2:3890. Run /remote status for details.',
  )
  assert.match(unreachable.json.result.error.message, /192\.168\.50\.10:3890/)
  assert.match(unreachable.json.result.error.message, /100\.64\.10\.2:3890/)

  const noCandidateEnv = makeEnv({
    createQrTicket: async () => ({ ...unreachableStatus, candidateUrls: [] }),
  })
  const noCandidate = await noCandidateEnv.call('qr-ticket', { action: 'create' })
  assert.equal(noCandidate.json.result.ok, false)
  assert.equal(noCandidate.json.result.error.code, 'address_unreachable')
  assert.match(noCandidate.json.result.error.message, /\/remote restart/)
  assert.match(noCandidate.json.result.error.message, /No alternative address is available\./)
  assert.equal(
    noCandidate.json.result.error.message,
    'dsh-remote is running, but its advertised address fakebox.tailfake.ts.net is unreachable (address-gone). No alternative address is available. Run /remote restart to re-detect.',
  )
})

test('R8 qr-ticket create with Tailscale mode off and not running matches v0.2.0 ok result', async () => {
  const stoppedStatus = {
    version: '0.2.0',
    state: 'stopped',
    enabled: false,
    configuredMode: 'auto',
    upstreamMode: undefined,
    upstreamProfile: 'web',
    origin: undefined,
    port: undefined,
    devices: [],
    candidateUrls: [],
    tailscaleMode: false,
    ts: 1700000000000,
  }
  const env = makeEnv({ createQrTicket: async () => stoppedStatus })
  const result = await env.call('qr-ticket', { action: 'create' })
  assert.equal(result.json.result.ok, true)
  assert.notEqual(result.json.result.value.tailscaleMode, true)
  assert.equal(result.json.result.value.state, 'stopped')
})

test('R9 qr-ticket create with Tailscale mode on and not running throws not_running', async () => {
  const stoppedStatus = {
    version: '0.2.0',
    state: 'stopped',
    enabled: false,
    configuredMode: 'auto',
    upstreamMode: undefined,
    upstreamProfile: 'web',
    origin: undefined,
    port: undefined,
    devices: [],
    candidateUrls: [],
    tailscaleMode: true,
    ts: 1700000000000,
  }
  const env = makeEnv({ createQrTicket: async () => stoppedStatus })
  const result = await env.call('qr-ticket', { action: 'create' })
  assert.equal(result.json.result.ok, false)
  assert.equal(result.json.result.error.code, 'not_running')
  assert.equal(result.json.result.error.message, 'dsh-remote is not running.')
})
