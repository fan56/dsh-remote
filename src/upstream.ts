/**
 * Dual-mode upstream targets for reaching the authentic DSH Web UI:
 * - Mode A (`in-process`): registers an HMAC-verified AuthenticationProvider
 *   on the current Host's `ctx.connection.authentication` and manages one
 *   owner PeerScope per active LAN device.
 * - Mode B (`managed-web`): spawns a loopback child
 *   `dsh --profile <upstreamProfile> --no-open --host 127.0.0.1 --port 0`
 *   guarded by `DSH_REMOTE_UPSTREAM_CHILD=1` and caches one real upstream
 *   cookie jar per LAN device in memory.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { accessSync, constants as fsConstants } from 'node:fs'
import http from 'node:http'
import type { IncomingHttpHeaders } from 'node:http'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import type { UpstreamMode } from './config.ts'

export const UPSTREAM_CHILD_ENV = 'DSH_REMOTE_UPSTREAM_CHILD'
export const PROXY_AUTH_HEADER = 'x-dsh-remote-proxy-auth'

export type ResolvedUpstreamMode = 'in-process' | 'managed-web'

export interface UpstreamEndpoint {
  readonly protocol: 'http:' | 'https:'
  readonly host: string
  readonly port: number
}

export interface UpstreamTarget {
  readonly mode: ResolvedUpstreamMode
  readonly endpoint: UpstreamEndpoint
  /** Build headers that authenticate `deviceId` to the loopback upstream. */
  getAuthHeaders(deviceId: string): Promise<Record<string, string>>
  /** Feed upstream `Set-Cookie` headers back into Mode B's in-memory cookie jar. */
  onUpstreamSetCookie?(deviceId: string, setCookies: readonly string[]): void
  /** Clear cached upstream credentials (e.g. after upstream 401 on restart). */
  invalidateDeviceAuth?(deviceId: string): void
  /** Revoke all upstream peers/cookies associated with `deviceId`. */
  revokeDevice(deviceId: string): void
  /** Cleanly release providers or terminate managed child processes. */
  dispose(): Promise<void>
}

export interface PeerScopeLike {
  readonly id: string
  readonly signal: AbortSignal
  dispose(): Promise<void>
}

export interface HostContextLike {
  get?(name: string): unknown
  readonly webServer?: {
    readonly host: string
    readonly port?: number
    readonly protocol: 'http:' | 'https:'
  }
  readonly webApp?: {
    getAdvertisedUrl(): string
  }
  readonly connection?: {
    readonly authentication?: {
      register(provider: { authenticate(request: {
        headers: Headers | Readonly<Record<string, string | readonly string[] | undefined>>
        socket?: { readonly remoteAddress?: string; readonly destroyed?: boolean } | undefined
      }): PeerScopeLike | undefined }): () => void
    }
    createPeer(options: { readonly principal: { readonly kind: 'owner' }; readonly interactions: 'answer' | 'none' }): PeerScopeLike
  }
  readonly logger?: {
    info?(msg: string, ...args: unknown[]): void
    warn?(msg: string, ...args: unknown[]): void
    error?(msg: string, ...args: unknown[]): void
  }
}

function getService<T>(ctx: HostContextLike, key: string): T | undefined {
  if (typeof ctx.get === 'function') {
    const value = ctx.get(key)
    if (value !== undefined) return value as T
  }
  return (ctx as Record<string, unknown>)[key] as T | undefined
}

function readHeader(
  headers: Headers | Readonly<Record<string, string | readonly string[] | undefined>>,
  name: string,
): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined
  const value = headers[name] ?? headers[name.toLowerCase()]
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value[0]
  return undefined
}

function isLoopbackRemote(remoteAddress: string | undefined): boolean {
  if (remoteAddress === undefined || remoteAddress === '') return true
  if (remoteAddress === '127.0.0.1' || remoteAddress === '::1' || remoteAddress === '::ffff:127.0.0.1') {
    return true
  }
  if (remoteAddress.startsWith('127.')) return true
  if (remoteAddress.startsWith('::ffff:127.')) return true
  return false
}

