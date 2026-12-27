import test from 'node:test'
import assert from 'node:assert/strict'
import {
  STARTUP_PLAN_BUDGET_MS,
  TS_BIND_POLICY,
  buildPlan,
  checkAdvertisedReachability,
  deriveSans,
  filterCandidateHosts,
  isViewFresh,
  viewTtlMs,
} from '../lib/tailscale-plan.js'
import { discoverNetworkInterfaces, resolveBindTarget } from '../lib/network.js'

const NOW = 1700000000000

function baseInterfaces() {
  return {
    lo0: [
      { address: '127.0.0.1', family: 'IPv4', internal: true },
      { address: '::1', family: 'IPv6', internal: true },
    ],
    en0: [
      { address: '192.168.1.10', family: 'IPv4', internal: false },
    ],
    utun9: [
      { address: '100.64.1.2', family: 'IPv4', internal: false },
      { address: 'fd7a:115c:a1e0::1', family: 'IPv6', internal: false },
    ],
  }
}

const facts = {
  backendState: 'Running',
  magicDnsSuffix: 'tailabcd.ts.net',
  selfDnsName: 'machine1.tailabcd.ts.net',
  ipv4: '100.64.1.2',
  ipv6: 'fd7a:115c:a1e0::1',
}

function okView(probedAt = NOW, overrides = {}) {
  return { kind: 'ok', facts: { ...facts, ...overrides }, probedAt }
}

function failView({ reason = 'cli-not-found', detail = 'tailscale CLI not found', probedAt = NOW } = {}) {
  return { kind: 'unavailable', reason, detail, probedAt }
}

function cfg(overrides = {}) {
  return { tailscale: true, tailscaleHost: '', host: 'auto', ...overrides }
}

function makeInput(overrides = {}) {
  const calls = { probe: 0, resolveName: 0, resolveArgs: [] }
  const view = overrides.view ?? okView()
  const resolved = overrides.resolved
  const input = {
    cfg: cfg(overrides.cfg),
    interfaces: overrides.interfaces ?? baseInterfaces(),
    now: overrides.now ?? (() => NOW),
    probe: overrides.probe === undefined
      ? async () => {
        calls.probe += 1
        return view
      }
      : overrides.probe === null
        ? undefined
        : async timeoutMs => {
          calls.probe += 1
          return overrides.probe(timeoutMs)
        },
    resolveName: overrides.resolveName === undefined
      ? async (name, timeoutMs) => {
        calls.resolveName += 1
        calls.resolveArgs.push([name, timeoutMs])
        return resolved
      }
      : overrides.resolveName === null
        ? undefined
        : async (name, timeoutMs) => {
          calls.resolveName += 1
          calls.resolveArgs.push([name, timeoutMs])
          return overrides.resolveName(name, timeoutMs)
        },
  }
  if (overrides.cachedView !== undefined) input.cachedView = overrides.cachedView
  if (overrides.lastGood !== undefined) input.lastGood = overrides.lastGood
  if (overrides.policy !== undefined) input.policy = overrides.policy
  if (overrides.forceProbe !== undefined) input.forceProbe = overrides.forceProbe
  return { input, calls }
}

test('20 binding policy: default ipv4-only', async () => {
  assert.equal(TS_BIND_POLICY, 'ipv4-only')
  assert.equal(STARTUP_PLAN_BUDGET_MS, 2000)
  const { input } = makeInput()
  const plan = await buildPlan(input)
  assert.equal(plan.kind, 'tailscale')
  assert.equal(plan.bindPolicy, 'ipv4-only')
  assert.deepEqual(plan.bindAttempts, ['0.0.0.0'])
  assert.equal(plan.ipv6Uncovered, true)
  assert.match(plan.warning ?? '', /0\.0\.0\.0 \(IPv4 only\)/)
})

test('20 binding policy: dual-stack override', async () => {
  const { input } = makeInput({ policy: 'dual-stack' })
  const plan = await buildPlan(input)
  assert.equal(plan.bindPolicy, 'dual-stack')
  assert.deepEqual(plan.bindAttempts, ['::', '0.0.0.0'])
  assert.equal(plan.ipv6Uncovered, false)
  assert.match(plan.warning ?? '', /:: \(dual stack\)/)
  assert.match(plan.warning ?? '', /global IPv6/)
})

