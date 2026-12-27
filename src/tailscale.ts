/**
 * Parsing of `tailscale status --json` output into structured facts and failure classification.
 */

import { execFile } from 'node:child_process'
import { isIP } from 'node:net'
import { promisify } from 'node:util'

export type ProbeFailure =
  | 'cli-not-found' | 'cli-unsupported' | 'timeout' | 'permission-denied'
  | 'not-running' | 'magicdns-off'
  | 'dnsname-missing' | 'dnsname-invalid' | 'suffix-mismatch' | 'no-ipv4'

export interface TailscaleFacts {
  readonly backendState: string
  readonly magicDnsSuffix: string | undefined
  readonly selfDnsName: string | undefined
  readonly ipv4: string | undefined
  readonly ipv6: string | undefined
}

export type ProbeOutcome =
  | { readonly ok: true; readonly facts: TailscaleFacts }
  | { readonly ok: false; readonly reason: ProbeFailure; readonly detail: string }

export type TailscaleView =
  | { readonly kind: 'ok'; readonly facts: TailscaleFacts; readonly probedAt: number }
  | { readonly kind: 'unavailable'; readonly reason: ProbeFailure; readonly detail: string; readonly probedAt: number }

export type HostnameCheck =
  | { readonly ok: true; readonly name: string }
  | { readonly ok: false; readonly error: string }

const MAX_DETAIL_LENGTH = 200
const MAX_HOSTNAME_LENGTH = 253
const MAX_LABEL_LENGTH = 63

const CONTROL_CHARS = /[\x00-\x1f\x7f]/g
const LABEL_CHARS = /^[a-z0-9-]+$/

/** Trim, lowercase, strip one trailing dot, and validate a hostname; never throws. */
export function normalizeHostname(raw: string): HostnameCheck {
  if (typeof raw !== 'string') return { ok: false, error: 'hostname must be a string' }
  let name = raw.trim().toLowerCase()
  if (name.endsWith('.')) name = name.slice(0, -1)
  if (name === '') return { ok: false, error: 'hostname is empty' }
  if (/[\x00-\x1f\x7f]/.test(name)) return { ok: false, error: 'hostname contains control characters' }
  if (name.length > MAX_HOSTNAME_LENGTH) return { ok: false, error: 'hostname exceeds 253 characters' }
  if (isIP(name) !== 0) return { ok: false, error: 'IP literals are not valid hostnames' }
  for (const label of name.split('.')) {
    if (label === '') return { ok: false, error: 'hostname contains an empty label' }
    if (label.length > MAX_LABEL_LENGTH) return { ok: false, error: 'label exceeds 63 characters' }
    if (!LABEL_CHARS.test(label)) return { ok: false, error: 'label contains invalid characters' }
    if (!/^[a-z0-9]/.test(label) || !/[a-z0-9]$/.test(label)) {
      return { ok: false, error: 'label must start and end with a letter or digit' }
    }
  }
  return { ok: true, name }
}

type JsonObject = Record<string, unknown>

function isRecord(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined
  return value
}

function isOverlayIpv4(address: string): boolean {
  const parts = address.split('.')
  const second = Number(parts[1])
  return parts[0] === '100' && second >= 64 && second <= 127
}

function sanitizeDetail(text: string): string {
  return text.replace(CONTROL_CHARS, '').slice(0, MAX_DETAIL_LENGTH)
}

function fail(reason: ProbeFailure, detail: string): ProbeOutcome {
  return { ok: false, reason, detail: sanitizeDetail(detail) }
}