function normalizeConnectHost(bindHost: string): string {
  const trimmed = bindHost.trim()
  if (trimmed === '::ffff:127.0.0.1') return '127.0.0.1'
  const zoneAt = trimmed.indexOf('%')
  return zoneAt === -1 ? trimmed : trimmed.slice(0, zoneAt)
}

/** Determine whether the current Host supports `in-process` mode. */
export function canUseInProcess(ctx: HostContextLike): boolean {
  const profileContext = getService<{ readonly name?: string }>(ctx, 'profileContext')
  if (profileContext?.name === 'desktop') return false
  const webServer = getService<NonNullable<HostContextLike['webServer']>>(ctx, 'webServer')
  const webApp = getService<NonNullable<HostContextLike['webApp']>>(ctx, 'webApp')
  const connection = getService<NonNullable<HostContextLike['connection']>>(ctx, 'connection')
  const authService = getService<NonNullable<NonNullable<HostContextLike['connection']>['authentication']>>(ctx, 'connection.authentication')
    ?? connection?.authentication
  return webServer !== undefined
    && typeof webServer.port === 'number'
    && webServer.port > 0
    && webApp !== undefined
    && connection !== undefined
    && typeof connection.createPeer === 'function'
    && authService !== undefined
    && typeof authService.register === 'function'
}

/** Resolve `auto | in-process | managed-web` against the live Host Context. */
export function resolveUpstreamMode(configured: UpstreamMode, ctx: HostContextLike): ResolvedUpstreamMode {
  if (configured === 'in-process') return 'in-process'
  if (configured === 'managed-web') return 'managed-web'
  return canUseInProcess(ctx) ? 'in-process' : 'managed-web'
}

/** Mode A: authenticate proxied loopback requests directly against the current Host. */
export class InProcessUpstream implements UpstreamTarget {
  readonly mode: ResolvedUpstreamMode = 'in-process'
  readonly endpoint: UpstreamEndpoint
  private readonly secret: Buffer
  private readonly peers = new Map<string, PeerScopeLike>()
  private readonly unregister: () => void
  private readonly createPeer: (options: { readonly principal: { readonly kind: 'owner' }; readonly interactions: 'answer' }) => PeerScopeLike
  private disposed = false

  constructor(ctx: HostContextLike) {
    const webServer = getService<NonNullable<HostContextLike['webServer']>>(ctx, 'webServer')
    const connection = getService<NonNullable<HostContextLike['connection']>>(ctx, 'connection')
    const authService = getService<NonNullable<NonNullable<HostContextLike['connection']>['authentication']>>(ctx, 'connection.authentication')
      ?? connection?.authentication
    if (webServer === undefined || webServer.port === undefined || webServer.port <= 0) {
      throw new Error('dsh-remote: in-process mode requires an active webServer with a bound port')
    }
    if (connection === undefined || typeof connection.createPeer !== 'function' || authService === undefined || typeof authService.register !== 'function') {
      throw new Error('dsh-remote: in-process mode requires connection and connection.authentication')
    }
    this.endpoint = {
      protocol: webServer.protocol,
      host: normalizeConnectHost(webServer.host),
      port: webServer.port,
    }
    this.secret = randomBytes(32)
    this.createPeer = options => connection.createPeer(options)
    this.unregister = authService.register({
      authenticate: (request) => this.authenticateRequest(request),
    })
  }

  async getAuthHeaders(deviceId: string): Promise<Record<string, string>> {
    const sig = createHmac('sha256', this.secret).update(deviceId).digest('base64url')
    return { [PROXY_AUTH_HEADER]: `${deviceId}.${sig}` }
  }

  revokeDevice(deviceId: string): void {
    const peer = this.peers.get(deviceId)
    if (peer === undefined) return
    this.peers.delete(deviceId)
    void peer.dispose().catch(() => undefined)
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    try { this.unregister() } catch { /* already unregistered */ }
    const active = [...this.peers.values()]
    this.peers.clear()
    await Promise.allSettled(active.map(peer => peer.dispose()))
  }

