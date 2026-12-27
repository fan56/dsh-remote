import test from 'node:test'
import assert from 'node:assert/strict'
import { X509Certificate } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { RemoteManager, StateStore, resolveConfig } from '../lib/index.js'
import { signatureOf } from '../lib/manager.js'
import { discoverNetworkInterfaces, resolveBindTarget } from '../lib/network.js'

const NOW = 1700000000000

function fakeInterfaces() {
  return {
    en0: [
      {
        address: '192.168.1.10',
        family: 'IPv4',
        internal: false,
        netmask: '255.255.255.0',
        mac: '00:00:00:00:00:00',
        cidr: '192.168.1.10/24',
      },
    ],
    utun9: [
      {
        address: '100.64.1.2',
        family: 'IPv4',
        internal: false,
        netmask: '255.255.255.0',
        mac: '00:00:00:00:00:00',
        cidr: '100.64.1.2/32',
      },
    ],
  }
}

function lanOnlyInterfaces() {
  return { en0: fakeInterfaces().en0 }
}

const facts = {
  backendState: 'Running',
  magicDnsSuffix: 'tailabcd.ts.net',
  selfDnsName: 'machine1.tailabcd.ts.net',
  ipv4: '100.64.1.2',
  ipv6: undefined,
}

function okView(probedAt = NOW) {
  return { kind: 'ok', facts, probedAt }
}

function unavailableView() {
  return { kind: 'unavailable', reason: 'cli-not-found', detail: 'x', probedAt: 1 }
}

function makeRuntime({ view = okView(), facts: cachedFacts = undefined, resolveName } = {}) {
  const calls = { probe: 0, resolveName: 0 }
  return {
    calls,
    cache: { view: undefined, facts: cachedFacts },
    async probe() {
      calls.probe += 1
      return typeof view === 'function' ? view() : view
    },
    async resolveName(name, timeoutMs) {
      calls.resolveName += 1
      return resolveName === undefined ? undefined : resolveName(name, timeoutMs)
    },
  }
}

function makeServerFactory({ failFirstCode } = {}) {
  const servers = []
  const optionsList = []
  const factory = (opts) => {
    optionsList.push(opts)
    const server = {
      protocol: 'http:',
      port: undefined,
      boundHost: undefined,
      closed: 0,
      async listen() {
        if (failFirstCode !== undefined && servers.length === 1) {
          const error = new Error(`listen failed ${failFirstCode}`)
          error.code = failFirstCode
          throw error
        }
        this.port = opts.port
        this.boundHost = opts.bindHost
        return this.port
      },
      async close() {
        this.closed += 1
      },
    }
    servers.push(server)
    return server
  }
  return { factory, servers, optionsList }
}

function makeUpstream() {
  return {
    mode: 'in-process',
    endpoint: { host: '127.0.0.1', port: 3080, protocol: 'http:' },
    async getAuthHeaders() {
      return {}
    },
    revokeDevice() {},
    async dispose() {},
  }
}

function baseConfig(overrides = {}) {
  return resolveConfig({
    printStartupQr: false,
    upstreamMode: 'in-process',
    host: 'auto',
    port: 3890,
    ...overrides,
  }, {})
}

async function makeHarness(t, { initialConfig = {}, managerOptions = {}, store } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-remote-manager-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const theStore = store ?? new StateStore(path.join(dir, 'state.json'))
  let cfg = baseConfig(initialConfig)
  const prints = []
  const manager = new RemoteManager({
    ctx: { get() { return undefined } },
    store: theStore,
    getConfig: () => cfg,
    getVersion: () => '0.2.0-test',
    createUpstream: async () => makeUpstream(),
    print: line => prints.push(line),
    now: () => NOW,
    ...managerOptions,
  })
  return {
    manager,
    store: theStore,
    prints,
    async start() {
      await manager.init()
      await manager.start()
    },
    async apply(overrides) {
      cfg = baseConfig(overrides)
      await manager.applyConfig(cfg)
    },
  }
}

