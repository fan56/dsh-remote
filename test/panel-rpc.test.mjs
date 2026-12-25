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