test('20 binding policy: dual-stack-auto with global IPv6 rebinds to 0.0.0.0', async () => {
  const interfaces = baseInterfaces()
  interfaces.en0.push({ address: '2001:db8::1', family: 'IPv6', internal: false })
  const { input } = makeInput({ policy: 'dual-stack-auto', interfaces })
  const plan = await buildPlan(input)
  assert.equal(plan.bindPolicy, 'ipv4-only')
  assert.deepEqual(plan.bindAttempts, ['0.0.0.0'])
  assert.equal(plan.ipv6Uncovered, true)
  assert.match(plan.warning ?? '', /Global IPv6 detected; binding 0\.0\.0\.0/)
})

test('20 binding policy: dual-stack-auto without global IPv6 stays dual-stack', async () => {
  const interfaces = {
    lo0: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    en0: [{ address: '192.168.1.10', family: 'IPv4', internal: false }],
    utun9: [
      { address: '100.64.1.2', family: 'IPv4', internal: false },
      { address: 'fe80::1', family: 'IPv6', internal: false },
      { address: 'fd7a:115c:a1e0::1', family: 'IPv6', internal: false },
      { address: '::1', family: 'IPv6', internal: false },
    ],
  }
  const { input } = makeInput({ policy: 'dual-stack-auto', interfaces })
  const plan = await buildPlan(input)
  assert.equal(plan.bindPolicy, 'dual-stack')
  assert.deepEqual(plan.bindAttempts, ['::', '0.0.0.0'])
  assert.equal(plan.ipv6Uncovered, false)
  assert.match(plan.warning ?? '', /:: \(dual stack\)/)
})

test('20a warning text covers public IPv4 exposure and consistent firewall wording', async () => {
  const ipv4 = await buildPlan(makeInput().input)
  assert.match(ipv4.warning ?? '', /public IPv4/)
  assert.match(ipv4.warning ?? '', /limit other access with a router or host firewall\./)
  assert.doesNotMatch(ipv4.warning ?? '', /plain HTTP/)

  const dual = await buildPlan(makeInput({ policy: 'dual-stack' }).input)
  assert.match(dual.warning ?? '', /including LAN, Tailscale, and global IPv6 if any/)
  assert.match(dual.warning ?? '', /limit other access with a router or host firewall\./)
  assert.doesNotMatch(dual.warning ?? '', /must be limited by router or host firewall/)
})

test('20b tlsMode off appends plain HTTP warning only in Tailscale mode', async () => {
  const tsPlan = await buildPlan(makeInput({ cfg: { tlsMode: 'off' } }).input)
  assert.equal(tsPlan.kind, 'tailscale')
  assert.match(tsPlan.warning ?? '', /tlsMode is off: traffic is plain HTTP on every reachable address, and the login token is unencrypted\./)

  const fallbackPlan = await buildPlan(makeInput({ cfg: { tlsMode: 'off' }, view: failView() }).input)
  assert.equal(fallbackPlan.kind, 'lan-fallback')
  assert.match(fallbackPlan.warning ?? '', /plain HTTP/)

  const legacyPlan = await buildPlan(makeInput({
    cfg: { tailscale: false, host: 'auto', tlsMode: 'off' },
  }).input)
  assert.equal(legacyPlan.kind, 'legacy')
  assert.doesNotMatch(legacyPlan.warning ?? '', /plain HTTP/)
})

test('21 probe success without manual host uses detected MagicDNS name', async () => {
  const { input, calls } = makeInput()
  const plan = await buildPlan(input)
  assert.equal(calls.probe, 1)
  assert.equal(calls.resolveName, 0)
  assert.equal(plan.kind, 'tailscale')
  assert.equal(plan.advertisedHost, 'machine1.tailabcd.ts.net')
  assert.equal(plan.advertisedKind, 'magic-dns')
  assert.equal(plan.tailscaleName, 'machine1.tailabcd.ts.net')
  assert.equal(plan.nameSource, 'detected')
  assert.equal(plan.manualHostState, 'unset')
  assert.ok(plan.nameAddresses.includes('100.64.1.2'))
  assert.ok(plan.nameAddresses.includes('fd7a:115c:a1e0::1'))
  assert.equal(plan.lanPrimary, '192.168.1.10')
  assert.equal(plan.candidateHosts[0], 'machine1.tailabcd.ts.net')
  assert.ok(plan.candidateHosts.includes('100.64.1.2'))
  assert.ok(plan.candidateHosts.includes('192.168.1.10'))
  assert.equal(plan.facts.selfDnsName, 'machine1.tailabcd.ts.net')
  assert.equal(plan.stale, false)
  assert.equal(plan.fallbackReason, undefined)
})