/** Parse `tailscale status --json` stdout into facts, treating the input as untrusted. */
export function parseStatusJson(stdout: string): ProbeOutcome {
  if (typeof stdout !== 'string' || stdout.trim() === '') {
    return fail('cli-unsupported', 'no status output')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return fail('cli-unsupported', 'status output is not valid JSON')
  }
  if (!isRecord(parsed)) {
    return fail('cli-unsupported', 'status JSON top-level is not an object')
  }

  const stateRaw = parsed.BackendState
  const backendState = typeof stateRaw === 'string' ? stateRaw : '<missing>'
  if (typeof stateRaw !== 'string' || stateRaw !== 'Running') {
    const base = `BackendState=${backendState}`
    if (stateRaw === 'NeedsMachineAuth') {
      return fail('not-running', `${base}; authorization in the Tailscale client is required`)
    }
    return fail('not-running', base)
  }

  const currentTailnet = isRecord(parsed.CurrentTailnet) ? parsed.CurrentTailnet : undefined
  const topMagicSuffix = nonEmptyString(parsed.MagicDNSSuffix)
  const tailnetMagicSuffix = currentTailnet === undefined
    ? undefined
    : nonEmptyString(currentTailnet.MagicDNSSuffix)
  const magicDnsEnabledRaw = currentTailnet?.MagicDNSEnabled
  const magicDnsEnabled = typeof magicDnsEnabledRaw === 'boolean'
    ? magicDnsEnabledRaw
    : topMagicSuffix !== undefined
  if (!magicDnsEnabled) {
    return fail('magicdns-off', 'MagicDNS is disabled')
  }

  const suffixRaw = topMagicSuffix ?? tailnetMagicSuffix
  if (suffixRaw === undefined) {
    return fail('dnsname-invalid', 'MagicDNS suffix is missing')
  }
  const suffixCheck = normalizeHostname(suffixRaw)
  if (!suffixCheck.ok) {
    return fail('dnsname-invalid', `MagicDNS suffix is invalid: ${suffixCheck.error}`)
  }
  const suffix = suffixCheck.name

  const self = isRecord(parsed.Self) ? parsed.Self : undefined
  const dnsNameRaw = self === undefined ? undefined : nonEmptyString(self.DNSName)
  if (dnsNameRaw === undefined) {
    return fail('dnsname-missing', 'Self.DNSName is missing')
  }
  const dnsNameCheck = normalizeHostname(dnsNameRaw)
  if (!dnsNameCheck.ok) {
    return fail('dnsname-invalid', `Self.DNSName is invalid: ${dnsNameCheck.error}`)
  }
  const selfDnsName = dnsNameCheck.name
  if (!selfDnsName.endsWith(`.${suffix}`)) {
    return fail('suffix-mismatch', 'Self.DNSName does not end with the MagicDNS suffix')
  }

  const rawIps = self !== undefined && Array.isArray(self.TailscaleIPs) ? self.TailscaleIPs : []
  let ipv4: string | undefined
  let ipv6: string | undefined
  for (const item of rawIps) {
    if (typeof item !== 'string') continue
    const kind = isIP(item)
    if (kind === 4 && ipv4 === undefined && isOverlayIpv4(item)) {
      ipv4 = item
    } else if (kind === 6 && ipv6 === undefined) {
      ipv6 = item
    }
  }
  if (ipv4 === undefined) {
    return fail('no-ipv4', 'Self.TailscaleIPs has no Tailscale IPv4 address')
  }

  return {
    ok: true,
    facts: {
      backendState: stateRaw,
      magicDnsSuffix: suffix,
      selfDnsName,
      ipv4,
      ipv6,
    },
  }
}

export function toTailscaleView(outcome: ProbeOutcome, probedAt: number): TailscaleView {
  if (outcome.ok) {
    return { kind: 'ok', facts: outcome.facts, probedAt }
  }
  return { kind: 'unavailable', reason: outcome.reason, detail: outcome.detail, probedAt }
}

export const STATUS_ARGS: readonly string[] = Object.freeze(['status', '--json', '--peers=false'])
export const PROBE_TIMEOUT_MS = 2000
export const PROBE_MAX_BUFFER_BYTES = 8 * 1024 * 1024

export type ExecLike = (file: string, args: readonly string[], opts: {
  readonly timeout: number
  readonly maxBuffer: number
  readonly encoding: 'utf8'
  readonly windowsHide: true
  readonly shell: false
}) => Promise<{ readonly stdout: string; readonly stderr: string }>

const execFileAsync = promisify(execFile)

export const defaultExec: ExecLike = async (file, args, opts) => {
  const { stdout, stderr } = await execFileAsync(file, [...args], opts)
  return { stdout, stderr }
}

