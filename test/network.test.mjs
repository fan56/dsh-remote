import test from 'node:test'
import assert from 'node:assert/strict'
import { discoverNetworkInterfaces, formatOrigin, resolveBindTarget } from '../lib/index.js'
import { hasGlobalIpv6, isCoveredByBind, listLocalAddresses } from '../lib/network.js'

const sampleNics = {
  lo0: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
  docker0: [{ address: '172.17.0.1', family: 'IPv4', internal: false }],
  bridge100: [{ address: '192.168.64.1', family: 'IPv4', internal: false }],
  utun4: [{ address: '100.100.42.9', family: 'IPv4', internal: false }],
  en0: [
    { address: 'fe80::1', family: 'IPv6', internal: false },
    { address: '169.254.12.3', family: 'IPv4', internal: false },
    { address: '192.168.1.25', family: 'IPv4', internal: false },
  ],
  en1: [{ address: '10.0.0.8', family: 'IPv4', internal: false }],
}

test('discoverNetworkInterfaces ranks LAN RFC1918 before Tailscale and marks virtual bridges', () => {
  const list = discoverNetworkInterfaces(sampleNics)
  assert.deepEqual(
    list.map(i => `${i.name}:${i.address}:${i.kind}`),
    [
      'en0:192.168.1.25:lan',
      'en1:10.0.0.8:lan',
      'utun4:100.100.42.9:tailscale',
      'bridge100:192.168.64.1:virtual',
      'docker0:172.17.0.1:virtual',
    ],
  )
})

test('resolveBindTarget handles auto, wildcard, interface name, IP literal, and offline fallback', () => {
  const list = discoverNetworkInterfaces(sampleNics)

  const auto = resolveBindTarget('auto', list)
  assert.equal(auto.bindHost, '192.168.1.25')
  assert.equal(auto.advertisedHost, '192.168.1.25')
  assert.equal(auto.warning, undefined)
  assert.deepEqual(auto.candidateHosts, ['192.168.1.25', '10.0.0.8', '100.100.42.9'])

  const wild = resolveBindTarget('0.0.0.0', list)
  assert.equal(wild.bindHost, '0.0.0.0')
  assert.equal(wild.advertisedHost, '192.168.1.25')
  assert.match(wild.warning ?? '', /wildcard/)

  const byIface = resolveBindTarget('utun4', list)
  assert.equal(byIface.bindHost, '100.100.42.9')
  assert.equal(byIface.advertisedHost, '100.100.42.9')

  const literal = resolveBindTarget('192.168.99.5', list)
  assert.equal(literal.bindHost, '192.168.99.5')
  assert.equal(literal.advertisedHost, '192.168.99.5')

  const offline = resolveBindTarget('auto', [])
  assert.equal(offline.bindHost, '127.0.0.1')
  assert.match(offline.warning ?? '', /falling back/)
})

test('formatOrigin brackets IPv6 and omits default ports', () => {
  assert.equal(formatOrigin('192.168.1.25', 3890), 'http://192.168.1.25:3890')
  assert.equal(formatOrigin('192.168.1.25', 80, 'http:'), 'http://192.168.1.25')
  assert.equal(formatOrigin('::1', 3890), 'http://[::1]:3890')
  assert.equal(formatOrigin('example.local', 443, 'https:'), 'https://example.local')
})

