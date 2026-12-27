import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  PROBE_MAX_BUFFER_BYTES,
  PROBE_TIMEOUT_MS,
  STATUS_ARGS,
  candidateBinaries,
  classifyExecError,
  defaultExec,
  normalizeHostname,
  parseStatusJson,
  probeTailscale,
  toTailscaleView,
} from '../lib/tailscale.js'

function fixture(name) {
  return readFileSync(new URL(`./fixtures/tailscale-status/${name}`, import.meta.url), 'utf8')
}

const baseStatus = JSON.parse(fixture('running.json'))

function statusJson(mutator = () => {}) {
  const draft = structuredClone(baseStatus)
  mutator(draft)
  return JSON.stringify(draft)
}

function assertFailure(outcome, reason) {
  assert.equal(outcome.ok, false)
  assert.equal(outcome.reason, reason)
  assert.equal(typeof outcome.detail, 'string')
  assert.ok(outcome.detail.length > 0)
  assert.ok(outcome.detail.length <= 200)
  assert.doesNotMatch(outcome.detail, /[\x00-\x1f\x7f]/)
}

test('1 Running with trailing dot and uppercase normalizes names and extracts IPs', () => {
  const stdout = statusJson(draft => {
    draft.MagicDNSSuffix = 'TailABCD.ts.net.'
    draft.CurrentTailnet.MagicDNSSuffix = 'TailABCD.ts.net.'
    draft.Self.DNSName = 'Machine1.TailABCD.ts.net.'
  })
  const outcome = parseStatusJson(stdout)
  assert.equal(outcome.ok, true)
  assert.deepEqual(outcome.facts, {
    backendState: 'Running',
    magicDnsSuffix: 'tailabcd.ts.net',
    selfDnsName: 'machine1.tailabcd.ts.net',
    ipv4: '100.64.1.2',
    ipv6: 'fd7a:115c:a1e0::1',
  })
  const view = toTailscaleView(outcome, 1700000000000)
  assert.deepEqual(view, { kind: 'ok', facts: outcome.facts, probedAt: 1700000000000 })

  const baseline = parseStatusJson(statusJson())
  assert.equal(baseline.ok, true)
  assert.equal(baseline.facts.selfDnsName, 'machine1.tailabcd.ts.net')
})

test('2 NeedsLogin yields unavailable with not-running', () => {
  const outcome = parseStatusJson(statusJson(draft => {
    draft.BackendState = 'NeedsLogin'
  }))
  assertFailure(outcome, 'not-running')
  assert.match(outcome.detail, /NeedsLogin/)
  const view = toTailscaleView(outcome, 123)
  assert.deepEqual(view, {
    kind: 'unavailable',
    reason: 'not-running',
    detail: outcome.detail,
    probedAt: 123,
  })
})

test('3 Stopped yields not-running', () => {
  assertFailure(parseStatusJson(statusJson(draft => {
    draft.BackendState = 'Stopped'
  })), 'not-running')
})

test('4 MagicDNS disabled yields magicdns-off', () => {
  const stdout = statusJson(draft => {
    draft.MagicDNSSuffix = ''
    draft.CurrentTailnet.MagicDNSEnabled = false
    delete draft.CurrentTailnet.MagicDNSSuffix
  })
  assertFailure(parseStatusJson(stdout), 'magicdns-off')
})

test('4a MagicDNSEnabled false overrides a non-empty MagicDNSSuffix', () => {
  const stdout = statusJson(draft => {
    draft.MagicDNSSuffix = 'tailabcd.ts.net'
    draft.CurrentTailnet.MagicDNSEnabled = false
  })
  assertFailure(parseStatusJson(stdout), 'magicdns-off')
})

test('4b non-boolean MagicDNSEnabled falls back to the suffix check', () => {
  const stdout = statusJson(draft => {
    draft.MagicDNSSuffix = 'tailabcd.ts.net'
    draft.CurrentTailnet.MagicDNSEnabled = 'true'
  })
  const outcome = parseStatusJson(stdout)
  assert.equal(outcome.ok, true)
  assert.equal(outcome.facts.magicDnsSuffix, 'tailabcd.ts.net')
})