test('22 manual host equal to detected name (case and trailing dot) skips resolveName', async () => {
  const { input, calls } = makeInput({ cfg: { tailscaleHost: 'Machine1.TailABCD.ts.net.' } })
  const plan = await buildPlan(input)
  assert.equal(calls.resolveName, 0)
  assert.equal(plan.manualHostState, 'equals-detected')
  assert.equal(plan.kind, 'tailscale')
  assert.equal(plan.advertisedHost, 'machine1.tailabcd.ts.net')
  assert.equal(plan.nameSource, 'manual')
})

test('23 manual host verified as Tailscale via ipv4', async () => {
  const { input, calls } = makeInput({
    cfg: { tailscaleHost: 'alias.tailabcd.ts.net' },
    resolved: ['203.0.113.9', '100.64.1.2'],
  })
  const plan = await buildPlan(input)
  assert.equal(calls.resolveName, 1)
  assert.equal(plan.manualHostState, 'verified-tailscale')
  assert.equal(plan.kind, 'tailscale')
  assert.equal(plan.nameSource, 'manual')
  assert.equal(plan.advertisedHost, 'alias.tailabcd.ts.net')
  assert.equal(plan.tailscaleName, 'alias.tailabcd.ts.net')
  assert.ok(plan.nameAddresses.includes('100.64.1.2'))
  assert.ok(plan.nameAddresses.includes('fd7a:115c:a1e0::1'))
  assert.ok(plan.nameAddresses.includes('203.0.113.9'))
})

test('24 manual host verified as Tailscale via ipv6 only', async () => {
  const { input } = makeInput({
    cfg: { tailscaleHost: 'alias.tailabcd.ts.net' },
    resolved: ['fd7a:115c:a1e0::1'],
  })
  const plan = await buildPlan(input)
  assert.equal(plan.manualHostState, 'verified-tailscale')
  assert.equal(plan.nameSource, 'manual')
  assert.equal(plan.advertisedHost, 'alias.tailabcd.ts.net')
})

test('25 manual host resolving to a local LAN address is verified-lan', async () => {
  const { input } = makeInput({
    cfg: { tailscaleHost: 'alias.tailabcd.ts.net' },
    resolved: ['192.168.1.10'],
  })
  const plan = await buildPlan(input)
  assert.equal(plan.manualHostState, 'verified-lan')
  assert.equal(plan.kind, 'tailscale')
  assert.equal(plan.nameSource, 'manual')
  assert.equal(plan.advertisedHost, 'alias.tailabcd.ts.net')
  assert.ok(plan.nameAddresses.includes('192.168.1.10'))
})

test('26 manual host that cannot be resolved falls back to detected name', async () => {
  const { input, calls } = makeInput({
    cfg: { tailscaleHost: 'alias.tailabcd.ts.net' },
    resolved: undefined,
  })
  const plan = await buildPlan(input)
  assert.equal(calls.resolveName, 1)
  assert.equal(plan.manualHostState, 'unverified')
  assert.equal(plan.kind, 'tailscale')
  assert.equal(plan.advertisedHost, 'machine1.tailabcd.ts.net')
  assert.equal(plan.nameSource, 'detected')
  assert.match(plan.warning ?? '', /could not be verified/)
})

