import test from 'node:test'
import assert from 'node:assert/strict'
import {
  IDENTITY_KEYS,
  VOLATILE_KEYS,
  liveConfig,
  projectLiveConfig,
  readConfigValue,
  resolveConfig,
  validateConfigWrite,
} from '../lib/index.js'

test('resolveConfig applies defaults and freezes output', () => {
  const cfg = resolveConfig(undefined, {})
  assert.equal(cfg.enabled, true)
  assert.equal(cfg.host, 'auto')
  assert.equal(cfg.port, 3890)
  assert.equal(cfg.cookieMaxAgeDays, 30)
  assert.equal(cfg.qrTicketTtlMs, 120000)
  assert.equal(cfg.printStartupQr, true)
  assert.equal(cfg.navbarEntry, 'auto')
  assert.equal(cfg.upstreamMode, 'auto')
  assert.equal(cfg.upstreamProfile, 'web')
  assert.equal(cfg.dshBin, 'dsh')
  assert.equal(Object.isFrozen(cfg), true)
})

test('resolveConfig honors env overrides when config omits keys, and config wins otherwise', () => {
  const env = {
    DSH_REMOTE_ENABLED: 'off',
    DSH_REMOTE_HOST: 'en0',
    DSH_REMOTE_PORT: '4040',
    DSH_REMOTE_UPSTREAM_MODE: 'managed-web',
    DSH_REMOTE_UPSTREAM_PROFILE: 'custom',
    DSH_REMOTE_BIN: '/opt/dsh/bin/dsh',
  }
  const fromEnv = resolveConfig({}, env)
  assert.equal(fromEnv.enabled, false)
  assert.equal(fromEnv.host, 'en0')
  assert.equal(fromEnv.port, 4040)
  assert.equal(fromEnv.upstreamMode, 'managed-web')
  assert.equal(fromEnv.upstreamProfile, 'custom')
  assert.equal(fromEnv.dshBin, '/opt/dsh/bin/dsh')

  const overridden = resolveConfig({ enabled: true, port: 5000, upstreamMode: 'in-process' }, env)
  assert.equal(overridden.enabled, true)
  assert.equal(overridden.port, 5000)
  assert.equal(overridden.upstreamMode, 'in-process')
})

test('resolveConfig rejects unknown keys and out-of-range values', () => {
  assert.throws(() => resolveConfig({ typoKey: true }, {}), /unknown config key/)
  assert.throws(() => resolveConfig({ port: 70000 }, {}), /port/)
  assert.throws(() => resolveConfig({ cookieMaxAgeDays: 0 }, {}), /cookieMaxAgeDays/)
  assert.throws(() => resolveConfig({ qrTicketTtlMs: 1000 }, {}), /qrTicketTtlMs/)
  assert.throws(() => resolveConfig({ upstreamProfile: '../bad' }, {}), /upstreamProfile/)
})

test('liveConfig unwraps volatile refs and preserves last-good on invalid update', () => {
  let port = 3890
  const raw = {
    enabled: { get: () => true },
    port: { get: () => port },
    host: { get: () => 'auto' },
  }
  assert.equal(readConfigValue(raw.port), 3890)
  assert.equal(projectLiveConfig(raw).port, 3890)
  const live = liveConfig(raw, {})
  assert.equal(live.view.port, 3890)
  port = 4123
  assert.equal(live.view.port, 4123)
  port = 99999
  assert.equal(live.view.port, 4123)
})

test('validateConfigWrite separates volatile vs identity keys', () => {
  for (const key of VOLATILE_KEYS) {
    assert.match(validateConfigWrite(key, 'x') ?? '', /volatile/)
  }
  assert.equal(IDENTITY_KEYS.includes('upstreamMode'), true)
  assert.equal(validateConfigWrite('upstreamMode', 'managed-web'), undefined)
  assert.match(validateConfigWrite('upstreamMode', 'invalid') ?? '', /upstreamMode/)
  assert.equal(validateConfigWrite('upstreamProfile', 'web'), undefined)
  assert.match(validateConfigWrite('upstreamProfile', 'bad/name') ?? '', /upstreamProfile/)
  assert.equal(validateConfigWrite('dshBin', '/opt/homebrew/bin/dsh'), undefined)
  assert.match(validateConfigWrite('dshBin', '') ?? '', /dshBin/)
  assert.match(validateConfigWrite('nope', 'v') ?? '', /unknown/)
})

test('39. resolveConfig tailscale defaults and env overrides', () => {
  const defaults = resolveConfig(undefined, {})
  assert.equal(defaults.tailscale, false)
  assert.equal(defaults.tailscaleHost, '')

  const env = {
    DSH_REMOTE_TAILSCALE: 'on',
    DSH_REMOTE_TAILSCALE_HOST: 'Machine1.tailabcd.ts.net.',
  }
  const fromEnv = resolveConfig({}, env)
  assert.equal(fromEnv.tailscale, true)
  assert.equal(fromEnv.tailscaleHost, 'Machine1.tailabcd.ts.net.')

  const configWins = resolveConfig({ tailscale: false, tailscaleHost: 'Box2.tailabcd.ts.net' }, env)
  assert.equal(configWins.tailscale, false)
  assert.equal(configWins.tailscaleHost, 'Box2.tailabcd.ts.net')
})

test('40. resolveConfig keeps illegal tailscaleHost strings and rejects non-boolean tailscale', () => {
  assert.equal(
    resolveConfig({ tailscale: true, tailscaleHost: '  Machine1.tailabcd.ts.net  ' }, {}).tailscaleHost,
    'Machine1.tailabcd.ts.net',
  )
  assert.equal(
    resolveConfig({ tailscale: true, tailscaleHost: 'https://Machine1.tailabcd.ts.net' }, {}).tailscaleHost,
    'https://Machine1.tailabcd.ts.net',
  )
  assert.equal(
    resolveConfig({ tailscale: true, tailscaleHost: 'bad host name' }, {}).tailscaleHost,
    'bad host name',
  )
  assert.throws(() => resolveConfig({ tailscale: 'yes' }, {}), /tailscale must be a boolean/)
})

test('41. liveConfig initializes when tailscale is disabled with an invalid tailscaleHost', () => {
  const stringHost = {
    tailscale: { get: () => false },
    tailscaleHost: { get: () => 'https://bad host' },
  }
  assert.doesNotThrow(() => liveConfig(stringHost, {}))
  assert.equal(liveConfig(stringHost, {}).view.tailscaleHost, 'https://bad host')

  const nonStringHost = {
    tailscale: { get: () => false },
    tailscaleHost: { get: () => 42 },
  }
  assert.doesNotThrow(() => liveConfig(nonStringHost, {}))
  assert.equal(liveConfig(nonStringHost, {}).view.tailscaleHost, '')
  assert.doesNotThrow(() => resolveConfig({ tailscale: false, tailscaleHost: 42 }, {}))
})

test('42. validateConfigWrite rejects tailscale keys as volatile', () => {
  assert.match(validateConfigWrite('tailscale', true) ?? '', /volatile/)
  assert.match(validateConfigWrite('tailscaleHost', 'Machine1.tailabcd.ts.net') ?? '', /volatile/)
})
