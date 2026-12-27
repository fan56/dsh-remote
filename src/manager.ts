/**
 * Serialized lifecycle manager coordinating StateStore, RemoteAuthManager,
 * UpstreamTarget (in-process or managed-web), and RemoteProxyServer.
 */

import type { NetworkInterfaceInfo } from 'node:os'
import { RemoteAuthManager, type RemoteDeviceSummary, type QrTicketPublic } from './auth.ts'
import type { ResolvedConfig } from './config.ts'
import { discoverNetworkInterfaces, formatOrigin, resolveBindTarget, type DiscoveredInterface } from './network.ts'
import { RemoteProxyServer, type RemoteProxyServerOptions } from './proxy.ts'
import { buildQrSvgData, renderTerminalQr, type QrSvgData } from './qr.ts'
import { StateStore } from './state-store.ts'
import { normalizeHostname } from './tailscale.ts'
import {
  buildPlan,
  checkAdvertisedReachability,
  deriveSans,
  filterCandidateHosts,
  type TailscalePlan,
  type TailscaleRuntime,
  type TailscaleStatusFields,
  type TsBindPolicy,
  type UnreachableReason,
} from './tailscale-plan.ts'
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

export interface RemoteStatus extends TailscaleStatusFields {
  readonly version: string
  readonly state: ServiceState
  readonly enabled: boolean
  readonly tailscaleMode: boolean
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

export interface RemoteProxyServerLike {
  readonly protocol: 'http:' | 'https:'
  readonly port: number | undefined
  readonly boundHost: string | undefined
  listen(): Promise<number>
  close(): Promise<void>
}

export interface RemoteManagerOptions {
  readonly ctx: HostContextLike
  readonly store: StateStore
  readonly getConfig: () => ResolvedConfig
  readonly getVersion: () => string
  readonly createUpstream?: (mode: ResolvedUpstreamMode, config: ResolvedConfig, ctx: HostContextLike) => Promise<UpstreamTarget>
  readonly print?: (line: string) => void
  readonly now?: () => number
  readonly tailscale?: TailscaleRuntime | undefined
  /** 测试注入：默认 new RemoteProxyServer(opts) */
  readonly createServer?: ((opts: RemoteProxyServerOptions) => RemoteProxyServerLike) | undefined
  /** 测试注入：默认 os.networkInterfaces() */
  readonly networkInterfaces?: (() => NodeJS.Dict<NetworkInterfaceInfo[]>) | undefined
  /** 测试注入：透传给 buildPlan 的 policy */
  readonly bindPolicy?: TsBindPolicy | undefined
}

export function signatureOf(cfg: ResolvedConfig): string {
  const signature: Record<string, unknown> = {
    host: cfg.host,
    port: cfg.port,
    tlsMode: cfg.tlsMode,
    tlsCert: cfg.tlsCert,
    tlsKey: cfg.tlsKey,
    upstreamMode: cfg.upstreamMode,
    upstreamProfile: cfg.upstreamProfile,
    dshBin: cfg.dshBin,
    tailscale: cfg.tailscale,
  }
  if (cfg.tailscale) {
    const check = normalizeHostname(cfg.tailscaleHost)
    signature.tailscaleHost = check.ok ? check.name : cfg.tailscaleHost.trim()
  }
  return JSON.stringify(signature)
}

export class RemoteManager {
  private readonly ctx: HostContextLike
  private readonly store: StateStore
  private readonly getConfig: () => ResolvedConfig
  private readonly getVersion: () => string
  private readonly createUpstreamImpl: (mode: ResolvedUpstreamMode, config: ResolvedConfig, ctx: HostContextLike) => Promise<UpstreamTarget>
  private readonly print: (line: string) => void
  private readonly now: () => number
  private readonly tailscaleRuntime: TailscaleRuntime | undefined
  private readonly createServerImpl: (opts: RemoteProxyServerOptions) => RemoteProxyServerLike
  private readonly networkInterfaces: (() => NodeJS.Dict<NetworkInterfaceInfo[]>) | undefined
  private readonly bindPolicy: TsBindPolicy | undefined