test('27 invalid manual host syntax is ignored without resolveName', async () => {
  const invalidCases = [
    'https://machine1.tailabcd.ts.net',
    'machine 1.tailabcd.ts.net',
    '100.64.1.2',
    Array.from({ length: 5 }, () => 'a'.repeat(63)).join('.'),
  ]
  for (const raw of invalidCases) {
    const { input, calls } = makeInput({ cfg: { tailscaleHost: raw } })
    const plan = await buildPlan(input)
    assert.equal(calls.resolveName, 0, raw)
    assert.equal(plan.manualHostState, 'invalid', raw)
    assert.equal(typeof plan.manualHostIssue, 'string', raw)
    assert.equal(plan.kind, 'tailscale', raw)
    assert.equal(plan.advertisedHost, 'machine1.tailabcd.ts.net', raw)
    assert.equal(plan.nameSource, 'detected', raw)
    assert.match(plan.warning ?? '', /Ignoring invalid tailscaleHost/, raw)
  }
})

test('28 probe failure with manual host: LAN-verified succeeds, public IP falls back', async () => {
  const verified = makeInput({
    view: failView(),
    cfg: { tailscaleHost: 'alias.tailabcd.ts.net' },
    resolved: ['192.168.1.10'],
  })
  const okPlan = await buildPlan(verified.input)
  assert.equal(okPlan.manualHostState, 'verified-lan')
  assert.equal(okPlan.kind, 'tailscale')
  assert.equal(okPlan.facts, undefined)
  assert.equal(okPlan.advertisedHost, 'alias.tailabcd.ts.net')
  assert.equal(okPlan.nameSource, 'manual')
  assert.deepEqual(okPlan.nameAddresses, ['192.168.1.10'])
  assert.equal(okPlan.tailscaleName, 'alias.tailabcd.ts.net')

  const unverified = makeInput({
    view: failView(),
    cfg: { tailscaleHost: 'alias.tailabcd.ts.net' },
    resolved: ['203.0.113.5'],
  })
  const fallbackPlan = await buildPlan(unverified.input)
  assert.equal(fallbackPlan.manualHostState, 'unverified')
  assert.equal(fallbackPlan.kind, 'lan-fallback')
  assert.equal(fallbackPlan.fallbackReason, 'cli-not-found')
  assert.equal(fallbackPlan.advertisedHost, '192.168.1.10')
})

test('33 probe failure without manual host falls back to LAN', async () => {
  const interfaces = baseInterfaces()
  const { input, calls } = makeInput({ view: failView(), interfaces })
  const plan = await buildPlan(input)
  assert.equal(calls.resolveName, 0)
  assert.equal(plan.kind, 'lan-fallback')
  assert.equal(plan.fallbackReason, 'cli-not-found')
  assert.equal(plan.bindPolicy, 'ipv4-only')
  assert.equal(plan.ipv6Uncovered, true)
  assert.equal(plan.manualHostState, 'unset')
  assert.equal(plan.tailscaleName, undefined)
  assert.equal(plan.nameSource, undefined)
  assert.equal(plan.nameAddresses, undefined)

  const discovered = discoverNetworkInterfaces(interfaces)
  const expected = resolveBindTarget('0.0.0.0', discovered)
  assert.equal(plan.lanPrimary, expected.advertisedHost)
  assert.deepEqual(plan.bindAttempts, ['0.0.0.0'])
  assert.equal(plan.advertisedHost, expected.advertisedHost)
  assert.equal(plan.advertisedKind, 'lan-ip')
  assert.deepEqual(plan.candidateHosts, expected.candidateHosts)
  assert.match(plan.warning ?? '', /Tailscale address unavailable \(cli-not-found\)/)
  assert.ok((plan.warning ?? '').includes(expected.warning))
})

test('34 probe failure without any LAN address falls back to loopback', async () => {
  const interfaces = {
    lo0: [
      { address: '127.0.0.1', family: 'IPv4', internal: true },
      { address: '::1', family: 'IPv6', internal: true },
    ],
  }
  const { input } = makeInput({ view: failView(), interfaces })
  const plan = await buildPlan(input)
  assert.equal(plan.kind, 'lan-fallback')
  assert.equal(plan.lanPrimary, '127.0.0.1')
  assert.equal(plan.advertisedHost, '127.0.0.1')
  assert.equal(plan.advertisedKind, 'loopback')
  assert.deepEqual(plan.bindAttempts, ['0.0.0.0'])
  assert.match(plan.warning ?? '', /cli-not-found/)
  assert.match(plan.warning ?? '', /Bound to 0\.0\.0\.0, but no LAN IPv4 interface was detected/)
})