test('49 tailscale mode falls back to LAN when probe is unavailable', async (t) => {
  const runtime = makeRuntime({ view: unavailableView() })
  const { factory, optionsList } = makeServerFactory()
  const h = await makeHarness(t, {
    initialConfig: { tailscale: true },
    managerOptions: {
      tailscale: runtime,
      createServer: factory,
      networkInterfaces: fakeInterfaces,
    },
  })
  await h.start()
  const status = await h.manager.getStatus()
  assert.equal(status.state, 'running')
  assert.equal(status.tailscalePlan.kind, 'lan-fallback')
  const expected = resolveBindTarget('0.0.0.0', discoverNetworkInterfaces(fakeInterfaces()))
  assert.equal(status.tailscalePlan.advertisedHost, expected.advertisedHost)
  assert.equal(optionsList[0].bindHost, expected.bindHost)
  assert.equal('listenOptions' in optionsList[0], false)
})

test('50 tailscale mode reuses cached facts when probe is unavailable', async (t) => {
  const runtime = makeRuntime({ view: unavailableView(), facts })
  const { factory } = makeServerFactory()
  const h = await makeHarness(t, {
    initialConfig: { tailscale: true },
    managerOptions: {
      tailscale: runtime,
      createServer: factory,
      networkInterfaces: fakeInterfaces,
    },
  })
  await h.start()
  const status = await h.manager.getStatus()
  assert.equal(status.state, 'running')
  assert.equal(status.tailscalePlan.kind, 'tailscale')
  assert.equal(status.tailscalePlan.stale, true)
  assert.equal(status.tailscalePlan.advertisedHost, 'machine1.tailabcd.ts.net')
})

for (const code of ['EADDRNOTAVAIL', 'EAFNOSUPPORT']) {
  test(`51/52 dual-stack IPv6 failure (${code}) rebinds to 0.0.0.0`, async (t) => {
    const runtime = makeRuntime()
    const { factory, optionsList } = makeServerFactory({ failFirstCode: code })
    const h = await makeHarness(t, {
      initialConfig: { tailscale: true },
      managerOptions: {
        tailscale: runtime,
        createServer: factory,
        networkInterfaces: fakeInterfaces,
        bindPolicy: 'dual-stack',
      },
    })
    await h.start()
    const status = await h.manager.getStatus()
    assert.equal(status.state, 'running')
    assert.equal(optionsList.length, 2)
    assert.equal(optionsList[1].bindHost, '0.0.0.0')
    assert.equal(status.ipv6Uncovered, true)
    assert.equal(status.advertisedHost, 'machine1.tailabcd.ts.net')
    assert.match(status.warning ?? '', /rebound/)
  })
}

test('53 dual-stack EADDRINUSE is fatal and not retried', async (t) => {
  const runtime = makeRuntime()
  const { factory, servers } = makeServerFactory({ failFirstCode: 'EADDRINUSE' })
  const h = await makeHarness(t, {
    initialConfig: { tailscale: true },
    managerOptions: {
      tailscale: runtime,
      createServer: factory,
      networkInterfaces: fakeInterfaces,
      bindPolicy: 'dual-stack',
    },
  })
  await h.start()
  const status = await h.manager.getStatus()
  assert.equal(status.state, 'error')
  assert.equal(servers.length, 1)
})

test('54 tailscale-off regression for several host settings', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-remote-manager-reg-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new StateStore(path.join(dir, 'state.json'))

  for (const host of ['auto', '0.0.0.0', '192.168.1.10', 'not a host']) {
    const runtime = makeRuntime()
    const withRuntime = makeServerFactory()
    const plain = makeServerFactory()
    const a = await makeHarness(t, {
      initialConfig: { host, tailscale: false },
      store,
      managerOptions: {
        tailscale: runtime,
        createServer: withRuntime.factory,
        networkInterfaces: fakeInterfaces,
      },
    })
    const b = await makeHarness(t, {
      initialConfig: { host, tailscale: false },
      store,
      managerOptions: {
        createServer: plain.factory,
        networkInterfaces: fakeInterfaces,
      },
    })
    await a.start()
    await b.start()
    assert.equal(runtime.calls.probe, 0)
    const sa = await a.manager.getStatus()
    const sb = await b.manager.getStatus()
    assert.equal(sa.tailscale, undefined)
    assert.equal(sa.tailscalePlan, undefined)
    assert.equal(sa.advertisedReachable, true)
    assert.equal(sa.unreachableReason, undefined)
    assert.equal(sa.ipv6Uncovered, false)
    assert.equal(sa.lanOrigin, undefined)
    for (const field of ['origin', 'candidateUrls', 'tokenLoginUrl', 'caCertUrl', 'warning']) {
      assert.deepEqual(sa[field], sb[field], `host=${host} field=${field}`)
    }
  }
})

