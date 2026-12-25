/**
 * Serialized lifecycle manager coordinating StateStore, RemoteAuthManager,
 * UpstreamTarget (in-process or managed-web), and RemoteProxyServer.
 */

import { RemoteAuthManager, type RemoteDeviceSummary, type QrTicketPublic } from './auth.ts'
import type { ResolvedConfig } from './config.ts'
import { discoverNetworkInterfaces, formatOrigin, resolveBindTarget, type DiscoveredInterface } from './network.ts'
import { RemoteProxyServer } from './proxy.ts'
import { buildQrSvgData, renderTerminalQr, type QrSvgData } from './qr.ts'
import { StateStore } from './state-store.ts'
import { resolveTlsMaterial, type TlsMaterial, type TlsMode } from './tls.ts'
import {
  InProcessUpstream,
  ManagedWebUpstream,
  resolveUpstreamMode,
  type HostContextLike,
  type ResolvedUpstreamMode,
  type UpstreamTarget,
} from './upstream.ts'

export type ServiceState = 'stopped' | 'starting' | 'running' | 'error'

export interface RemoteStatus {
  readonly version: string
  readonly state: ServiceState
  readonly enabled: boolean
  readonly configuredMode: ResolvedConfig['upstreamMode']
  readonly upstreamMode: ResolvedUpstreamMode | undefined
  readonly upstreamProfile: string
  readonly upstreamOrigin: string | undefined
  readonly bindHost: string | undefined
  readonly advertisedHost: string | undefined
  readonly port: number | undefined
  readonly protocol: 'http:' | 'https:' | undefined
  readonly tlsMode: TlsMode
  readonly caCertUrl: string | undefined
  readonly caCertPath: string | undefined
  readonly origin: string | undefined
  readonly candidateUrls: readonly string[]
  readonly interfaces: readonly DiscoveredInterface[]
  readonly accessToken: string
  readonly tokenLoginUrl: string | undefined
  readonly tokenQr: QrSvgData | undefined
  readonly qrTicket: (QrTicketPublic & { readonly qr: QrSvgData }) | undefined
  readonly devices: readonly RemoteDeviceSummary[]
  readonly warning: string | undefined
  readonly error: string | undefined
  readonly singleWriterNote: boolean
  readonly ts: number
}

export interface RemoteManagerOptions {
  readonly ctx: HostContextLike
  readonly store: StateStore
  readonly getConfig: () => ResolvedConfig
  readonly getVersion: () => string
  readonly createUpstream?: (mode: ResolvedUpstreamMode, config: ResolvedConfig, ctx: HostContextLike) => Promise<UpstreamTarget>
  readonly print?: (line: string) => void
  readonly now?: () => number
}

export class RemoteManager {
  private readonly ctx: HostContextLike
  private readonly store: StateStore
  private readonly getConfig: () => ResolvedConfig
  private readonly getVersion: () => string
  private readonly createUpstreamImpl: (mode: ResolvedUpstreamMode, config: ResolvedConfig, ctx: HostContextLike) => Promise<UpstreamTarget>
  private readonly print: (line: string) => void
  private readonly now: () => number

  readonly auth: RemoteAuthManager

  private state: ServiceState = 'stopped'
  private upstream: UpstreamTarget | undefined
  private proxy: RemoteProxyServer | undefined
  private activeBindHost: string | undefined
  private activeAdvertisedHost: string | undefined
  private activeCandidateHosts: readonly string[] = []
  private activeTls: TlsMaterial | undefined
  private activeWarning: string | undefined
  private lastError: string | undefined
  private queue: Promise<void> = Promise.resolve()
  private disposed = false
  private runningSignature: string | undefined

  constructor(options: RemoteManagerOptions) {
    this.ctx = options.ctx
    this.store = options.store
    this.getConfig = options.getConfig
    this.getVersion = options.getVersion
    this.createUpstreamImpl = options.createUpstream ?? defaultCreateUpstream
    this.print = options.print ?? ((line) => { console.log(line) })
    this.now = options.now ?? (() => Date.now())

    this.auth = new RemoteAuthManager({
      store: this.store,
      cookieMaxAgeDays: this.getConfig().cookieMaxAgeDays,
      onDeviceRevoked: (deviceId) => { this.upstream?.revokeDevice(deviceId) },
      now: this.now,
    })
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const task = this.queue.then(work, work)
    this.queue = task.then(() => undefined, () => undefined)
    return task
  }