test('38 legacy mode matches resolveBindTarget and never probes', async () => {
  const interfaces = baseInterfaces()
  const { input, calls } = makeInput({
    cfg: { tailscale: false, tailscaleHost: 'ignored.example.test', host: 'auto' },
    interfaces,
  })
  const plan = await buildPlan(input)
  assert.equal(calls.probe, 0)
  assert.equal(calls.resolveName, 0)
  assert.equal(plan.kind, 'legacy')
  assert.equal(plan.bindPolicy, undefined)
  assert.equal(plan.ipv6Uncovered, false)
  assert.equal(plan.stale, false)
  assert.equal(plan.tailscaleName, undefined)
  assert.equal(plan.nameSource, undefined)
  assert.equal(plan.nameAddresses, undefined)
  assert.equal(plan.facts, undefined)

  const discovered = discoverNetworkInterfaces(interfaces)
  const expected = resolveBindTarget('auto', discovered)
  assert.deepEqual(plan.bindAttempts, [expected.bindHost])
  assert.equal(plan.advertisedHost, expected.advertisedHost)
  assert.equal(plan.advertisedKind, 'lan-ip')
  assert.equal(plan.lanPrimary, expected.advertisedHost)
  assert.deepEqual(plan.candidateHosts, expected.candidateHosts)
  assert.equal(plan.warning, expected.warning)
})

test('38a fresh cachedView is reused without probing when forceProbe is unset or false', async () => {
  const cachedView = okView(NOW - 10000)
  for (const forceProbe of [undefined, false]) {
    const { input, calls } = makeInput({ cachedView, forceProbe })
    const plan = await buildPlan(input)
    assert.equal(calls.probe, 0)
    assert.equal(plan.kind, 'tailscale')
    assert.equal(plan.advertisedHost, 'machine1.tailabcd.ts.net')
    assert.equal(plan.nameSource, 'detected')
  }
})

test('38a2 forceProbe true probes even with a fresh cachedView', async () => {
  const cachedView = okView(NOW - 10000, { selfDnsName: 'cached.tailabcd.ts.net' })
  const { input, calls } = makeInput({ cachedView, forceProbe: true })
  const plan = await buildPlan(input)
  assert.equal(calls.probe, 1)
  assert.equal(plan.kind, 'tailscale')
  assert.equal(plan.advertisedHost, 'machine1.tailabcd.ts.net')
  assert.equal(plan.nameSource, 'detected')
})

test('38b stale cachedView triggers a probe', async () => {
  const cachedView = okView(NOW - 120000, { selfDnsName: 'old.tailabcd.ts.net' })
  const { input, calls } = makeInput({ cachedView })
  const plan = await buildPlan(input)
  assert.equal(calls.probe, 1)
  assert.equal(plan.kind, 'tailscale')
  assert.equal(plan.advertisedHost, 'machine1.tailabcd.ts.net')
})

test('38c viewTtlMs and isViewFresh rules', () => {
  assert.equal(viewTtlMs(okView()), 60000)
  assert.equal(viewTtlMs(failView({ reason: 'timeout' })), 15000)
  assert.equal(viewTtlMs(failView({ reason: 'not-running' })), 15000)
  assert.equal(viewTtlMs(failView({ reason: 'cli-not-found' })), 120000)
  assert.equal(viewTtlMs(failView({ reason: 'magicdns-off' })), 60000)
  assert.equal(viewTtlMs(failView({ reason: 'no-ipv4' })), 60000)

  assert.equal(isViewFresh(undefined, NOW), false)
  assert.equal(isViewFresh(okView(NOW - 59999), NOW), true)
  assert.equal(isViewFresh(okView(NOW - 60000), NOW), false)
  assert.equal(isViewFresh(failView({ reason: 'not-running', probedAt: NOW - 14999 }), NOW), true)
  assert.equal(isViewFresh(failView({ reason: 'not-running', probedAt: NOW - 15000 }), NOW), false)
  assert.equal(isViewFresh(failView({ reason: 'cli-not-found', probedAt: NOW - 119999 }), NOW), true)
  assert.equal(isViewFresh(failView({ reason: 'cli-not-found', probedAt: NOW - 120000 }), NOW), false)
})

