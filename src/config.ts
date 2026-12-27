/**
 * Plugin configuration: schema, live volatile refs, env overrides, and
 * settings-page write validation.
 */

import z from '@deepseek-ai/schemastery'
import type { TlsMode } from './tls.ts'

/** Supported upstream modes for reaching the authentic DSH Web UI. */
export type UpstreamMode = 'auto' | 'in-process' | 'managed-web'

export type { TlsMode }

/** Sidebar nav-entry visibility modes. */
export type NavbarEntryMode = 'auto' | 'show' | 'hide'

/** Plugin configuration as written in the patch-file `config:` block. */
export interface Config {
  /** Start the LAN Web reverse-proxy listener (default `true`). */
  enabled?: boolean
  /**
   * Bind target: `'auto'` (preferred private LAN IPv4), `'0.0.0.0'`,
   * interface name (e.g. `'en0'`), or a concrete IPv4/IPv6 literal.
   */
  host?: string
  /** Listen port in `[0, 65535]` (default `3890`; `0` picks an ephemeral port). */
  port?: number
  /** LAN session cookie lifetime in days `[1, 365]` (default `30`). */
  cookieMaxAgeDays?: number
  /** Single-use QR ticket lifetime in ms `[15000, 600000]` (default `120000`). */
  qrTicketTtlMs?: number
  /** Print the LAN URL and terminal QR code when the listener starts (default `true`). */
  printStartupQr?: boolean
  /** Sidebar panel-list entry visibility (default `'auto'`). */
  navbarEntry?: NavbarEntryMode
  /** LAN HTTPS mode: `'off'` (plain HTTP), `'self-signed'` (local Root CA + SAN cert), `'custom'` (PEM pair). */
  tlsMode?: TlsMode
  /** PEM certificate chain path used when `tlsMode === 'custom'`. */
  tlsCert?: string
  /** Unencrypted PEM private key path used when `tlsMode === 'custom'`. */
  tlsKey?: string
  /**
   * Upstream selection:
   * - `'auto'`: `in-process` inside `dsh --profile web`, `managed-web` inside desktop/opentui/tui.
   * - `'in-process'`: attach to the current Host's `webServer` + `connection.authentication`.
   * - `'managed-web'`: spawn a loopback `dsh --profile <upstreamProfile> --no-open --host 127.0.0.1 --port 0`.
   */
  upstreamMode?: UpstreamMode
  /** Profile passed to `dsh --profile <name>` in `managed-web` mode (default `'web'`). */
  upstreamProfile?: string
  /** Executable path/name for `dsh` in `managed-web` mode (default `'dsh'`). */
  dshBin?: string
  /** Enable Tailscale MagicDNS host mode (default `false`). */
  tailscale?: boolean
  /** Tailscale hostname override; empty string auto-detects (default `''`). */
  tailscaleHost?: string
}

/** Fully resolved, immutable runtime configuration. */
export interface ResolvedConfig {
  readonly enabled: boolean
  readonly host: string
  readonly port: number
  readonly cookieMaxAgeDays: number
  readonly qrTicketTtlMs: number
  readonly printStartupQr: boolean
  readonly navbarEntry: NavbarEntryMode
  readonly tlsMode: TlsMode
  readonly tlsCert: string
  readonly tlsKey: string
  readonly upstreamMode: UpstreamMode
  readonly upstreamProfile: string
  readonly dshBin: string
  readonly tailscale: boolean
  readonly tailscaleHost: string
}