test('55 applyConfig changing tailscaleHost restarts in tailscale mode', async (t) => {
  const runtime = makeRuntime({ resolveName: async () => ['100.64.1.2'] })
  const { factory, servers } = makeServerFactory()
  const h = await makeHarness(t, {
    initialConfig: { tailscale: true, tailscaleHost: '' },
    managerOptions: {
      tailscale: runtime,
      createServer: factory,
      networkInterfaces: fakeInterfaces,
    },
  })
  await h.start()
  assert.equal(servers.length, 1)
  await h.apply({ tailscale: true, tailscaleHost: 'machine2.tailabcd.ts.net' })
  assert.equal(servers[0].closed, 1)
  assert.ok(servers.length > 1)
})

test('56 toggling tailscale mode restarts in both directions', async (t) => {
  const runtime = makeRuntime()
  const { factory, servers } = makeServerFactory()
  const h = await makeHarness(t, {
    initialConfig: { tailscale: true },
    managerOptions: {
      tailscale: runtime,
      createServer: factory,
      networkInterfaces: fakeInterfaces,
    },
  })
  await h.start()
  assert.equal(servers.length, 1)
  await h.apply({ tailscale: false })
  assert.equal(servers.length, 2)
  assert.equal(servers[0].closed, 1)
  await h.apply({ tailscale: true })
  assert.equal(servers.length, 3)
  assert.equal(servers[1].closed, 1)
  assert.equal((await h.manager.getStatus()).state, 'running')
})

test('57 applyConfig changing tailscaleHost does not restart when tailscale is off', async (t) => {
  const runtime = makeRuntime()
  const { factory, servers } = makeServerFactory()
  const h = await makeHarness(t, {
    initialConfig: { tailscale: false, tailscaleHost: '' },
    managerOptions: {
      tailscale: runtime,
      createServer: factory,
      networkInterfaces: fakeInterfaces,
    },
  })
  await h.start()
  assert.equal(servers.length, 1)
  await h.apply({ tailscale: false, tailscaleHost: 'machine2.tailabcd.ts.net' })
  assert.equal(servers.length, 1)
  assert.equal(servers[0].closed, 0)
})

test('58 signatureOf is stable and normalizes tailscaleHost only when enabled', () => {
  const a = baseConfig({ tailscale: true, tailscaleHost: 'Machine1.TailABCD.ts.net.' })
  const b = baseConfig({ tailscale: true, tailscaleHost: 'machine1.tailabcd.ts.net' })
  assert.equal(signatureOf(a), signatureOf(a))
  assert.equal(signatureOf(a), signatureOf(b))

  const offA = baseConfig({ tailscale: false, tailscaleHost: '' })
  const offB = baseConfig({ tailscale: false, tailscaleHost: 'machine2.tailabcd.ts.net' })
  assert.equal(signatureOf(offA), signatureOf(offB))
})

test('59 running tailscale manager does not re-probe or restart on status and same-config apply', async (t) => {
  let currentView = okView()
  const runtime = makeRuntime({ view: () => currentView })
  const { factory, servers } = makeServerFactory()
  const h = await makeHarness(t, {
    initialConfig: { tailscale: true },
    managerOptions: {
      tailscale: runtime,
      createServer: factory,
      networkInterfaces: fakeInterfaces,
    },
  })
  await h.start()
  assert.equal(runtime.calls.probe, 1)
  assert.equal(servers.length, 1)

  for (let i = 0; i < 3; i++) await h.manager.getStatus()
  await h.apply({ tailscale: true })
  assert.equal(runtime.calls.probe, 1)
  assert.equal(servers.length, 1)
  assert.equal(servers[0].closed, 0)

  currentView = { kind: 'ok', facts: { ...facts, selfDnsName: 'machine3.tailabcd.ts.net' }, probedAt: NOW }
  runtime.cache.view = currentView
  const status = await h.manager.getStatus()
  await h.apply({ tailscale: true })
  assert.equal(runtime.calls.probe, 1)
  assert.equal(servers.length, 1)
  assert.equal(servers[0].closed, 0)
  assert.equal(status.tailscalePlan.advertisedHost, 'machine1.tailabcd.ts.net')
})