test('5 suffix present without CurrentTailnet succeeds', () => {
  const outcome = parseStatusJson(statusJson(draft => {
    delete draft.CurrentTailnet
  }))
  assert.equal(outcome.ok, true)
  assert.equal(outcome.facts.magicDnsSuffix, 'tailabcd.ts.net')
})

test('6 missing Self.DNSName yields dnsname-missing', () => {
  assertFailure(parseStatusJson(statusJson(draft => {
    delete draft.Self.DNSName
  })), 'dnsname-missing')
  assertFailure(parseStatusJson(statusJson(draft => {
    draft.Self.DNSName = ''
  })), 'dnsname-missing')
})

test('7 invalid Self.DNSName yields dnsname-invalid', () => {
  assertFailure(parseStatusJson(statusJson(draft => {
    draft.Self.DNSName = 'machine 1.tailabcd.ts.net.'
  })), 'dnsname-invalid')
  assertFailure(parseStatusJson(statusJson(draft => {
    draft.Self.DNSName = '100.64.1.2'
  })), 'dnsname-invalid')
})

test('8 Self.DNSName suffix mismatch yields suffix-mismatch', () => {
  assertFailure(parseStatusJson(statusJson(draft => {
    draft.Self.DNSName = 'machine1.other.ts.net.'
  })), 'suffix-mismatch')
})

test('9 TailscaleIPs IPv4/IPv6 selection and no-ipv4', () => {
  const noIpv4 = parseStatusJson(statusJson(draft => {
    draft.Self.TailscaleIPs = ['fd7a:115c:a1e0::1']
  }))
  assertFailure(noIpv4, 'no-ipv4')

  const publicV4Only = parseStatusJson(statusJson(draft => {
    draft.Self.TailscaleIPs = ['192.168.1.5', 'fd7a:115c:a1e0::1']
  }))
  assertFailure(publicV4Only, 'no-ipv4')

  const noIpv6 = parseStatusJson(statusJson(draft => {
    draft.Self.TailscaleIPs = ['100.64.1.2']
  }))
  assert.equal(noIpv6.ok, true)
  assert.equal(noIpv6.facts.ipv4, '100.64.1.2')
  assert.equal(noIpv6.facts.ipv6, undefined)

  const skippedInvalid = parseStatusJson(statusJson(draft => {
    draft.Self.TailscaleIPs = ['not-an-ip', '', '100.64.1.2', 'fd7a:115c:a1e0::1']
  }))
  assert.equal(skippedInvalid.ok, true)
  assert.equal(skippedInvalid.facts.ipv4, '100.64.1.2')
  assert.equal(skippedInvalid.facts.ipv6, 'fd7a:115c:a1e0::1')
})

test('10 LoggingIn yields not-running', () => {
  assertFailure(parseStatusJson(statusJson(draft => {
    draft.BackendState = 'LoggingIn'
  })), 'not-running')
})