export function candidateBinaries(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'darwin') {
    return [
      '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
      '/opt/homebrew/bin/tailscale',
      '/usr/local/bin/tailscale',
      'tailscale',
    ]
  }
  if (platform === 'linux') {
    return ['/usr/bin/tailscale', '/usr/local/bin/tailscale', '/usr/sbin/tailscale', 'tailscale']
  }
  if (platform === 'win32') {
    const list: string[] = []
    const programFiles = env.ProgramFiles
    if (typeof programFiles === 'string' && programFiles !== '') {
      list.push(`${programFiles}\\Tailscale\\tailscale.exe`)
    }
    const programFilesX86 = env['ProgramFiles(x86)']
    if (typeof programFilesX86 === 'string' && programFilesX86 !== '') {
      list.push(`${programFilesX86}\\Tailscale\\tailscale.exe`)
    }
    list.push('tailscale.exe')
    return list
  }
  return ['tailscale']
}

function errorField(error: unknown, key: string): unknown {
  if (typeof error === 'object' && error !== null && key in error) {
    return (error as Record<string, unknown>)[key]
  }
  return undefined
}

export function classifyExecError(error: unknown): { readonly reason: ProbeFailure; readonly detail: string } {
  const code = errorField(error, 'code')
  if (code === 'ENOENT') {
    return { reason: 'cli-not-found', detail: 'tailscale executable not found' }
  }
  const killed = errorField(error, 'killed') === true
  const signal = errorField(error, 'signal')
  if (killed || (typeof signal === 'string' && signal !== '') || code === 'ETIMEDOUT') {
    return { reason: 'timeout', detail: 'status command timed out' }
  }
  if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    return { reason: 'cli-unsupported', detail: 'status output exceeded size limit' }
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return { reason: 'permission-denied', detail: sanitizeDetail(`cannot execute tailscale: ${code}`) }
  }
  if (typeof code === 'string') {
    return { reason: 'cli-unsupported', detail: sanitizeDetail(`failed to start tailscale: ${code}`) }
  }
  if (typeof code === 'number') {
    const stderrRaw = errorField(error, 'stderr')
    const stderr = typeof stderrRaw === 'string' ? stderrRaw : ''
    if (code === 2 && (stderr.includes('flag provided but not defined') || stderr.includes('unknown flag'))) {
      return {
        reason: 'cli-unsupported',
        detail: sanitizeDetail('unsupported --peers flag; upgrade Tailscale or set tailscaleHost'),
      }
    }
    return {
      reason: 'cli-unsupported',
      detail: sanitizeDetail(`tailscale exited with code ${code}: ${stderr.slice(0, 120)}`),
    }
  }
  return { reason: 'cli-unsupported', detail: 'tailscale command failed' }
}

export async function probeTailscale(deps: {
  readonly platform: NodeJS.Platform
  readonly env: NodeJS.ProcessEnv
  readonly exec: ExecLike
  readonly access: (path: string) => Promise<boolean>
  readonly now?: () => number
  readonly timeoutMs?: number
}): Promise<TailscaleView> {
  const now = deps.now ?? Date.now
  const timeoutMs = deps.timeoutMs ?? PROBE_TIMEOUT_MS
  const candidates = candidateBinaries(deps.platform, deps.env)
  const fixed = candidates.slice(0, -1)
  let file: string | undefined
  for (const candidate of fixed) {
    let present = false
    try {
      present = await deps.access(candidate)
    } catch {
      present = false
    }
    if (present) {
      file = candidate
      break
    }
  }
  if (file === undefined) file = candidates[candidates.length - 1]

  let stdout: string
  try {
    const result = await deps.exec(file, STATUS_ARGS, {
      timeout: timeoutMs,
      maxBuffer: PROBE_MAX_BUFFER_BYTES,
      encoding: 'utf8',
      windowsHide: true,
      shell: false,
    })
    stdout = result.stdout
  } catch (error) {
    const { reason, detail } = classifyExecError(error)
    return { kind: 'unavailable', reason, detail, probedAt: now() }
  }
  return toTailscaleView(parseStatusJson(stdout), now())
}