test('60 tailscale address disappearing marks status unreachable and filters candidates', async (t) => {
  let ifaces = fakeInterfaces()
  const runtime = makeRuntime()
  const { factory } = makeServerFactory()
  const h = await makeHarness(t, {
    initialConfig: { tailscale: true },
    managerOptions: {
      tailscale: runtime,
      createServer: factory,
      networkInterfaces: () => ifaces,
    },
  })
  await h.start()
  ifaces = lanOnlyInterfaces()
  const status = await h.manager.getStatus()
  assert.equal(status.advertisedReachable, false)
  assert.equal(status.unreachableReason, 'address-gone')
  assert.deepEqual(status.candidateUrls, ['http://192.168.1.10:3890'])
  assert.equal(status.candidateUrls.includes('http://machine1.tailabcd.ts.net:3890'), false)
  assert.equal(status.candidateUrls.includes('http://100.64.1.2:3890'), false)
  assert.ok(status.tokenLoginUrl !== undefined)
})

test('61 candidateUrls include magic-dns and tailscale address while interfaces are intact', async (t) => {
  const runtime = makeRuntime()
  const { factory } = makeServerFactory()
  const h = await makeHarness(t, {
    initialConfig: { tailscale: true },
    managerOptions: {
      tailscale: runtime,
      createServer: factory,
      networkInterfaces: fakeInterfaces,
    },
  })
  await h.start()
  const status = await h.manager.getStatus()
  assert.ok(status.candidateUrls.includes('http://machine1.tailabcd.ts.net:3890'))
  assert.ok(status.candidateUrls.includes('http://100.64.1.2:3890'))
})

test('62 createQrTicket requires running and reachable tailscale address', async (t) => {
  let ifaces = fakeInterfaces()
  const runtime = makeRuntime()
  const { factory } = makeServerFactory()
  const h = await makeHarness(t, {
    initialConfig: { tailscale: true },
    managerOptions: {
      tailscale: runtime,
      createServer: factory,
      networkInterfaces: () => ifaces,
    },
  })
  assert.equal(h.manager.createQrTicket(), undefined)
  await h.start()
  const ticket = h.manager.createQrTicket()
  assert.ok(ticket !== undefined)
  assert.equal(typeof ticket.id, 'string')
  assert.equal(typeof ticket.createdAt, 'number')
  assert.equal(typeof ticket.expiresAt, 'number')
  assert.match(ticket.url, /^http:\/\/machine1\.tailabcd\.ts\.net:3890\/_remote_auth\/qr#/)
  assert.equal(typeof ticket.qr.path, 'string')
  ifaces = lanOnlyInterfaces()
  assert.equal(h.manager.createQrTicket(), undefined)
})

test('63 fallback warning merges probe fallback reason and bind warning for loopback-only host', async (t) => {
  const loopbackOnly = {
    lo0: [
      {
        address: '127.0.0.1',
        family: 'IPv4',
        internal: true,
        netmask: '255.0.0.0',
        mac: '00:00:00:00:00:00',
        cidr: '127.0.0.1/8',
      },
    ],
  }
  const runtime = makeRuntime({ view: unavailableView() })
  const { factory } = makeServerFactory()
  const h = await makeHarness(t, {
    initialConfig: { tailscale: true },
    managerOptions: {
      tailscale: runtime,
      createServer: factory,
      networkInterfaces: () => loopbackOnly,
    },
  })
  await h.start()
  const status = await h.manager.getStatus()
  assert.equal(status.state, 'running')
  assert.equal(status.tailscalePlan.kind, 'lan-fallback')
  const expected = resolveBindTarget('0.0.0.0', discoverNetworkInterfaces(loopbackOnly))
  assert.ok(expected.warning !== undefined)
  assert.ok(status.warning !== undefined)
  assert.match(status.warning, /Tailscale address unavailable \(cli-not-found\)/)
  assert.ok(status.warning.includes(expected.warning))
})

test('64 startup budget caps total wait and resolveName timeout', async (t) => {
  const resolveTimeouts = []
  const runtime = {
    cache: { view: undefined, facts: undefined },
    async probe() {
      await new Promise(resolve => setTimeout(resolve, 1900))
      return okView()
    },
    async resolveName(name, timeoutMs) {
      resolveTimeouts.push(timeoutMs)
      return undefined
    },
  }
  const { factory } = makeServerFactory()
  const h = await makeHarness(t, {
    initialConfig: { tailscale: true, tailscaleHost: 'machine2.tailabcd.ts.net' },
    managerOptions: {
      tailscale: runtime,
      createServer: factory,
      networkInterfaces: fakeInterfaces,
    },
  })
  const began = Date.now()
  await h.start()
  const elapsed = Date.now() - began
  assert.ok(elapsed <= 2300, `startup took ${elapsed}ms`)
  const status = await h.manager.getStatus()
  assert.equal(status.state, 'running')
  for (const timeoutMs of resolveTimeouts) assert.ok(timeoutMs <= 110, `resolveName timeout ${timeoutMs}ms`)
})

test('64a unreachable after listen closes server and retries with lan-fallback', async (t) => {
  let ifaceCalls = 0
  const networkInterfaces = () => {
    ifaceCalls += 1
    return ifaceCalls === 1 ? fakeInterfaces() : lanOnlyInterfaces()
  }
  const runtime = makeRuntime()
  const { factory, servers } = makeServerFactory()
  const h = await makeHarness(t, {
    initialConfig: { tailscale: true },
    managerOptions: {
      tailscale: runtime,
      createServer: factory,
      networkInterfaces,
    },
  })
  await h.start()
  const status = await h.manager.getStatus()
  assert.equal(servers.length, 2)
  assert.equal(servers[0].closed, 1)
  assert.equal(status.state, 'running')
  assert.equal(status.tailscalePlan.kind, 'lan-fallback')
  assert.equal(status.tailscalePlan.fallbackReason, 'address-gone')
  assert.equal(status.tailscalePlan.advertisedHost, '192.168.1.10')
  assert.equal(status.tailscalePlan.bindAttempts[0], '0.0.0.0')
  assert.equal(status.bindHost, '0.0.0.0')
})

test('64b status before start reports not-running with no plan', async (t) => {
  const runtime = makeRuntime()
  const { factory } = makeServerFactory()
  const h = await makeHarness(t, {
    initialConfig: { tailscale: true },
    managerOptions: {
      tailscale: runtime,
      createServer: factory,
      networkInterfaces: fakeInterfaces,
    },
  })
  const status = await h.manager.getStatus()
  assert.equal(status.state, 'stopped')
  assert.equal(status.advertisedReachable, false)
  assert.equal(status.unreachableReason, 'not-running')
  assert.equal(status.tailscalePlan, undefined)
})

function tlsInterfaces() {
  return {
    en0: [
      ...fakeInterfaces().en0,
      {
        address: '2001:db8::1',
        family: 'IPv6',
        internal: false,
        netmask: 'ffff:ffff:ffff:ffff::',
        mac: '00:00:00:00:00:00',
        cidr: '2001:db8::1/64',
        scopeid: 0,
      },
    ],
    utun9: [
      ...fakeInterfaces().utun9,
      {
        address: 'fd7a:115c:a1e0::1',
        family: 'IPv6',
        internal: false,
        netmask: 'ffff:ffff:ffff:ffff::',
        mac: '00:00:00:00:00:00',
        cidr: 'fd7a:115c:a1e0::1/128',
        scopeid: 0,
      },
    ],
  }
}

async function withTlsHome(t, fn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-remote-home-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    await fn(dir)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(dir, { recursive: true, force: true })
  }
}