  readonly auth: RemoteAuthManager

  private state: ServiceState = 'stopped'
  private upstream: UpstreamTarget | undefined
  private proxy: RemoteProxyServerLike | undefined
  private activeBindHost: string | undefined
  private activeAdvertisedHost: string | undefined
  private activeCandidateHosts: readonly string[] = []
  private activeTls: TlsMaterial | undefined
  private activeWarning: string | undefined
  private activePlan: TailscalePlan | undefined
  private activeIpv6Uncovered = false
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
    this.tailscaleRuntime = options.tailscale
    this.createServerImpl = options.createServer ?? ((opts) => new RemoteProxyServer(opts))
    this.networkInterfaces = options.networkInterfaces
    this.bindPolicy = options.bindPolicy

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
    const nextSig = signatureOf(cfg)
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
    const rawInterfaces = this.networkInterfaces?.()
    if (cfg.tailscale) {
      const reachable = this.activePlan !== undefined
        && checkAdvertisedReachability({
          plan: this.activePlan,
          boundHost: this.activeBindHost,
          interfaces: rawInterfaces,
        }).ok
      if (!reachable) return undefined
    }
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
    const rawInterfaces = this.networkInterfaces?.()
    const interfaces = discoverNetworkInterfaces(rawInterfaces)
    const protocol = this.proxy?.protocol
    const origin = this.getOrigin()
    const port = this.proxy?.port
    const candidateUrls: readonly string[] = port === undefined
      ? []
      : cfg.tailscale && this.activePlan !== undefined
        ? filterCandidateHosts({
          plan: this.activePlan,
          boundHost: this.activeBindHost,
          hosts: this.activeCandidateHosts,
          interfaces: rawInterfaces,
        }).map(host => formatOrigin(host, port, protocol ?? 'http:'))
        : this.activeCandidateHosts.map(host => formatOrigin(host, port, protocol ?? 'http:'))
    const tokenLoginUrl = origin === undefined ? undefined : this.auth.getTokenLoginUrl(origin)
    const activeTicket = origin === undefined ? undefined : this.auth.getActiveQrTicket(origin)
    const caCertUrl = origin !== undefined && this.activeTls?.caCert !== undefined
      ? `${origin}/_remote_auth/ca.crt`
      : undefined

    let advertisedReachable = true
    let unreachableReason: UnreachableReason | undefined
    if (cfg.tailscale) {
      if (this.activePlan === undefined) {
        advertisedReachable = false
        unreachableReason = 'not-running'
      } else {
        const check = checkAdvertisedReachability({
          plan: this.activePlan,
          boundHost: this.activeBindHost,
          interfaces: rawInterfaces,
        })
        advertisedReachable = check.ok
        unreachableReason = check.ok ? undefined : check.reason
      }
    }
    const plan = cfg.tailscale ? this.activePlan : undefined
    const lanOrigin = cfg.tailscale
      && plan !== undefined
      && plan.lanPrimary !== undefined
      && port !== undefined
      ? formatOrigin(plan.lanPrimary, port, protocol ?? 'http:')
      : undefined