test('11 NeedsMachineAuth yields not-running with authorization hint', () => {
  const outcome = parseStatusJson(statusJson(draft => {
    draft.BackendState = 'NeedsMachineAuth'
  }))
  assertFailure(outcome, 'not-running')
  assert.match(outcome.detail, /^BackendState=NeedsMachineAuth/)
  assert.match(outcome.detail, /authoriz/i)
  assert.doesNotMatch(outcome.detail, /https?:\/\//)
})

test('12 unknown BackendState values yield not-running without throwing', () => {
  const starting = parseStatusJson(statusJson(draft => {
    draft.BackendState = 'Starting'
  }))
  assertFailure(starting, 'not-running')
  assert.match(starting.detail, /^BackendState=Starting/)

  const empty = parseStatusJson(statusJson(draft => {
    draft.BackendState = ''
  }))
  assertFailure(empty, 'not-running')
  assert.equal(empty.detail, 'BackendState=')

  const noisy = parseStatusJson(statusJson(draft => {
    draft.BackendState = `Bad\nState\u0007${'x'.repeat(400)}`
  }))
  assertFailure(noisy, 'not-running')
  assert.match(noisy.detail, /^BackendState=Bad/)
})

test('13 malformed status output yields cli-unsupported without echoing stdout', () => {
  const truncated = fixture('truncated.json')
  const truncatedOutcome = parseStatusJson(truncated)
  assertFailure(truncatedOutcome, 'cli-unsupported')
  assert.doesNotMatch(truncatedOutcome.detail, /Version|BackendState|Run/)

  const notJson = fixture('not-json.txt')
  const notJsonOutcome = parseStatusJson(notJson)
  assertFailure(notJsonOutcome, 'cli-unsupported')
  assert.doesNotMatch(notJsonOutcome.detail, /alpha|beta|gamma|delta/)

  const emptyOutcome = parseStatusJson('')
  assertFailure(emptyOutcome, 'cli-unsupported')
  assert.doesNotMatch(emptyOutcome.detail, /alpha|beta|truncated/i)

  assertFailure(parseStatusJson('[]'), 'cli-unsupported')
  assertFailure(parseStatusJson('null'), 'cli-unsupported')
  assertFailure(parseStatusJson('"Running"'), 'cli-unsupported')
})

test('13a normalizeHostname accepts a valid hostname', () => {
  assert.deepEqual(normalizeHostname('machine1.tailabcd.ts.net'), {
    ok: true,
    name: 'machine1.tailabcd.ts.net',
  })
  assert.equal(normalizeHostname('').ok, false)
})

test('13b normalizeHostname strips one trailing dot', () => {
  assert.deepEqual(normalizeHostname('machine1.tailabcd.ts.net.'), {
    ok: true,
    name: 'machine1.tailabcd.ts.net',
  })
  assert.equal(normalizeHostname('machine1.tailabcd.ts.net..').ok, false)
})

test('13c normalizeHostname lowercases', () => {
  assert.deepEqual(normalizeHostname('Machine1.TailABCD.ts.Net'), {
    ok: true,
    name: 'machine1.tailabcd.ts.net',
  })
})

test('13d normalizeHostname rejects IPv4 literal', () => {
  const result = normalizeHostname('100.64.1.2')
  assert.equal(result.ok, false)
  assert.match(result.error, /IP/)
})

test('13e normalizeHostname rejects IPv6 literal', () => {
  const result = normalizeHostname('fd7a:115c:a1e0::1')
  assert.equal(result.ok, false)
  assert.match(result.error, /IP/)
})

test('13f normalizeHostname rejects scheme', () => {
  const result = normalizeHostname('https://machine1.tailabcd.ts.net')
  assert.equal(result.ok, false)
  assert.equal(typeof result.error, 'string')
})

test('13g normalizeHostname rejects port', () => {
  const result = normalizeHostname('machine1.tailabcd.ts.net:443')
  assert.equal(result.ok, false)
  assert.equal(typeof result.error, 'string')
})

test('13h normalizeHostname rejects path', () => {
  const result = normalizeHostname('machine1.tailabcd.ts.net/path')
  assert.equal(result.ok, false)
  assert.equal(typeof result.error, 'string')
})

test('13i normalizeHostname rejects spaces', () => {
  const result = normalizeHostname('machine 1.tailabcd.ts.net')
  assert.equal(result.ok, false)
  assert.equal(typeof result.error, 'string')
})

test('13j normalizeHostname rejects overlong label', () => {
  const result = normalizeHostname(`${'a'.repeat(64)}.ts.net`)
  assert.equal(result.ok, false)
  assert.match(result.error, /63/)
})

test('13k normalizeHostname rejects overlong hostname', () => {
  const result = normalizeHostname(Array.from({ length: 5 }, () => 'a'.repeat(63)).join('.'))
  assert.equal(result.ok, false)
  assert.match(result.error, /253/)
})

test('13l normalizeHostname rejects control characters', () => {
  const result = normalizeHostname('machine1.tailabcd.ts.net\u0007')
  assert.equal(result.ok, false)
  assert.match(result.error, /control/)
})

function fakeExec(handler) {
  const calls = []
  return {
    calls,
    exec: async (file, args, opts) => {
      calls.push({ file, args, opts })
      return handler(file, args, opts)
    },
  }
}

function probeDeps(overrides = {}) {
  return {
    platform: 'darwin',
    env: {},
    exec: async () => ({ stdout: statusJson(), stderr: '' }),
    access: async () => true,
    now: () => 1700000000000,
    ...overrides,
  }
}

function execFailure(fields) {
  return Object.assign(new Error('exec failed'), fields)
}

test('14 candidateBinaries order and probe exec arguments', async () => {
  assert.deepEqual(candidateBinaries('darwin', {}), [
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    '/opt/homebrew/bin/tailscale',
    '/usr/local/bin/tailscale',
    'tailscale',
  ])
  assert.deepEqual(candidateBinaries('linux', {}), [
    '/usr/bin/tailscale',
    '/usr/local/bin/tailscale',
    '/usr/sbin/tailscale',
    'tailscale',
  ])
  assert.deepEqual(candidateBinaries('win32', {
    ProgramFiles: 'C:\\PF',
    'ProgramFiles(x86)': 'C:\\PF86',
  }), [
    'C:\\PF\\Tailscale\\tailscale.exe',
    'C:\\PF86\\Tailscale\\tailscale.exe',
    'tailscale.exe',
  ])
  assert.deepEqual(candidateBinaries('freebsd', {}), ['tailscale'])

  assert.deepEqual([...STATUS_ARGS], ['status', '--json', '--peers=false'])
  assert.equal(Object.isFrozen(STATUS_ARGS), true)
  assert.throws(() => {
    STATUS_ARGS.push('extra')
  })
  assert.equal(typeof defaultExec, 'function')

  const { exec, calls } = fakeExec(async () => ({ stdout: statusJson(), stderr: '' }))
  const view = await probeTailscale(probeDeps({ exec }))
  assert.equal(view.kind, 'ok')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].args, STATUS_ARGS)
  assert.deepEqual(calls[0].opts, {
    timeout: PROBE_TIMEOUT_MS,
    maxBuffer: 8 * 1024 * 1024,
    encoding: 'utf8',
    windowsHide: true,
    shell: false,
  })
})

