import test from 'node:test'
import assert from 'node:assert/strict'
import { discoverNetworkInterfaces, formatOrigin, resolveBindTarget } from '../lib/index.js'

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