test('38d probe failure reuses lastGood facts when its ipv4 is still present', async () => {
  const stale = makeInput({ view: failView(), lastGood: facts })
  const stalePlan = await buildPlan(stale.input)
  assert.equal(stalePlan.stale, true)
  assert.equal(stalePlan.kind, 'tailscale')
  assert.equal(stalePlan.advertisedHost, 'machine1.tailabcd.ts.net')
  assert.equal(stalePlan.nameSource, 'detected')
  assert.match(stalePlan.warning ?? '', /previously detected Tailscale name/)

  const gone = makeInput({
    view: failView(),
    lastGood: { ...facts, selfDnsName: 'gone.tailabcd.ts.net', ipv4: '100.64.9.9' },
  })
  const gonePlan = await buildPlan(gone.input)
  assert.equal(gonePlan.kind, 'lan-fallback')
  assert.equal(gonePlan.stale, false)
  assert.equal(gonePlan.fallbackReason, 'cli-not-found')
  assert.equal(gonePlan.advertisedHost, '192.168.1.10')
})

test('38e facts ipv4 missing from local interfaces falls back with address-gone', async () => {
  const { input } = makeInput({
    view: okView(NOW, { ipv4: '100.64.1.99' }),
  })
  const plan = await buildPlan(input)
  assert.equal(plan.kind, 'lan-fallback')
  assert.equal(plan.fallbackReason, 'address-gone')
  assert.equal(typeof plan.fallbackDetail, 'string')
  assert.equal(plan.advertisedHost, '192.168.1.10')
  assert.match(plan.warning ?? '', /Tailscale address unavailable \(address-gone\)/)
})

function fakeClock(start = NOW) {
  let current = start
  return {
    now: () => current,
    advance: ms => {
      current += ms
    },
  }
}

test('29 reachability: dual-stack bind with detected MagicDNS name is reachable', async () => {
  const interfaces = baseInterfaces()
  const { input } = makeInput({ interfaces, policy: 'dual-stack' })
  const plan = await buildPlan(input)
  assert.equal(plan.kind, 'tailscale')
  assert.equal(plan.advertisedKind, 'magic-dns')
  assert.deepEqual(
    checkAdvertisedReachability({ plan, boundHost: '::', interfaces }),
    { ok: true, ipv6Uncovered: false },
  )
})

test('30 reachability: ipv4-only bind with only IPv6 name address reports ipv6-uncovered', async () => {
  const interfaces = baseInterfaces()
  const { input } = makeInput({
    interfaces,
    view: failView(),
    cfg: { tailscaleHost: 'alias.tailabcd.ts.net' },
    resolved: ['fd7a:115c:a1e0::1'],
  })
  const plan = await buildPlan(input)
  assert.equal(plan.kind, 'tailscale')
  assert.equal(plan.advertisedKind, 'magic-dns')
  assert.deepEqual(plan.nameAddresses, ['fd7a:115c:a1e0::1'])
  assert.deepEqual(
    checkAdvertisedReachability({ plan, boundHost: '0.0.0.0', interfaces }),
    { ok: false, reason: 'ipv6-uncovered' },
  )
})

test('31 reachability: lan-fallback advertising LAN IPv4 is reachable on 0.0.0.0', async () => {
  const interfaces = baseInterfaces()
  const { input } = makeInput({ interfaces, view: failView() })
  const plan = await buildPlan(input)
  assert.equal(plan.kind, 'lan-fallback')
  assert.equal(plan.advertisedHost, '192.168.1.10')
  assert.deepEqual(
    checkAdvertisedReachability({ plan, boundHost: '0.0.0.0', interfaces }),
    { ok: true, ipv6Uncovered: true },
  )
})