test('15 unsupported --peers flag and generic nonzero exit', async () => {
  const flag = fakeExec(async () => {
    throw execFailure({ code: 2, stderr: 'flag provided but not defined: --peers' })
  })
  const flagView = await probeTailscale(probeDeps({ exec: flag.exec }))
  assert.equal(flagView.kind, 'unavailable')
  assert.equal(flagView.reason, 'cli-unsupported')
  assert.match(flagView.detail, /upgrade/i)
  assert.equal(flag.calls.length, 1)

  const boom = fakeExec(async () => {
    throw execFailure({ code: 1, stderr: 'boom' })
  })
  const boomView = await probeTailscale(probeDeps({ exec: boom.exec }))
  assert.equal(boomView.kind, 'unavailable')
  assert.equal(boomView.reason, 'cli-unsupported')
  assert.match(boomView.detail, /code 1/)
  assert.match(boomView.detail, /boom/)
  assert.equal(boom.calls.length, 1)
})

test('16 PATH fallback exec ENOENT yields cli-not-found', async () => {
  const { exec, calls } = fakeExec(async () => {
    throw execFailure({ code: 'ENOENT' })
  })
  const view = await probeTailscale(probeDeps({
    exec,
    access: async () => false,
  }))
  assert.equal(view.kind, 'unavailable')
  assert.equal(view.reason, 'cli-not-found')
  assert.equal(view.detail, 'tailscale executable not found')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].file, 'tailscale')
})

test('17 timeout rejection yields timeout within expected duration', async () => {
  const { exec } = fakeExec((file, args, opts) => new Promise((resolve, reject) => {
    setTimeout(() => reject(execFailure({ killed: true, signal: 'SIGTERM' })), opts.timeout)
  }))
  const started = Date.now()
  const view = await probeTailscale(probeDeps({ exec, timeoutMs: 50 }))
  const elapsed = Date.now() - started
  assert.equal(view.kind, 'unavailable')
  assert.equal(view.reason, 'timeout')
  assert.equal(view.detail, 'status command timed out')
  assert.ok(elapsed > 40, `elapsed ${elapsed}ms`)
  assert.ok(elapsed < 500, `elapsed ${elapsed}ms`)
})