  private authenticateRequest(request: {
    headers: Headers | Readonly<Record<string, string | readonly string[] | undefined>>
    socket?: { readonly remoteAddress?: string; readonly destroyed?: boolean } | undefined
  }): PeerScopeLike | undefined {
    if (this.disposed) return undefined
    if (request.socket?.destroyed === true) return undefined
    if (!isLoopbackRemote(request.socket?.remoteAddress)) return undefined

    const raw = readHeader(request.headers, PROXY_AUTH_HEADER)
    if (raw === undefined || raw === '') return undefined
    const dot = raw.indexOf('.')
    if (dot <= 0 || dot === raw.length - 1) return undefined
    const deviceId = raw.slice(0, dot)
    const sig = raw.slice(dot + 1)
    const expected = createHmac('sha256', this.secret).update(deviceId).digest('base64url')
    const actualBuf = Buffer.from(sig, 'utf8')
    const expectedBuf = Buffer.from(expected, 'utf8')
    if (actualBuf.byteLength !== expectedBuf.byteLength || !timingSafeEqual(actualBuf, expectedBuf)) {
      return undefined
    }

    const existing = this.peers.get(deviceId)
    if (existing !== undefined && !existing.signal.aborted) return existing
    const peer = this.createPeer({ principal: { kind: 'owner' }, interactions: 'answer' })
    this.peers.set(deviceId, peer)
    peer.signal.addEventListener('abort', () => {
      if (this.peers.get(deviceId) === peer) this.peers.delete(deviceId)
    }, { once: true })
    return peer
  }
}

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
}