test('32 reachability: missing local address is address-gone, local but uncovered is bind-mismatch', async () => {
  const interfaces = baseInterfaces()
  const { input } = makeInput({
    interfaces,
    view: okView(NOW, { ipv6: undefined }),
  })
  const plan = await buildPlan(input)
  assert.equal(plan.kind, 'tailscale')
  assert.deepEqual(plan.nameAddresses, ['100.64.1.2'])

  const goneInterfaces = baseInterfaces()
  goneInterfaces.en0 = []
  goneInterfaces.utun9 = [{ address: 'fd7a:115c:a1e0::1', family: 'IPv6', internal: false }]
  assert.deepEqual(
    checkAdvertisedReachability({ plan, boundHost: '0.0.0.0', interfaces: goneInterfaces }),
    { ok: false, reason: 'address-gone' },
  )

  const lan = makeInput({ interfaces, view: failView() })
  const lanPlan = await buildPlan(lan.input)
  assert.equal(lanPlan.kind, 'lan-fallback')
  assert.equal(lanPlan.advertisedHost, '192.168.1.10')
  assert.deepEqual(
    checkAdvertisedReachability({ plan: lanPlan, boundHost: '10.0.0.5', interfaces }),
    { ok: false, reason: 'bind-mismatch' },
  )
})

test('32a reachability: undefined boundHost is not-running', async () => {
  const interfaces = baseInterfaces()
  const { input } = makeInput({ interfaces })
  const plan = await buildPlan(input)
  assert.equal(plan.kind, 'tailscale')
  assert.deepEqual(
    checkAdvertisedReachability({ plan, boundHost: undefined, interfaces }),
    { ok: false, reason: 'not-running' },
  )
})

test('32b reachability: legacy plans are always ok', async () => {
  const interfaces = baseInterfaces()
  const { input } = makeInput({
    interfaces,
    cfg: { tailscale: false, host: 'auto' },
  })
  const plan = await buildPlan(input)
  assert.equal(plan.kind, 'legacy')
  assert.deepEqual(
    checkAdvertisedReachability({ plan, boundHost: undefined, interfaces }),
    { ok: true, ipv6Uncovered: false },
  )
  assert.deepEqual(
    checkAdvertisedReachability({ plan, boundHost: '10.0.0.5', interfaces: {} }),
    { ok: true, ipv6Uncovered: false },
  )
})

test('32c reachability: detected name on ipv4-only bind is ok with ipv6Uncovered true', async () => {
  const interfaces = baseInterfaces()
  const { input } = makeInput({ interfaces })
  const plan = await buildPlan(input)
  assert.equal(plan.nameSource, 'detected')
  assert.deepEqual(plan.nameAddresses, ['100.64.1.2', 'fd7a:115c:a1e0::1'])
  assert.deepEqual(
    checkAdvertisedReachability({ plan, boundHost: '0.0.0.0', interfaces }),
    { ok: true, ipv6Uncovered: true },
  )
})

test('35 deriveSans: ipv4-only bind omits IPv6 and unsafe entries', async () => {
  const interfaces = baseInterfaces()
  const { input } = makeInput({ interfaces })
  const base = await buildPlan(input)
  const plan = {
    ...base,
    candidateHosts: [
      ...base.candidateHosts,
      '2001:db8::1',
      'fe80::1',
      '127.0.0.1',
      '0.0.0.0',
      'other.example.com',
    ],
  }
  assert.deepEqual(
    deriveSans(plan, '0.0.0.0'),
    ['machine1.tailabcd.ts.net', '100.64.1.2', '192.168.1.10'],
  )
})

test('35a deriveSans: dual-stack bind includes Tailscale IPv6 only', async () => {
  const interfaces = baseInterfaces()
  const { input } = makeInput({ interfaces, policy: 'dual-stack' })
  const base = await buildPlan(input)
  const plan = {
    ...base,
    candidateHosts: [
      ...base.candidateHosts,
      '2001:db8::1',
      'fe80::1',
      '127.0.0.1',
      '0.0.0.0',
      'other.example.com',
    ],
  }
  const sans = deriveSans(plan, '::')
  assert.deepEqual(
    sans,
    ['machine1.tailabcd.ts.net', '100.64.1.2', 'fd7a:115c:a1e0::1', '192.168.1.10'],
  )
  assert.ok(!sans.includes('2001:db8::1'))
  assert.ok(!sans.includes('0.0.0.0'))
})