test('18 win32 candidates handle missing ProgramFiles env', () => {
  const withProgramFiles = candidateBinaries('win32', { ProgramFiles: 'C:\\Program Files' })
  assert.equal(withProgramFiles[0], 'C:\\Program Files\\Tailscale\\tailscale.exe')

  const none = candidateBinaries('win32', {})
  assert.deepEqual(none, ['tailscale.exe'])
  assert.equal(none.some(item => item.includes('undefined')), false)
})

test('19 probeTailscale stops at first accessible fixed candidate', async () => {
  const checked = []
  const { exec, calls } = fakeExec(async () => ({ stdout: statusJson(), stderr: '' }))
  const view = await probeTailscale(probeDeps({
    exec,
    access: async path => {
      checked.push(path)
      return path === '/opt/homebrew/bin/tailscale'
    },
  }))
  assert.equal(view.kind, 'ok')
  assert.deepEqual(checked, [
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    '/opt/homebrew/bin/tailscale',
  ])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].file, '/opt/homebrew/bin/tailscale')
})

test('19a EACCES and EPERM rejections yield permission-denied', async () => {
  for (const code of ['EACCES', 'EPERM']) {
    const { exec } = fakeExec(async () => {
      throw execFailure({ code })
    })
    const view = await probeTailscale(probeDeps({ exec }))
    assert.equal(view.kind, 'unavailable')
    assert.equal(view.reason, 'permission-denied')
    assert.equal(view.detail, `cannot execute tailscale: ${code}`)
  }
})

test('19b maxBuffer rejection yields cli-unsupported', async () => {
  const { exec } = fakeExec(async () => {
    throw execFailure({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })
  })
  const view = await probeTailscale(probeDeps({ exec }))
  assert.equal(view.kind, 'unavailable')
  assert.equal(view.reason, 'cli-unsupported')
  assert.equal(view.detail, 'status output exceeded size limit')
})

test('19c success path matches parseStatusJson and injected now', async () => {
  const stdout = fixture('running.json')
  const { exec } = fakeExec(async () => ({ stdout, stderr: '' }))
  const view = await probeTailscale(probeDeps({
    exec,
    now: () => 424242,
  }))
  const expected = parseStatusJson(stdout)
  assert.equal(expected.ok, true)
  assert.equal(view.kind, 'ok')
  assert.deepEqual(view.facts, expected.facts)
  assert.equal(view.probedAt, 424242)
})

test('19d detail sanitization and no stdout leakage', async () => {
  const noisyStderr = `bad\u0007news\u001b[31m ${'x'.repeat(300)}`
  const noisy = fakeExec(async () => {
    throw execFailure({ code: 1, stderr: noisyStderr })
  })
  const noisyView = await probeTailscale(probeDeps({ exec: noisy.exec }))
  assert.equal(noisyView.kind, 'unavailable')
  assert.equal(noisyView.reason, 'cli-unsupported')
  assert.ok(noisyView.detail.length <= 200)
  assert.doesNotMatch(noisyView.detail, /[\x00-\x1f\x7f]/)
  assert.match(noisyView.detail, /^tailscale exited with code 1:/)

  const secretStdout = 'SENSITIVE-STDOUT-FRAGMENT machine1.tailabcd.ts.net'
  const leak = fakeExec(async () => {
    throw execFailure({ code: 1, stderr: 'boom', stdout: secretStdout })
  })
  const leakView = await probeTailscale(probeDeps({ exec: leak.exec }))
  assert.equal(leakView.kind, 'unavailable')
  assert.doesNotMatch(leakView.detail, /SENSITIVE|tailabcd|machine1/)
})

test('19e access throwing is treated as false', async () => {
  const checked = []
  const { exec, calls } = fakeExec(async () => ({ stdout: statusJson(), stderr: '' }))
  const view = await probeTailscale(probeDeps({
    exec,
    access: async path => {
      checked.push(path)
      if (path === '/Applications/Tailscale.app/Contents/MacOS/Tailscale') {
        throw new Error('access failed')
      }
      return path === '/opt/homebrew/bin/tailscale'
    },
  }))
  assert.equal(view.kind, 'ok')
  assert.equal(checked.length, 2)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].file, '/opt/homebrew/bin/tailscale')
})