/** Schemastery runtime schema. Volatile keys update live without restart. */
export const Config = z.object({
  enabled: z.boolean().default(true).volatile(),
  host: z.string().default('auto').volatile(),
  port: z.number().min(0).max(65535).step(1).default(3890).volatile(),
  cookieMaxAgeDays: z.number().min(1).max(365).step(1).default(30).volatile(),
  qrTicketTtlMs: z.number().min(15000).max(600000).step(1).default(120000).volatile(),
  printStartupQr: z.boolean().default(true).volatile(),
  navbarEntry: z.union([z.const('auto'), z.const('show'), z.const('hide')]).default('auto').volatile(),
  tlsMode: z.union([z.const('off'), z.const('self-signed'), z.const('custom')]).default('off').volatile(),
  tlsCert: z.string().default(''),
  tlsKey: z.string().default(''),
  upstreamMode: z.union([z.const('auto'), z.const('in-process'), z.const('managed-web')]).default('auto'),
  upstreamProfile: z.string().min(1).default('web'),
  dshBin: z.string().min(1).default('dsh'),
  tailscale: z.boolean().default(false).volatile(),
  tailscaleHost: z.string().default('').volatile(),
}) as unknown as z<Config>

/** Volatile keys projected by the host ConfigForm (live writes, not config/write). */
export const VOLATILE_KEYS: readonly string[] = [
  'enabled',
  'host',
  'port',
  'cookieMaxAgeDays',
  'qrTicketTtlMs',
  'printStartupQr',
  'navbarEntry',
  'tlsMode',
  'tailscale',
  'tailscaleHost',
]

/** Identity / lifecycle keys editable via `/api/dsh-remote/config/write`. */
export const IDENTITY_KEYS: readonly string[] = [
  'upstreamMode',
  'upstreamProfile',
  'dshBin',
  'tlsCert',
  'tlsKey',
]

const ALL_CONFIG_KEYS: readonly (keyof ResolvedConfig)[] = [
  'enabled',
  'host',
  'port',
  'cookieMaxAgeDays',
  'qrTicketTtlMs',
  'printStartupQr',
  'navbarEntry',
  'tlsMode',
  'tlsCert',
  'tlsKey',
  'upstreamMode',
  'upstreamProfile',
  'dshBin',
  'tailscale',
  'tailscaleHost',
]

const CONFIG_KEY_SET: ReadonlySet<string> = new Set(ALL_CONFIG_KEYS)

const PROFILE_NAME_PATTERN = /^[A-Za-z0-9._-]+$/

/** Read one config slot: unwraps live `{ get() }` refs from `.volatile()`. */
export function readConfigValue<T>(slot: { get?: () => T } | T): T {
  if (typeof slot === 'object' && slot !== null && typeof (slot as { get?: unknown }).get === 'function') {
    return (slot as { get(): T }).get()
  }
  return slot as T
}

/** Project a possibly-live config object into plain values, keeping unknown keys. */
export function projectLiveConfig(config: Config): Config {
  const raw: Record<string, unknown> = {}
  for (const key of Object.keys(config)) {
    const slot = (config as Record<string, unknown>)[key]
    if (slot === undefined) continue
    const value = CONFIG_KEY_SET.has(key) ? readConfigValue(slot) : slot
    if (value !== undefined) raw[key] = value
  }
  return raw as Config
}

/** Live-config wrapper with a last-good snapshot fallback on mid-run typos. */
export interface LiveConfig {
  now(): ResolvedConfig
  readonly view: ResolvedConfig
}

/** Build a live config façade over a Cordis config object (with env overrides). */
export function liveConfig(config: Config, env: NodeJS.ProcessEnv = process.env): LiveConfig {
  let last = resolveConfig(projectLiveConfig(config), env)
  const now = (): ResolvedConfig => {
    try {
      last = resolveConfig(projectLiveConfig(config), env)
    } catch {
      // Keep last-good resolution if a live edit transiently produces an invalid value.
    }
    return last
  }
  const view = {} as ResolvedConfig
  for (const key of ALL_CONFIG_KEYS) {
    Object.defineProperty(view, key, {
      enumerable: true,
      get: () => Reflect.get(now(), key),
    })
  }
  return { now, view }
}