test('35b deriveSans: legacy and lan-fallback plans return an empty list', async () => {
  const interfaces = baseInterfaces()
  const legacy = makeInput({ interfaces, cfg: { tailscale: false, host: 'auto' } })
  const legacyPlan = await buildPlan(legacy.input)
  assert.equal(legacyPlan.kind, 'legacy')
  assert.deepEqual(deriveSans(legacyPlan, '0.0.0.0'), [])

  const fallback = makeInput({ interfaces, view: failView() })
  const fallbackPlan = await buildPlan(fallback.input)
  assert.equal(fallbackPlan.kind, 'lan-fallback')
  assert.deepEqual(deriveSans(fallbackPlan, '0.0.0.0'), [])
})

test('36 startup budget: probe consuming 1900ms skips manual resolve', async () => {
  const clock = fakeClock()
  const { input, calls } = makeInput({
    now: clock.now,
    cfg: { tailscaleHost: 'alias.tailabcd.ts.net' },
    probe: async () => {
      clock.advance(1900)
      return okView(clock.now())
    },
  })
  const plan = await buildPlan(input)
  assert.equal(calls.probe, 1)
  assert.equal(calls.resolveName, 0)
  assert.equal(plan.manualHostState, 'unverified')
})

test('37 startup budget: manual resolve receives the remaining 800ms', async () => {
  const clock = fakeClock()
  const { input, calls } = makeInput({
    now: clock.now,
    cfg: { tailscaleHost: 'alias.tailabcd.ts.net' },
    resolved: ['192.168.1.10'],
    probe: async () => {
      clock.advance(1200)
      return okView(clock.now())
    },
  })
  const plan = await buildPlan(input)
  assert.equal(calls.resolveName, 1)
  assert.equal(calls.resolveArgs[0][0], 'alias.tailabcd.ts.net')
  assert.equal(calls.resolveArgs[0][1], 800)
  assert.ok(['verified-lan', 'verified-tailscale'].includes(plan.manualHostState))
})

test('37a startup budget: probe consuming 2100ms skips manual resolve', async () => {
  const clock = fakeClock()
  const { input, calls } = makeInput({
    now: clock.now,
    cfg: { tailscaleHost: 'alias.tailabcd.ts.net' },
    resolved: ['192.168.1.10'],
    probe: async () => {
      clock.advance(2100)
      return okView(clock.now())
    },
  })
  const plan = await buildPlan(input)
  assert.equal(calls.resolveName, 0)
  assert.equal(plan.manualHostState, 'unverified')
})

test('37b startup budget: probe receives the full 2000ms at entry', async () => {
  let probeTimeoutMs
  const { input, calls } = makeInput({
    probe: async timeoutMs => {
      probeTimeoutMs = timeoutMs
      return okView()
    },
  })
  await buildPlan(input)
  assert.equal(calls.probe, 1)
  assert.equal(probeTimeoutMs, 2000)
})

test('38f filterCandidateHosts keeps only reachable local hosts', async () => {
  const interfaces = baseInterfaces()
  const { input } = makeInput({ interfaces })
  const plan = await buildPlan(input)
  const hosts = [
    'machine1.tailabcd.ts.net',
    '100.64.1.2',
    '192.168.1.10',
    '203.0.113.9',
    'other.example.com',
  ]
  assert.deepEqual(
    filterCandidateHosts({ plan, boundHost: '0.0.0.0', hosts, interfaces }),
    ['machine1.tailabcd.ts.net', '100.64.1.2', '192.168.1.10'],
  )

  const goneInterfaces = baseInterfaces()
  goneInterfaces.utun9 = [{ address: 'fd7a:115c:a1e0::1', family: 'IPv6', internal: false }]
  assert.deepEqual(
    filterCandidateHosts({ plan, boundHost: '0.0.0.0', hosts, interfaces: goneInterfaces }),
    ['192.168.1.10'],
  )

  const legacy = makeInput({ interfaces, cfg: { tailscale: false, host: 'auto' } })
  const legacyPlan = await buildPlan(legacy.input)
  assert.equal(legacyPlan.kind, 'legacy')
  const rawHosts = ['example.test', '192.168.1.10', 'machine1.tailabcd.ts.net']
  assert.deepEqual(
    filterCandidateHosts({ plan: legacyPlan, boundHost: undefined, hosts: rawHosts, interfaces }),
    rawHosts,
  )
  assert.deepEqual(
    filterCandidateHosts({ plan, boundHost: undefined, hosts, interfaces }),
    [],
  )
})