    return {
      version: this.getVersion(),
      state: this.state,
      enabled: cfg.enabled,
      tailscaleMode: cfg.tailscale,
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
      tailscale: cfg.tailscale ? this.tailscaleRuntime?.cache.view : undefined,
      tailscalePlan: plan,
      advertisedReachable,
      unreachableReason,
      ipv6Uncovered: cfg.tailscale ? this.activeIpv6Uncovered : false,
      tailscaleHost: cfg.tailscaleHost.trim(),
      lanOrigin,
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
    this.activePlan = undefined
    this.activeIpv6Uncovered = false

    let nextUpstream: UpstreamTarget | undefined
    let nextProxy: RemoteProxyServerLike | undefined
    try {
      await this.auth.init()
      let tlsMaterial: TlsMaterial | undefined
      let resolvedMode: ResolvedUpstreamMode
      let boundPort: number
      let actualBound: string
      let advertisedHost: string | undefined
      let candidateHosts: readonly string[] = []
      let activeWarning: string | undefined
      let ipv6Uncovered = false
      let effectivePlan: TailscalePlan | undefined

      if (!cfg.tailscale) {
        const discovered = discoverNetworkInterfaces(this.networkInterfaces?.())
        const bind = resolveBindTarget(cfg.host, discovered)
        tlsMaterial = await resolveTlsMaterial({
          mode: cfg.tlsMode,
          certFile: cfg.tlsCert,
          keyFile: cfg.tlsKey,
          sans: [bind.bindHost, bind.advertisedHost, ...bind.candidateHosts],
        })
        resolvedMode = resolveUpstreamMode(cfg.upstreamMode, this.ctx)
        nextUpstream = await this.createUpstreamImpl(resolvedMode, cfg, this.ctx)
        nextProxy = this.createServerImpl({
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
        boundPort = await nextProxy.listen()
        actualBound = bind.bindHost
        advertisedHost = bind.advertisedHost
        candidateHosts = bind.candidateHosts
        activeWarning = bind.warning
      } else {
        const runtime = this.tailscaleRuntime
        const interfaces = this.networkInterfaces?.()
        const plan = await buildPlan({
          cfg: {
            tailscale: true,
            tailscaleHost: cfg.tailscaleHost,
            host: cfg.host,
            tlsMode: cfg.tlsMode,
          },
          forceProbe: true,
          policy: this.bindPolicy,
          cachedView: runtime?.cache.view,
          lastGood: runtime?.cache.facts,
          probe: runtime === undefined
            ? undefined
            : async (timeoutMs) => {
              const view = await runtime.probe(timeoutMs)
              runtime.cache.view = view
              if (view.kind === 'ok') runtime.cache.facts = view.facts
              return view
            },
          resolveName: runtime === undefined
            ? undefined
            : (name, timeoutMs) => runtime.resolveName(name, timeoutMs),
          interfaces,
        })
        const firstAttempt = plan.bindAttempts[0] ?? '127.0.0.1'
        const sans = plan.kind === 'tailscale'
          ? deriveSans(plan, firstAttempt)
          : [firstAttempt, plan.advertisedHost ?? firstAttempt, ...plan.candidateHosts]
        tlsMaterial = await resolveTlsMaterial({
          mode: cfg.tlsMode,
          certFile: cfg.tlsCert,
          keyFile: cfg.tlsKey,
          sans,
        })
        resolvedMode = resolveUpstreamMode(cfg.upstreamMode, this.ctx)
        nextUpstream = await this.createUpstreamImpl(resolvedMode, cfg, this.ctx)
        const proxyOptions = {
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
          onError: (msg: string, err?: unknown) => {
            this.ctx.logger?.warn?.('dsh-remote: %s %o', msg, err)
          },
        }
        const listenWarnings: string[] = []
        let effectiveIpv6Uncovered = plan.ipv6Uncovered
        let finalPlan: TailscalePlan = plan

        if (plan.kind === 'tailscale') {
          let bound: { readonly proxy: RemoteProxyServerLike; readonly port: number; readonly boundHost: string } | undefined
          for (let i = 0; i < plan.bindAttempts.length; i++) {
            const attemptHost = plan.bindAttempts[i] ?? '0.0.0.0'
            const candidate = this.createServerImpl({
              ...proxyOptions,
              bindHost: attemptHost,
              listenOptions: { ipv6Only: false },
            })
            try {
              const port = await candidate.listen()
              bound = {
                proxy: candidate,
                port,
                boundHost: candidate.boundHost ?? plan.bindAttempts[0] ?? attemptHost,
              }
              break
            } catch (error) {
              await candidate.close().catch(() => undefined)
              const code = typeof error === 'object' && error !== null && 'code' in error
                ? (error as { code?: unknown }).code
                : undefined
              const nextHost = plan.bindAttempts[i + 1]
              if (
                (code === 'EADDRNOTAVAIL' || code === 'EAFNOSUPPORT' || code === 'EPROTONOSUPPORT')
                && nextHost !== undefined
              ) {
                listenWarnings.push(`IPv6 listen unavailable (${String(code)}); rebound to ${nextHost}.`)
                effectiveIpv6Uncovered = true
                continue
              }
              throw error
            }
          }
          if (bound === undefined) throw new Error('dsh-remote: no usable bind address')
          const listenInterfaces = this.networkInterfaces?.()
          const reach = checkAdvertisedReachability({
            plan,
            boundHost: bound.boundHost,
            interfaces: listenInterfaces,
          })
          if (!reach.ok) {
            await bound.proxy.close().catch(() => undefined)
            const discovered = discoverNetworkInterfaces(listenInterfaces)
            const bind = resolveBindTarget('0.0.0.0', discovered)
            const fallbackSentence = `Advertised address unreachable (${reach.reason}); falling back to LAN address.`
            const warning = [plan.warning, fallbackSentence, bind.warning]
              .filter((value): value is string => value !== undefined && value !== '')
              .join(' ')
            finalPlan = {
              kind: 'lan-fallback',
              bindPolicy: plan.bindPolicy,
              bindAttempts: [bind.bindHost],
              advertisedHost: bind.advertisedHost,
              advertisedKind: bind.advertisedHost === '127.0.0.1' || bind.advertisedHost === '::1' ? 'loopback' : 'lan-ip',
              tailscaleName: undefined,
              nameSource: undefined,
              nameAddresses: undefined,
              manualHostState: plan.manualHostState,
              manualHostIssue: plan.manualHostIssue,
              lanPrimary: bind.advertisedHost,
              candidateHosts: bind.candidateHosts,
              ipv6Uncovered: effectiveIpv6Uncovered,
              warning: warning === '' ? undefined : warning,
              stale: plan.stale,
              fallbackReason: reach.reason,
              fallbackDetail: 'advertised address unreachable after listen',
              facts: plan.facts,
            }
            const candidate = this.createServerImpl({
              ...proxyOptions,
              bindHost: bind.bindHost,
            })
            boundPort = await candidate.listen()
            nextProxy = candidate
            actualBound = candidate.boundHost ?? bind.bindHost
          } else {
            nextProxy = bound.proxy
            boundPort = bound.port
            actualBound = bound.boundHost
          }
        } else {
          const bindHost = plan.bindAttempts[0] ?? '127.0.0.1'
          nextProxy = this.createServerImpl({
            ...proxyOptions,
            bindHost,
          })
          boundPort = await nextProxy.listen()
          actualBound = nextProxy.boundHost ?? bindHost
        }
        effectivePlan = finalPlan
        advertisedHost = finalPlan.advertisedHost
        candidateHosts = finalPlan.candidateHosts
        ipv6Uncovered = effectiveIpv6Uncovered
        activeWarning = [finalPlan.warning, ...listenWarnings]
          .filter((value): value is string => value !== undefined && value !== '')
          .join(' ') || undefined
      }

      this.upstream = nextUpstream
      this.proxy = nextProxy
      this.activeBindHost = actualBound
      this.activeAdvertisedHost = advertisedHost
      this.activeCandidateHosts = candidateHosts
      this.activeTls = tlsMaterial
      this.activeWarning = activeWarning
      this.activePlan = cfg.tailscale ? effectivePlan : undefined
      this.activeIpv6Uncovered = cfg.tailscale ? ipv6Uncovered : false
      this.runningSignature = signatureOf(cfg)
      this.state = 'running'

      const origin = formatOrigin(advertisedHost ?? '', boundPort, nextProxy.protocol)
      const loginUrl = this.auth.getTokenLoginUrl(origin)
      if (cfg.printStartupQr) {
        this.print(`dsh-remote (${resolvedMode}, ${nextProxy.protocol.slice(0, -1).toUpperCase()}): ${loginUrl}`)
        if (tlsMaterial?.caCert !== undefined) {
          this.print(`dsh-remote CA cert: ${origin}/_remote_auth/ca.crt`)
        }
        if (activeWarning !== undefined) this.print(`dsh-remote warning: ${activeWarning}`)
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
      this.activePlan = undefined
      this.activeIpv6Uncovered = false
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
    this.activePlan = undefined
    this.activeIpv6Uncovered = false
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