  private signatureOf(cfg: ResolvedConfig): string {
    return JSON.stringify({
      host: cfg.host,
      port: cfg.port,
      tlsMode: cfg.tlsMode,
      tlsCert: cfg.tlsCert,
      tlsKey: cfg.tlsKey,
      upstreamMode: cfg.upstreamMode,
      upstreamProfile: cfg.upstreamProfile,
      dshBin: cfg.dshBin,
    })
  }

  async init(): Promise<void> {
    await this.auth.init()
  }

  async start(): Promise<void> {
    await this.enqueue(() => this.startInner())
  }

  async stop(): Promise<void> {
    await this.enqueue(() => this.stopInner())
  }

  async restart(): Promise<void> {
    await this.enqueue(async () => {
      await this.stopInner()
      if (!this.disposed) await this.startInner()
    })
  }

  /** Apply live volatile config changes without unnecessary restarts. */
  async applyConfig(cfg: ResolvedConfig): Promise<void> {
    this.auth.setCookieMaxAgeDays(cfg.cookieMaxAgeDays)
    if (this.disposed) return
    if (!cfg.enabled) {
      await this.stop()
      return
    }
    const nextSig = this.signatureOf(cfg)
    if (this.state === 'running' && this.runningSignature === nextSig) return
    await this.restart()
  }

  async rotateToken(revokeSessions = true): Promise<string> {
    await this.auth.init()
    return await this.auth.rotateAccessToken(revokeSessions)
  }

  createQrTicket(): (QrTicketPublic & { readonly qr: QrSvgData }) | undefined {
    const origin = this.getOrigin()
    if (origin === undefined) return undefined
    const cfg = this.getConfig()
    const ticket = this.auth.createQrTicket(origin, cfg.qrTicketTtlMs)
    return { ...ticket, qr: buildQrSvgData(ticket.url) }
  }

  cancelQrTicket(): void {
    this.auth.cancelQrTicket()
  }

  kickDevice(deviceId: string): boolean {
    return this.auth.kickDevice(deviceId)
  }

  kickAllDevices(): number {
    return this.auth.kickAllDevices()
  }

  getOrigin(): string | undefined {
    const port = this.proxy?.port
    const advertised = this.activeAdvertisedHost
    if (port === undefined || advertised === undefined) return undefined
    return formatOrigin(advertised, port, this.proxy?.protocol ?? 'http:')
  }