async function readServerCertX509(dshHome) {
  const pem = await readFile(path.join(dshHome, 'dsh-remote-tls', 'server-cert.pem'), 'utf8')
  return new X509Certificate(pem)
}

test('R1 every restart re-probes instead of reusing a fresh cache', async (t) => {
  const runtime = makeRuntime({ resolveName: async () => ['100.64.1.2'] })
  const { factory } = makeServerFactory()
  const h = await makeHarness(t, {
    initialConfig: { tailscale: true, tailscaleHost: '' },
    managerOptions: {
      tailscale: runtime,
      createServer: factory,
      networkInterfaces: fakeInterfaces,
    },
  })
  await h.start()
  assert.equal(runtime.calls.probe, 1)
  await h.apply({ tailscale: true, tailscaleHost: 'machine2.tailabcd.ts.net' })
  assert.equal(runtime.calls.probe, 2)
})

test('R2 tlsMode off plus tailscale mode includes plain HTTP warning; off mode does not', async (t) => {
  const runtime = makeRuntime()
  const { factory } = makeServerFactory()
  const on = await makeHarness(t, {
    initialConfig: { tailscale: true, tlsMode: 'off' },
    managerOptions: {
      tailscale: runtime,
      createServer: factory,
      networkInterfaces: fakeInterfaces,
    },
  })
  await on.start()
  assert.match((await on.manager.getStatus()).warning ?? '', /plain HTTP/)

  const off = await makeHarness(t, {
    initialConfig: { tailscale: false, tlsMode: 'off' },
    managerOptions: {
      createServer: factory,
      networkInterfaces: fakeInterfaces,
    },
  })
  await off.start()
  assert.doesNotMatch((await off.manager.getStatus()).warning ?? '', /plain HTTP/)
})

