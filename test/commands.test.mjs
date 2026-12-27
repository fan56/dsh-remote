import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { promises as fsPromises } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  formatQrResult,
  formatQrUnreachableMessage,
  formatStatusText,
  isExecutableFile,
  isTailscaleMode,
  lookupWithTimeout,
  renderTerminalQr,
} from '../lib/index.js'

function baseStatus(overrides = {}) {
  return {
    version: '0.2.0',
    state: 'running',
    enabled: true,
    configuredMode: 'auto',
    upstreamMode: 'in-process',
    upstreamProfile: 'web',
    upstreamOrigin: 'http://127.0.0.1:4010',
    bindHost: '192.168.50.10',
    advertisedHost: '192.168.50.10',
    port: 3890,
    protocol: 'http:',
    tlsMode: 'off',
    caCertUrl: undefined,
    caCertPath: undefined,
    origin: 'http://192.168.50.10:3890',
    candidateUrls: [],
    interfaces: [],
    accessToken: 'fixture-token',
    tokenLoginUrl: 'http://192.168.50.10:3890/?token=fixture-token',
    tokenQr: undefined,
    qrTicket: undefined,
    devices: [],
    warning: undefined,
    error: undefined,
    singleWriterNote: false,
    ts: 1700000000000,
    ...overrides,
  }
}

const tsPlan = { kind: 'tailscale', advertisedHost: 'fakebox.tailfake.ts.net' }

function unreachableTailscale(overrides = {}) {
  return baseStatus({
    origin: 'http://fakebox.tailfake.ts.net:3890',
    tokenLoginUrl: 'http://fakebox.tailfake.ts.net:3890/?token=fixture-token',
    advertisedHost: 'fakebox.tailfake.ts.net',
    tailscalePlan: tsPlan,
    advertisedReachable: false,
    unreachableReason: 'address-gone',
    candidateUrls: ['http://192.168.50.10:3890', 'http://100.64.10.2:3890'],
    ...overrides,
  })
}

test('66 /remote status unreachable Tailscale mode shows reason and candidates without token login url', () => {
  const status = unreachableTailscale()
  const text = formatStatusText(status)
  const lines = text.split('\n')
  const urlIndex = lines.findIndex(line => line.startsWith('url: '))
  assert.ok(urlIndex >= 0)
  assert.equal(lines[urlIndex], 'url: http://fakebox.tailfake.ts.net:3890 — unreachable (address-gone)')
  assert.equal(lines[urlIndex + 1], 'candidates: http://192.168.50.10:3890, http://100.64.10.2:3890')
  assert.equal(lines.filter(line => line.startsWith('candidates: ')).length, 1)
  assert.equal(text.includes('token='), false)
  assert.equal(text.includes('fixture-token'), false)

  const noCandidates = formatStatusText(unreachableTailscale({
    candidateUrls: [],
    unreachableReason: 'ipv6-uncovered',
  }))
  const noCandidateLines = noCandidates.split('\n')
  const noCandidateUrlIndex = noCandidateLines.findIndex(line => line.startsWith('url: '))
  assert.equal(noCandidateLines[noCandidateUrlIndex], 'url: http://fakebox.tailfake.ts.net:3890 — unreachable (ipv6-uncovered)')
  assert.equal(noCandidateLines[noCandidateUrlIndex + 1], 'candidates: (none; run /remote restart to re-detect)')
  assert.equal(noCandidates.includes('token='), false)
})

test('67 /remote status reachable output matches v0.2.0 format item by item', () => {
  const legacy = baseStatus({
    protocol: 'https:',
    tlsMode: 'self-signed',
    origin: 'https://192.168.50.10:3890',
    tokenLoginUrl: 'https://192.168.50.10:3890/?token=fixture-token',
    caCertUrl: 'https://192.168.50.10:3890/_remote_auth/ca.crt',
    candidateUrls: ['https://192.168.50.10:3890', 'https://192.168.50.11:3890'],
    warning: 'fixture warning',
  })
  const expected = [
    'dsh-remote v0.2.0 — state: running (enabled: true)',
    'mode: in-process (configured: auto, profile: web)',
    'url: https://192.168.50.10:3890/?token=fixture-token',
    'tls: self-signed (HTTPS)',
    'ca-cert: https://192.168.50.10:3890/_remote_auth/ca.crt',
    'candidates: https://192.168.50.10:3890, https://192.168.50.11:3890',
    'devices: 0',
    'warning: fixture warning',
  ].join('\n')
  assert.equal(formatStatusText(legacy), expected)

  const tailscaleReachable = {
    ...legacy,
    tailscale: { kind: 'ok', probedAt: 1700000000000, facts: { backendState: 'Running' } },
    tailscalePlan: tsPlan,
    advertisedReachable: true,
    unreachableReason: undefined,
    ipv6Uncovered: false,
    tailscaleHost: 'fakebox.tailfake.ts.net',
    lanOrigin: 'https://192.168.50.10:3890',
  }
  assert.equal(formatStatusText(tailscaleReachable), expected)
})