/** Validate a single panel write via `/api/dsh-remote/config/write`. */
export function validateConfigWrite(key: string, value: unknown): string | undefined {
  if (VOLATILE_KEYS.includes(key)) {
    return `volatile config key "${key}" must be updated via the host settings form`
  }
  if (!IDENTITY_KEYS.includes(key)) {
    return `unknown config key "${key}"`
  }
  switch (key) {
    case 'upstreamMode':
      return value === 'auto' || value === 'in-process' || value === 'managed-web'
        ? undefined
        : 'upstreamMode must be "auto", "in-process", or "managed-web"'
    case 'upstreamProfile':
      return typeof value === 'string' && value.trim() !== '' && PROFILE_NAME_PATTERN.test(value.trim())
        ? undefined
        : 'upstreamProfile must be a non-empty profile name matching [A-Za-z0-9._-]+'
    case 'dshBin':
      return typeof value === 'string' && value.trim() !== '' && !/[\0\r\n]/.test(value)
        ? undefined
        : 'dshBin must be a non-empty executable path or command name'
    case 'tlsCert':
    case 'tlsKey':
      return typeof value === 'string' && !/[\0\r\n]/.test(value)
        ? undefined
        : `${key} must be a file path string without control characters`
    default:
      return `unknown config key "${key}"`
  }
}

function envString(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key]?.trim()
  return value === undefined || value === '' ? undefined : value
}

function envBoolean(env: NodeJS.ProcessEnv, key: string): boolean | undefined {
  const value = envString(env, key)?.toLowerCase()
  if (value === 'on' || value === 'true' || value === '1') return true
  if (value === 'off' || value === 'false' || value === '0') return false
  return undefined
}

function envInteger(env: NodeJS.ProcessEnv, key: string): number | undefined {
  const raw = envString(env, key)
  if (raw === undefined || !/^-?\d+$/.test(raw)) return undefined
  const parsed = Number(raw)
  return Number.isSafeInteger(parsed) ? parsed : undefined
}

/**
 * Resolve and validate config values merged with `DSH_REMOTE_*` env overrides.
 * Config values beat env overrides when explicitly supplied; unknown keys throw.
 */