test('R3 manager self-signed SAN includes magic-dns and IPv4 but excludes IPv6 addresses', async (t) => {
  await withTlsHome(t, async (tlsHome) => {
    const runtime = makeRuntime()
    const { factory } = makeServerFactory()
    const h = await makeHarness(t, {
      initialConfig: { tailscale: true, tlsMode: 'self-signed' },
      managerOptions: {
        tailscale: runtime,
        createServer: factory,
        networkInterfaces: tlsInterfaces,
      },
    })
    await h.start()
    const status = await h.manager.getStatus()
    assert.equal(status.state, 'running')
    const x509 = await readServerCertX509(tlsHome)
    const san = x509.subjectAltName ?? ''
    assert.match(san, /DNS:machine1\.tailabcd\.ts\.net/)
    assert.match(san, /IP Address:100\.64\.1\.2/)
    assert.match(san, /IP Address:192\.168\.1\.10/)
    assert.doesNotMatch(san, /2001:db8/i)
    assert.doesNotMatch(san, /fd7a:115c/i)
  })
})

test('R4 dual-stack IPv6 listen failure fallback certificate excludes IPv6 SANs', async (t) => {
  await withTlsHome(t, async (tlsHome) => {
    const runtime = makeRuntime()
    const { factory, optionsList } = makeServerFactory({ failFirstCode: 'EADDRNOTAVAIL' })
    const h = await makeHarness(t, {
      initialConfig: { tailscale: true, tlsMode: 'self-signed' },
      managerOptions: {
        tailscale: runtime,
        createServer: factory,
        networkInterfaces: tlsInterfaces,
        bindPolicy: 'dual-stack',
      },
    })
    await h.start()
    const status = await h.manager.getStatus()
    assert.equal(status.state, 'running')
    assert.equal(optionsList[1].bindHost, '0.0.0.0')
    const x509 = await readServerCertX509(tlsHome)
    const san = x509.subjectAltName ?? ''
    assert.doesNotMatch(san, /fd7a:115c/i)
    assert.doesNotMatch(san, /2001:db8/i)
  })
})

test('R5 signatureOf returns the same string for differently ordered config objects', () => {
  const cfg = baseConfig({ tailscale: true, tailscaleHost: 'machine1.tailabcd.ts.net' })
  const reversed = Object.fromEntries(Object.entries(cfg).reverse())
  assert.equal(signatureOf(cfg), signatureOf(reversed))
})

test('R6 status tailscaleMode reflects config including before start', async (t) => {
  const { factory } = makeServerFactory()
  const off = await makeHarness(t, {
    initialConfig: { tailscale: false },
    managerOptions: {
      createServer: factory,
      networkInterfaces: fakeInterfaces,
    },
  })
  assert.equal((await off.manager.getStatus()).tailscaleMode, false)
  await off.start()
  assert.equal((await off.manager.getStatus()).tailscaleMode, false)

  const runtime = makeRuntime()
  const on = await makeHarness(t, {
    initialConfig: { tailscale: true },
    managerOptions: {
      tailscale: runtime,
      createServer: factory,
      networkInterfaces: fakeInterfaces,
    },
  })
  assert.equal((await on.manager.getStatus()).tailscaleMode, true)
  await on.start()
  assert.equal((await on.manager.getStatus()).tailscaleMode, true)
})

test('R7 loopback tailscaleHost with unavailable probe still binds 0.0.0.0', async (t) => {
  const runtime = makeRuntime({ view: unavailableView() })
  const { factory, optionsList } = makeServerFactory()
  const h = await makeHarness(t, {
    initialConfig: { tailscale: true, tailscaleHost: '127.0.0.1' },
    managerOptions: {
      tailscale: runtime,
      createServer: factory,
      networkInterfaces: fakeInterfaces,
    },
  })
  await h.start()
  const status = await h.manager.getStatus()
  assert.equal(status.tailscalePlan.kind, 'lan-fallback')
  assert.equal(status.tailscalePlan.bindAttempts[0], '0.0.0.0')
  assert.equal(optionsList[0].bindHost, '0.0.0.0')
  assert.equal(status.bindHost, '0.0.0.0')
})