test('68 /remote qr unreachable Tailscale mode returns error with candidates or restart hint', () => {
  const withCandidates = formatQrResult(unreachableTailscale())
  assert.equal(withCandidates.kind, 'error')
  assert.match(withCandidates.text, /fakebox\.tailfake\.ts\.net/)
  assert.match(withCandidates.text, /unreachable \(address-gone\)/)
  assert.match(withCandidates.text, /http:\/\/192\.168\.50\.10:3890/)
  assert.match(withCandidates.text, /http:\/\/100\.64\.10\.2:3890/)
  assert.match(withCandidates.text, /Run \/remote status for details\./)
  assert.equal(withCandidates.text.includes('token='), false)

  const withoutCandidates = formatQrResult(unreachableTailscale({ candidateUrls: [] }))
  assert.equal(withoutCandidates.kind, 'error')
  assert.match(withoutCandidates.text, /No alternative address is available\./)
  assert.match(withoutCandidates.text, /\/remote restart/)
  assert.equal(withoutCandidates.text.includes('token='), false)
})

test('69 /remote qr not running keeps v0.2.0 message and reachable keeps success shape', () => {
  const stopped = formatQrResult(baseStatus({ state: 'stopped', origin: undefined, tokenLoginUrl: undefined }))
  assert.deepEqual(stopped, { kind: 'error', text: 'dsh-remote is not running. Run /remote on first.' })

  const running = formatQrResult(baseStatus())
  assert.equal(running.kind, 'success')
  assert.equal(
    running.text,
    `http://192.168.50.10:3890/?token=fixture-token\n${renderTerminalQr('http://192.168.50.10:3890/?token=fixture-token')}`,
  )
})

test('69a lookupWithTimeout resolves localhost, returns undefined on failure and timeout, and leaves no open timer', async () => {
  const hosts = await lookupWithTimeout('localhost', 2000)
  assert.ok(Array.isArray(hosts))
  assert.ok(hosts.includes('127.0.0.1'))

  assert.equal(await lookupWithTimeout('no-such-host-xyz.invalid', 2000), undefined)
  assert.equal(await lookupWithTimeout('slow-name-xyz.invalid', 1), undefined)

  const moduleUrl = new URL('../lib/index.js', import.meta.url).href
  const script = `const { lookupWithTimeout } = await import(${JSON.stringify(moduleUrl)}); const result = await lookupWithTimeout('localhost', 60000); if (!Array.isArray(result) || !result.includes('127.0.0.1')) process.exit(2);`
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '--eval', script], { stdio: 'ignore' })
    const killer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error('child process did not exit: lookupWithTimeout timer kept event loop alive'))
    }, 5000)
    child.on('error', (error) => {
      clearTimeout(killer)
      reject(error)
    })
    child.on('exit', (code, signal) => {
      clearTimeout(killer)
      if (code === 0) resolve()
      else reject(new Error(`child exited with code=${code} signal=${signal}`))
    })
  })
})

test('69b Tailscale mode off and reachable matches output without new fields', () => {
  const legacy = baseStatus({
    protocol: 'https:',
    tlsMode: 'self-signed',
    origin: 'https://192.168.50.10:3890',
    tokenLoginUrl: 'https://192.168.50.10:3890/?token=fixture-token',
    candidateUrls: ['https://192.168.50.10:3890', 'https://192.168.50.11:3890'],
  })
  const modeOff = {
    ...legacy,
    tailscale: undefined,
    tailscalePlan: undefined,
    advertisedReachable: true,
    unreachableReason: undefined,
    ipv6Uncovered: false,
    tailscaleHost: '',
    lanOrigin: 'https://192.168.50.10:3890',
  }
  assert.equal(isTailscaleMode(legacy), false)
  assert.equal(isTailscaleMode(modeOff), false)
  assert.equal(formatStatusText(legacy), formatStatusText(modeOff))
  assert.deepEqual(formatQrResult(legacy), formatQrResult(modeOff))
  assert.equal(formatQrUnreachableMessage(legacy), formatQrUnreachableMessage(modeOff))
})

test('R10 isExecutableFile checks regular file and executable bit', async () => {
  const dir = await fsPromises.mkdtemp(join(tmpdir(), 'dsh-remote-exec-'))
  try {
    const plainFile = join(dir, 'plain.txt')
    const execFile = join(dir, 'run.sh')
    await fsPromises.writeFile(plainFile, 'data', { mode: 0o644 })
    await fsPromises.writeFile(execFile, '#!/bin/sh\n', { mode: 0o755 })
    await fsPromises.chmod(plainFile, 0o644)
    await fsPromises.chmod(execFile, 0o755)

    assert.equal(await isExecutableFile(dir), false)
    assert.equal(await isExecutableFile(plainFile), false)
    assert.equal(await isExecutableFile(execFile), true)
    assert.equal(await isExecutableFile(join(dir, 'missing')), false)
  } finally {
    await fsPromises.rm(dir, { recursive: true, force: true })
  }
})