export function resolveConfig(config: Config | undefined, env: NodeJS.ProcessEnv = process.env): ResolvedConfig {
  if (config !== undefined) {
    for (const key of Object.keys(config)) {
      if (!CONFIG_KEY_SET.has(key)) throw new Error(`dsh-remote: unknown config key "${key}"`)
    }
  }

  const enabled = config?.enabled ?? envBoolean(env, 'DSH_REMOTE_ENABLED') ?? true
  if (typeof enabled !== 'boolean') {
    throw new Error('dsh-remote: enabled must be a boolean')
  }

  const hostRaw = config?.host ?? envString(env, 'DSH_REMOTE_HOST') ?? 'auto'
  if (typeof hostRaw !== 'string' || hostRaw.trim() === '') {
    throw new Error('dsh-remote: host must be a non-empty string')
  }
  const host = hostRaw.trim()

  const port = config?.port ?? envInteger(env, 'DSH_REMOTE_PORT') ?? 3890
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
    throw new Error('dsh-remote: port must be an integer in [0, 65535]')
  }

  const cookieMaxAgeDays = config?.cookieMaxAgeDays ?? 30
  if (!Number.isSafeInteger(cookieMaxAgeDays) || cookieMaxAgeDays < 1 || cookieMaxAgeDays > 365) {
    throw new Error('dsh-remote: cookieMaxAgeDays must be an integer in [1, 365]')
  }

  const qrTicketTtlMs = config?.qrTicketTtlMs ?? 120000
  if (!Number.isSafeInteger(qrTicketTtlMs) || qrTicketTtlMs < 15000 || qrTicketTtlMs > 600000) {
    throw new Error('dsh-remote: qrTicketTtlMs must be an integer in [15000, 600000]')
  }

  const printStartupQr = config?.printStartupQr ?? true
  if (typeof printStartupQr !== 'boolean') {
    throw new Error('dsh-remote: printStartupQr must be a boolean')
  }

  const navbarEntry = config?.navbarEntry ?? 'auto'
  if (navbarEntry !== 'auto' && navbarEntry !== 'show' && navbarEntry !== 'hide') {
    throw new Error('dsh-remote: navbarEntry must be one of "auto", "show", "hide"')
  }

  const envTlsMode = envString(env, 'DSH_REMOTE_TLS_MODE')
  const tlsModeRaw = config?.tlsMode
    ?? (envTlsMode === 'off' || envTlsMode === 'self-signed' || envTlsMode === 'custom' ? envTlsMode : undefined)
  const tlsMode: TlsMode = tlsModeRaw ?? 'off'
  if (tlsMode !== 'off' && tlsMode !== 'self-signed' && tlsMode !== 'custom') {
    throw new Error('dsh-remote: tlsMode must be one of "off", "self-signed", "custom"')
  }

  const tlsCertRaw = config?.tlsCert ?? envString(env, 'DSH_REMOTE_TLS_CERT') ?? ''
  if (typeof tlsCertRaw !== 'string' || /[\0\r\n]/.test(tlsCertRaw)) {
    throw new Error('dsh-remote: tlsCert must be a valid path string')
  }
  const tlsCert = tlsCertRaw.trim()

  const tlsKeyRaw = config?.tlsKey ?? envString(env, 'DSH_REMOTE_TLS_KEY') ?? ''
  if (typeof tlsKeyRaw !== 'string' || /[\0\r\n]/.test(tlsKeyRaw)) {
    throw new Error('dsh-remote: tlsKey must be a valid path string')
  }
  const tlsKey = tlsKeyRaw.trim()

  const envMode = envString(env, 'DSH_REMOTE_UPSTREAM_MODE')
  const modeRaw = config?.upstreamMode
    ?? (envMode === 'auto' || envMode === 'in-process' || envMode === 'managed-web' ? envMode : undefined)
  const upstreamMode = modeRaw ?? 'auto'
  if (upstreamMode !== 'auto' && upstreamMode !== 'in-process' && upstreamMode !== 'managed-web') {
    throw new Error('dsh-remote: upstreamMode must be one of "auto", "in-process", "managed-web"')
  }

  const upstreamProfileRaw = config?.upstreamProfile ?? envString(env, 'DSH_REMOTE_UPSTREAM_PROFILE') ?? 'web'
  if (typeof upstreamProfileRaw !== 'string' || !PROFILE_NAME_PATTERN.test(upstreamProfileRaw.trim())) {
    throw new Error('dsh-remote: upstreamProfile must match [A-Za-z0-9._-]+')
  }
  const upstreamProfile = upstreamProfileRaw.trim()

  const dshBinRaw = config?.dshBin ?? envString(env, 'DSH_REMOTE_BIN') ?? 'dsh'
  if (typeof dshBinRaw !== 'string' || dshBinRaw.trim() === '' || /[\0\r\n]/.test(dshBinRaw)) {
    throw new Error('dsh-remote: dshBin must be a non-empty executable path or command name')
  }
  const dshBin = dshBinRaw.trim()

  const tailscale = config?.tailscale ?? envBoolean(env, 'DSH_REMOTE_TAILSCALE') ?? false
  if (typeof tailscale !== 'boolean') {
    throw new Error('dsh-remote: tailscale must be a boolean')
  }

  const tailscaleHostRaw = config?.tailscaleHost ?? envString(env, 'DSH_REMOTE_TAILSCALE_HOST') ?? ''
  let tailscaleHost: string
  if (typeof tailscaleHostRaw === 'string') {
    tailscaleHost = tailscaleHostRaw.trim()
  } else if (tailscale) {
    throw new Error('dsh-remote: tailscaleHost must be a string')
  } else {
    tailscaleHost = ''
  }

  return Object.freeze({
    enabled,
    host,
    port,
    cookieMaxAgeDays,
    qrTicketTtlMs,
    printStartupQr,
    navbarEntry,
    tlsMode,
    tlsCert,
    tlsKey,
    upstreamMode,
    upstreamProfile,
    dshBin,
    tailscale,
    tailscaleHost,
  })
}