const READY_URL_PATTERN = /https?:\/\/(?:127\.0\.0\.1|\[::1\]|localhost):(\d+)\/?\?[^\s]*\btoken=([^\s&#]+)/i

function isExecutableFile(filePath: string): boolean {
  try {
    accessSync(filePath, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Resolve `dsh` executable and child `PATH` for macOS/Linux GUI apps launched
 * with a minimal environment (e.g. Finder/Dock `PATH=/usr/bin:/bin`).
 */
export function resolveDshSpawn(
  dshBin: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): { command: string; env: NodeJS.ProcessEnv } {
  const env: NodeJS.ProcessEnv = { ...baseEnv }
  if (dshBin.includes('/') || dshBin.includes('\\')) {
    return { command: dshBin, env }
  }
  const currentPath = env.PATH ?? ''
  const pathDirs = currentPath.split(delimiter).filter(Boolean)
  for (const dir of pathDirs) {
    if (isExecutableFile(join(dir, dshBin))) {
      return { command: dshBin, env }
    }
  }
  const fallbackDirs = [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(homedir(), '.local', 'bin'),
    join(homedir(), '.npm-global', 'bin'),
  ]
  for (const dir of fallbackDirs) {
    const candidate = join(dir, dshBin)
    if (isExecutableFile(candidate)) {
      const binDir = dirname(candidate)
      env.PATH = pathDirs.includes(binDir)
        ? currentPath
        : (currentPath === '' ? binDir : `${binDir}${delimiter}${currentPath}`)
      return { command: candidate, env }
    }
  }
  return { command: dshBin, env }
}

export interface ManagedWebUpstreamOptions {
  readonly dshBin: string
  readonly profile: string
  readonly startupTimeoutMs?: number
  readonly shutdownGraceMs?: number
  readonly logger?: {
    info?(msg: string, ...args: unknown[]): void
    warn?(msg: string, ...args: unknown[]): void
    error?(msg: string, ...args: unknown[]): void
  }
}

/** Update a per-device cookie jar map from raw HTTP `Set-Cookie` headers. */
function applySetCookies(jar: Map<string, string>, setCookies: readonly string[]): void {
  for (const raw of setCookies) {
    const semi = raw.indexOf(';')
    const pair = semi === -1 ? raw : raw.slice(0, semi)
    const eq = pair.indexOf('=')
    if (eq <= 0) continue
    const name = pair.slice(0, eq).trim()
    const value = pair.slice(eq + 1).trim()
    const maxAgeMatch = /;\s*max-age\s*=\s*(-?\d+)/i.exec(raw)
    if (value === '' || (maxAgeMatch !== null && Number(maxAgeMatch[1]) <= 0)) {
      jar.delete(name)
    } else {
      jar.set(name, value)
    }
  }
}

function serializeCookieJar(jar: Map<string, string>): string {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
}

function formatAuthority(host: string, port: number): string {
  const bracketed = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
  return `${bracketed}:${String(port)}`
}

/** Mode B: spawn an isolated loopback `dsh --profile web` child and mint real cookies per LAN device. */
export class ManagedWebUpstream implements UpstreamTarget {
  readonly mode: ResolvedUpstreamMode = 'managed-web'
  readonly endpoint: UpstreamEndpoint
  private readonly child: ChildProcess
  private readonly launchToken: string
  private readonly shutdownGraceMs: number
  private readonly deviceJars = new Map<string, Map<string, string>>()
  private readonly minting = new Map<string, Promise<Map<string, string>>>()
  private readonly exitHandler: () => void
  private disposed = false

  private constructor(
    child: ChildProcess,
    endpoint: UpstreamEndpoint,
    launchToken: string,
    shutdownGraceMs: number,
  ) {
    this.child = child
    this.endpoint = endpoint
    this.launchToken = launchToken
    this.shutdownGraceMs = shutdownGraceMs
    this.exitHandler = () => {
      try {
        if (this.child.exitCode === null && !this.child.killed) {
          this.child.kill('SIGTERM')
        }
      } catch { /* process exiting */ }
    }
    process.once('exit', this.exitHandler)
  }

  static async start(options: ManagedWebUpstreamOptions): Promise<ManagedWebUpstream> {
    const startupTimeoutMs = options.startupTimeoutMs ?? 30000
    const shutdownGraceMs = options.shutdownGraceMs ?? 4000
    const args = ['--profile', options.profile, '--no-open', '--host', '127.0.0.1', '--port', '0']
    const resolved = resolveDshSpawn(options.dshBin, process.env)
    const child = spawn(resolved.command, args, {
      env: { ...resolved.env, [UPSTREAM_CHILD_ENV]: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdoutBuffer = ''
    let stderrTail = ''
    const appendStderr = (chunk: string): void => {
      stderrTail = `${stderrTail}${chunk}`.slice(-4000)
    }

    const ready = await new Promise<{ endpoint: UpstreamEndpoint; launchToken: string }>((resolve, reject) => {
      let settled = false
      const finish = (err: Error | undefined, value?: { endpoint: UpstreamEndpoint; launchToken: string }): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        child.stdout?.off('data', onStdout)
        child.stderr?.off('data', onStderr)
        child.off('error', onError)
        child.off('exit', onExit)
        if (err !== undefined) {
          try { if (child.exitCode === null) child.kill('SIGTERM') } catch { /* ignore */ }
          reject(err)
        } else {
          resolve(value!)
        }
      }

      const timer = setTimeout(() => {
        const detail = stderrTail.trim()
        finish(new Error(
          `dsh-remote: managed web child timed out after ${String(startupTimeoutMs)}ms`
          + (detail === '' ? '' : ` — stderr: ${detail.slice(-500)}`),
        ))
      }, startupTimeoutMs)
      timer.unref()

      const onStdout = (chunk: Buffer | string): void => {
        stdoutBuffer += stripAnsi(String(chunk))
        const match = READY_URL_PATTERN.exec(stdoutBuffer)
        if (match !== null) {
          const port = Number(match[1])
          const token = match[2] ?? ''
          if (Number.isInteger(port) && port > 0 && token !== '') {
            finish(undefined, {
              endpoint: { protocol: 'http:', host: '127.0.0.1', port },
              launchToken: token,
            })
          }
        }
      }

      const onStderr = (chunk: Buffer | string): void => {
        appendStderr(stripAnsi(String(chunk)))
      }

      const onError = (error: Error): void => {
        finish(new Error(`dsh-remote: failed to spawn "${options.dshBin}": ${error.message}`))
      }

      const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
        const detail = stderrTail.trim()
        finish(new Error(
          `dsh-remote: managed web child exited early (code=${String(code)}, signal=${String(signal)})`
          + (detail === '' ? '' : ` — stderr: ${detail.slice(-500)}`),
        ))
      }

      child.stdout?.setEncoding('utf8')
      child.stderr?.setEncoding('utf8')
      child.stdout?.on('data', onStdout)
      child.stderr?.on('data', onStderr)
      child.once('error', onError)
      child.once('exit', onExit)
    })

    // Drain remaining stdout/stderr so pipes never fill up and block the child.
    child.stdout?.resume()
    child.stderr?.resume()

    return new ManagedWebUpstream(child, ready.endpoint, ready.launchToken, shutdownGraceMs)
  }

  get pid(): number | undefined {
    return this.child.pid
  }

  isAlive(): boolean {
    return !this.disposed && this.child.exitCode === null && this.child.signalCode === null
  }

  async getAuthHeaders(deviceId: string): Promise<Record<string, string>> {
    if (this.disposed) throw new Error('dsh-remote: managed upstream is disposed')
    let jar = this.deviceJars.get(deviceId)
    if (jar === undefined || jar.size === 0) {
      jar = await this.mintDeviceCookie(deviceId)
    }
    const serialized = serializeCookieJar(jar)
    return serialized === '' ? {} : { cookie: serialized }
  }

  onUpstreamSetCookie(deviceId: string, setCookies: readonly string[]): void {
    if (setCookies.length === 0) return
    let jar = this.deviceJars.get(deviceId)
    if (jar === undefined) {
      jar = new Map()
      this.deviceJars.set(deviceId, jar)
    }
    applySetCookies(jar, setCookies)
  }

  invalidateDeviceAuth(deviceId: string): void {
    this.deviceJars.delete(deviceId)
  }

  revokeDevice(deviceId: string): void {
    this.deviceJars.delete(deviceId)
    this.minting.delete(deviceId)
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    process.off('exit', this.exitHandler)
    this.deviceJars.clear()
    this.minting.clear()

    if (this.child.exitCode !== null || this.child.signalCode !== null) return
    await new Promise<void>((resolve) => {
      let done = false
      const finish = (): void => {
        if (done) return
        done = true
        clearTimeout(killTimer)
        this.child.off('exit', finish)
        this.child.off('close', finish)
        resolve()
      }
      const killTimer = setTimeout(() => {
        try { this.child.kill('SIGKILL') } catch { /* already dead */ }
        // Safety resolve if SIGKILL exit event is delayed.
        setTimeout(finish, 1000).unref()
      }, this.shutdownGraceMs)
      killTimer.unref()
      this.child.once('exit', finish)
      this.child.once('close', finish)
      try {
        this.child.kill('SIGTERM')
      } catch {
        finish()
      }
    })
  }

  private mintDeviceCookie(deviceId: string): Promise<Map<string, string>> {
    const existing = this.minting.get(deviceId)
    if (existing !== undefined) return existing
    const task = new Promise<Map<string, string>>((resolve, reject) => {
      const authority = formatAuthority(this.endpoint.host, this.endpoint.port)
      const req = http.request({
        hostname: this.endpoint.host,
        port: this.endpoint.port,
        path: `/?token=${encodeURIComponent(this.launchToken)}`,
        method: 'GET',
        headers: { host: authority },
        timeout: 10000,
      }, (res) => {
        res.resume()
        const rawCookies = res.headers['set-cookie'] ?? []
        const list = Array.isArray(rawCookies) ? rawCookies : [rawCookies]
        const jar = new Map<string, string>()
        applySetCookies(jar, list)
        if (jar.size === 0) {
          reject(new Error(`dsh-remote: upstream token exchange returned HTTP ${String(res.statusCode)} without Set-Cookie`))
          return
        }
        this.deviceJars.set(deviceId, jar)
        resolve(jar)
      })
      req.once('timeout', () => {
        req.destroy(new Error('dsh-remote: upstream token exchange timed out'))
      })
      req.once('error', reject)
      req.end()
    }).finally(() => {
      this.minting.delete(deviceId)
    })
    this.minting.set(deviceId, task)
    return task
  }
}

export function extractSetCookieHeaders(headers: IncomingHttpHeaders): string[] {
  const raw = headers['set-cookie']
  if (raw === undefined) return []
  return Array.isArray(raw) ? [...raw] : [raw]
}