test('isCoveredByBind covers wildcard and concrete bind addresses', () => {
  assert.equal(isCoveredByBind('::', '192.168.1.5'), true)
  assert.equal(isCoveredByBind('::', '2001:db8::1'), true)
  assert.equal(isCoveredByBind('::', '127.0.0.1'), true)
  assert.equal(isCoveredByBind('::', '::1'), true)

  assert.equal(isCoveredByBind('0.0.0.0', '192.168.1.5'), true)
  assert.equal(isCoveredByBind('0.0.0.0', '127.0.0.1'), true)
  assert.equal(isCoveredByBind('0.0.0.0', '::1'), false)
  assert.equal(isCoveredByBind('0.0.0.0', '2001:db8::1'), false)
  assert.equal(isCoveredByBind('0.0.0.0', 'fe80::1%en0'), false)

  assert.equal(isCoveredByBind('192.168.1.5', '192.168.1.5'), true)
  assert.equal(isCoveredByBind('192.168.1.5', '192.168.1.6'), false)
  assert.equal(isCoveredByBind('192.168.1.5', '::1'), false)
  assert.equal(isCoveredByBind('2001:db8::1', '2001:db8::1'), true)
  assert.equal(isCoveredByBind('2001:db8::1', '2001:db8::2'), false)
  assert.equal(isCoveredByBind('::1', '::1'), true)
  assert.equal(isCoveredByBind('::1', '127.0.0.1'), false)

  assert.equal(isCoveredByBind('::', '[fe80::1%en0]'), true)
  assert.equal(isCoveredByBind('2001:DB8::1', '[2001:db8::1%en0]'), true)
  assert.equal(isCoveredByBind('[2001:DB8::1]', '2001:db8::1'), true)
  assert.equal(isCoveredByBind('2001:db8::1', '2001:DB8::1'), true)
  assert.equal(isCoveredByBind('::', 'FE80::1%EN0'), true)

  assert.equal(isCoveredByBind('::', 'example.com'), false)
  assert.equal(isCoveredByBind('0.0.0.0', 'not-an-ip'), false)
  assert.equal(isCoveredByBind('example.local', '192.168.1.5'), false)
  assert.equal(isCoveredByBind('example.local', 'example.local'), false)
  assert.equal(isCoveredByBind('', '192.168.1.5'), false)
  assert.equal(isCoveredByBind('::', '999.1.1.1'), false)
})

test('hasGlobalIpv6 detects 2000::/3 on non-internal interfaces', () => {
  const has = (entries) => hasGlobalIpv6({ en0: entries })

  assert.equal(has([{ address: '2001:db8::1', family: 'IPv6', internal: false }]), true)
  assert.equal(has([{ address: '2409:8a55:1::1', family: 'IPv6', internal: false }]), true)
  assert.equal(has([{ address: '2409:8a55:1::1', family: 6, internal: false }]), true)
  assert.equal(has([{ address: '2001:db8::1%en0', family: 6, internal: false }]), true)

  assert.equal(has([{ address: 'fe80::1', family: 'IPv6', internal: false }]), false)
  assert.equal(has([{ address: 'fd7a:115c:a1e0::1', family: 'IPv6', internal: false }]), false)
  assert.equal(has([{ address: '::1', family: 'IPv6', internal: false }]), false)
  assert.equal(has([{ address: 'fec0::1', family: 'IPv6', internal: false }]), false)
  assert.equal(has([{ address: 'fc00::1', family: 'IPv6', internal: false }]), false)

  assert.equal(has([{ address: '2001:db8::1', family: 'IPv6', internal: true }]), false)
  assert.equal(has([{ address: '192.168.1.5', family: 'IPv4', internal: false }]), false)

  assert.equal(
    hasGlobalIpv6({
      en0: [
        { address: 'fe80::1', family: 'IPv6', internal: false },
        { address: 'fd00::2', family: 6, internal: false },
        { address: '2409:8a55:1::1', family: 'IPv6', internal: false },
      ],
    }),
    true,
  )

  assert.doesNotThrow(() => hasGlobalIpv6())
  assert.equal(typeof hasGlobalIpv6(), 'boolean')
})

test('listLocalAddresses skips internal, strips zones, dedupes in order', () => {
  const raw = {
    lo0: [
      { address: '127.0.0.1', family: 'IPv4', internal: true },
      { address: '::1', family: 'IPv6', internal: true },
    ],
    en0: [
      { address: '192.168.1.10', family: 'IPv4', internal: false },
      { address: 'fe80::1%en0', family: 'IPv6', internal: false },
      { address: '2001:db8::5', family: 'IPv6', internal: false },
      { address: '192.168.1.10', family: 'IPv4', internal: false },
    ],
    en1: [
      { address: '10.0.0.2', family: 4, internal: false },
      { address: 'fd00::2%utun0', family: 6, internal: false },
      { address: '2001:db8::5', family: 'IPv6', internal: false },
      { address: 'fe80::1%en1', family: 6, internal: false },
    ],
    missing: undefined,
  }

  assert.deepEqual(listLocalAddresses(raw), [
    '192.168.1.10',
    'fe80::1',
    '2001:db8::5',
    '10.0.0.2',
    'fd00::2',
  ])
})