  async getStatus(): Promise<RemoteStatus> {
    await this.auth.init()
    const cfg = this.getConfig()
    const interfaces = discoverNetworkInterfaces()
    const protocol = this.proxy?.protocol
    const origin = this.getOrigin()
    const port = this.proxy?.port
    const candidateUrls = port === undefined
      ? []
      : this.activeCandidateHosts.map(host => formatOrigin(host, port, protocol ?? 'http:'))
    const tokenLoginUrl = origin === undefined ? undefined : this.auth.getTokenLoginUrl(origin)
    const activeTicket = origin === undefined ? undefined : this.auth.getActiveQrTicket(origin)
    const caCertUrl = origin !== undefined && this.activeTls?.caCert !== undefined
      ? `${origin}/_remote_auth/ca.crt`
      : undefined

    return {
      version: this.getVersion(),
      state: this.state,
      enabled: cfg.enabled,
      configuredMode: cfg.upstreamMode,
      upstreamMode: this.upstream?.mode,
      upstreamProfile: cfg.upstreamProfile,
      upstreamOrigin: this.upstream === undefined
        ? undefined
        : formatOrigin(this.upstream.endpoint.host, this.upstream.endpoint.port, this.upstream.endpoint.protocol),
      bindHost: this.activeBindHost,
      advertisedHost: this.activeAdvertisedHost,
      port,
      protocol,
      tlsMode: cfg.tlsMode,
      caCertUrl,
      caCertPath: this.activeTls?.caCertPath,
      origin,
      candidateUrls,
      interfaces,
      accessToken: this.auth.getAccessToken(),
      tokenLoginUrl,
      tokenQr: tokenLoginUrl === undefined ? undefined : buildQrSvgData(tokenLoginUrl),
      qrTicket: activeTicket === undefined ? undefined : { ...activeTicket, qr: buildQrSvgData(activeTicket.url) },
      devices: this.auth.listDevices(),
      warning: this.activeWarning,
      error: this.lastError,
      singleWriterNote: this.upstream?.mode === 'managed-web',
      ts: this.now(),
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    await this.stop()
  }

  private async startInner(): Promise<void> {
    if (this.disposed || this.state === 'running') return
    const cfg = this.getConfig()
    this.auth.setCookieMaxAgeDays(cfg.cookieMaxAgeDays)
    this.state = 'starting'
    this.lastError = undefined
    this.activeWarning = undefined

    let nextUpstream: UpstreamTarget | undefined
    let nextProxy: RemoteProxyServer | undefined
    try {
      await this.auth.init()
      const discovered = discoverNetworkInterfaces()
      const bind = resolveBindTarget(cfg.host, discovered)
      const tlsMaterial = await resolveTlsMaterial({
        mode: cfg.tlsMode,
        certFile: cfg.tlsCert,
        keyFile: cfg.tlsKey,
        sans: [bind.bindHost, bind.advertisedHost, ...bind.candidateHosts],
      })
      const resolvedMode = resolveUpstreamMode(cfg.upstreamMode, this.ctx)
      nextUpstream = await this.createUpstreamImpl(resolvedMode, cfg, this.ctx)
      nextProxy = new RemoteProxyServer({
        bindHost: bind.bindHost,
        port: cfg.port,
        auth: this.auth,
        upstream: nextUpstream,
        ...(tlsMaterial === undefined ? {} : {
          tls: {
            cert: tlsMaterial.cert,
            key: tlsMaterial.key,
            ...(tlsMaterial.caCert === undefined ? {} : { caCert: tlsMaterial.caCert }),
          },
        }),
        onError: (msg, err) => {
          this.ctx.logger?.warn?.('dsh-remote: %s %o', msg, err)
        },
      })
      const boundPort = await nextProxy.listen()

      this.upstream = nextUpstream
      this.proxy = nextProxy
      this.activeBindHost = bind.bindHost
      this.activeAdvertisedHost = bind.advertisedHost
      this.activeCandidateHosts = bind.candidateHosts
      this.activeTls = tlsMaterial
      this.activeWarning = bind.warning
      this.runningSignature = this.signatureOf(cfg)
      this.state = 'running'

      const origin = formatOrigin(bind.advertisedHost, boundPort, nextProxy.protocol)
      const loginUrl = this.auth.getTokenLoginUrl(origin)
      if (cfg.printStartupQr) {
        this.print(`dsh-remote (${resolvedMode}, ${nextProxy.protocol.slice(0, -1).toUpperCase()}): ${loginUrl}`)
        if (tlsMaterial?.caCert !== undefined) {
          this.print(`dsh-remote CA cert: ${origin}/_remote_auth/ca.crt`)
        }
        if (bind.warning !== undefined) this.print(`dsh-remote warning: ${bind.warning}`)
        this.print(renderTerminalQr(loginUrl))
      }
      this.ctx.logger?.info?.('dsh-remote: listening on %s (mode=%s)', origin, resolvedMode)
    } catch (error) {
      await nextProxy?.close().catch(() => undefined)
      await nextUpstream?.dispose().catch(() => undefined)
      this.upstream = undefined
      this.proxy = undefined
      this.activeBindHost = undefined
      this.activeAdvertisedHost = undefined
      this.activeCandidateHosts = []
      this.activeTls = undefined
      this.runningSignature = undefined
      this.lastError = error instanceof Error ? error.message : String(error)
      this.state = 'error'
      this.ctx.logger?.error?.('dsh-remote: start failed: %s', this.lastError)
    }
  }

  private async stopInner(): Promise<void> {
    const proxy = this.proxy
    const upstream = this.upstream
    this.proxy = undefined
    this.upstream = undefined
    this.activeBindHost = undefined
    this.activeAdvertisedHost = undefined
    this.activeCandidateHosts = []
    this.activeTls = undefined
    this.runningSignature = undefined
    this.auth.kickAllDevices()
    this.auth.cancelQrTicket()
    await proxy?.close().catch(() => undefined)
    await upstream?.dispose().catch(() => undefined)
    this.state = 'stopped'
  }
}

async function defaultCreateUpstream(
  mode: ResolvedUpstreamMode,
  config: ResolvedConfig,
  ctx: HostContextLike,
): Promise<UpstreamTarget> {
  if (mode === 'in-process') {
    return new InProcessUpstream(ctx)
  }
  return await ManagedWebUpstream.start({
    dshBin: config.dshBin,
    profile: config.upstreamProfile,
    logger: ctx.logger,
  })
}
