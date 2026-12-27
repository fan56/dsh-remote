/**
 * dsh-remote — expose the authentic official DSH `web` profile UI over your
 * local network via an authenticating HTTP/1.1 + SSE + WebSocket reverse proxy.
 *
 * Dual-mode upstream:
 * - `in-process`: inside `dsh --profile web`, attaches to the live `webServer`
 *   via an HMAC-verified `AuthenticationProvider`.
 * - `managed-web`: inside `desktop` / `opentui` / `tui`, spawns a loopback
 *   `dsh --profile web --no-open --host 127.0.0.1 --port 0` child guarded by
 *   `DSH_REMOTE_UPSTREAM_CHILD=1`.
 *
 * @module @aiwayds/dsh-remote
 */

import { promises as dnsPromises } from 'node:dns'
import { constants as fsConstants, promises as fsPromises, readFileSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import {
  Config,
  IDENTITY_KEYS,
  VOLATILE_KEYS,
  liveConfig,
  projectLiveConfig,
  readConfigValue,
  resolveConfig,
  validateConfigWrite,
  type LiveConfig,
  type ResolvedConfig,
} from './config.ts'
import { RemoteManager, type RemoteStatus } from './manager.ts'
import { discoverNetworkInterfaces, formatOrigin, resolveBindTarget } from './network.ts'
import { PANEL_API_PREFIX, PANEL_ENDPOINTS, formatQrUnreachableMessage, registerPanelRpc } from './panel-rpc.ts'
import { RemoteProxyServer } from './proxy.ts'
import { buildQrSvgData, renderTerminalQr } from './qr.ts'
import { StateStore, resolveStatePath } from './state-store.ts'
import { defaultExec, probeTailscale } from './tailscale.ts'
import type { TailscaleRuntime } from './tailscale-plan.ts'
import { resolveTlsDir, resolveTlsMaterial, type TlsMaterial, type TlsMode } from './tls.ts'
import {
  InProcessUpstream,
  ManagedWebUpstream,
  PROXY_AUTH_HEADER,
  UPSTREAM_CHILD_ENV,
  canUseInProcess,
  resolveDshSpawn,
  resolveUpstreamMode,
  type HostContextLike,
} from './upstream.ts'

export const name = 'dsh-remote'
export const inject: string[] = []

export {
  Config,
  IDENTITY_KEYS,
  VOLATILE_KEYS,
  PANEL_API_PREFIX,
  PANEL_ENDPOINTS,
  PROXY_AUTH_HEADER,
  UPSTREAM_CHILD_ENV,
  RemoteManager,
  RemoteProxyServer,
  InProcessUpstream,
  ManagedWebUpstream,
  StateStore,
  buildQrSvgData,
  canUseInProcess,
  discoverNetworkInterfaces,
  formatOrigin,
  formatQrResult,
  formatQrUnreachableMessage,
  formatStatusText,
  isExecutableFile,
  isTailscaleMode,
  liveConfig,
  lookupWithTimeout,
  projectLiveConfig,
  readConfigValue,
  renderTerminalQr,
  resolveBindTarget,
  resolveConfig,
  resolveDshSpawn,
  resolveStatePath,
  resolveTlsDir,
  resolveTlsMaterial,
  resolveUpstreamMode,
  validateConfigWrite,
}
export type { LiveConfig, ResolvedConfig, RemoteStatus, TlsMaterial, TlsMode }

interface CommandInvocationLike {
  readonly args?: string
}

interface CommandsSeam {
  register(def: {
    name: string
    description: string
    handler(invocation: CommandInvocationLike): Promise<{ kind: 'success' | 'error'; text: string }>
  }): () => void
}

function readPackageVersion(): string {
  try {
    const raw = readFileSync(new URL('../package.json', import.meta.url), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (parsed !== null && typeof parsed === 'object' && typeof (parsed as { version?: unknown }).version === 'string') {
      return (parsed as { version: string }).version
    }
  } catch {
    // unreadable manifest
  }
  return ''
}

function isTailscaleMode(status: Pick<RemoteStatus, 'tailscalePlan'>): boolean {
  return status.tailscalePlan !== undefined && status.tailscalePlan.kind !== 'legacy'
}

async function isExecutableFile(path: string): Promise<boolean> {
  try {
    const stats = await fsPromises.stat(path)
    if (!stats.isFile()) return false
    await fsPromises.access(path, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

async function lookupWithTimeout(name: string, timeoutMs: number): Promise<readonly string[] | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), timeoutMs)
      timer.unref()
    })
    const lookup = dnsPromises.lookup(name, { all: true }).then(entries => entries.map(entry => entry.address))
    return await Promise.race([lookup, timeout])
  } catch {
    return undefined
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

function formatStatusText(status: RemoteStatus, tailscaleMode: boolean = isTailscaleMode(status)): string {
  const lines = [
    `dsh-remote v${status.version || '0.0.0'} — state: ${status.state} (enabled: ${String(status.enabled)})`,
    `mode: ${status.upstreamMode ?? status.configuredMode} (configured: ${status.configuredMode}, profile: ${status.upstreamProfile})`,
  ]
  const unreachable = tailscaleMode && status.state === 'running' && status.advertisedReachable === false
  if (status.origin !== undefined) {
    if (unreachable) {
      lines.push(`url: ${status.origin} — unreachable (${status.unreachableReason ?? 'unknown'})`)
      lines.push(status.candidateUrls.length > 0
        ? `candidates: ${status.candidateUrls.join(', ')}`
        : 'candidates: (none; run /remote restart to re-detect)')
    } else {
      lines.push(`url: ${status.tokenLoginUrl ?? status.origin}`)
    }
  }
  lines.push(`tls: ${status.tlsMode}${status.protocol === undefined ? '' : ` (${status.protocol.slice(0, -1).toUpperCase()})`}`)
  if (status.caCertUrl !== undefined) {
    lines.push(`ca-cert: ${status.caCertUrl}`)
  }
  if (!unreachable && status.candidateUrls.length > 1) {
    lines.push(`candidates: ${status.candidateUrls.join(', ')}`)
  }
  lines.push(`devices: ${String(status.devices.length)}`)
  if (status.warning !== undefined) lines.push(`warning: ${status.warning}`)
  if (status.error !== undefined) lines.push(`error: ${status.error}`)
  return lines.join('\n')
}

function formatQrResult(
  status: RemoteStatus,
  tailscaleMode: boolean = isTailscaleMode(status),
): { kind: 'success' | 'error'; text: string } {
  if (status.tokenLoginUrl === undefined) {
    return { kind: 'error', text: 'dsh-remote is not running. Run /remote on first.' }
  }
  if (tailscaleMode && status.state === 'running' && status.advertisedReachable === false) {
    return { kind: 'error', text: formatQrUnreachableMessage(status) }
  }
  return { kind: 'success', text: `${status.tokenLoginUrl}\n${renderTerminalQr(status.tokenLoginUrl)}` }
}

export function apply(ctx: Context, rawConfig?: Config): void {
  // Recursion guard: the spawned loopback `dsh --profile web` child sets this env var
  // so installing `@aiwayds/dsh-remote` in both desktop and web never loops.
  if (process.env[UPSTREAM_CHILD_ENV] === '1') {
    return
  }

  const configObj = (rawConfig ?? {}) as Config
  const live = liveConfig(configObj)
  const store = new StateStore(resolveStatePath())

  let enabledOverride: boolean | undefined
  const effectiveConfig = (): ResolvedConfig => {
    const current = live.now()
    if (enabledOverride === undefined) return current
    return Object.freeze({ ...current, enabled: enabledOverride })
  }

  const tailscaleRuntime: TailscaleRuntime = {
    cache: { view: undefined, facts: undefined },
    probe: (timeoutMs) => probeTailscale({
      platform: process.platform,
      env: process.env,
      exec: defaultExec,
      access: isExecutableFile,
      timeoutMs,
    }),
    resolveName: (name, timeoutMs) => lookupWithTimeout(name, timeoutMs),
  }

  const manager = new RemoteManager({
    ctx: ctx as unknown as HostContextLike,
    store,
    getConfig: effectiveConfig,
    getVersion: readPackageVersion,
    tailscale: tailscaleRuntime,
  })

  // React to host live volatile-config updates without polling.
  const anyCtx = ctx as unknown as {
    on?(event: string, listener: () => void): () => void
    inject?(deps: string[], callback: (subCtx: HostContextLike) => void): void
    get?(key: string): unknown
    effect?(callback: () => (() => void | Promise<void>), label?: string): void
    logger?: { warn?(msg: string, ...args: unknown[]): void }
    fiber?: { entry?: unknown }
  }
  if (typeof anyCtx.on === 'function') {
    const offVolatile = anyCtx.on('loader/volatile-update', () => {
      enabledOverride = undefined
      void manager.applyConfig(effectiveConfig())
    })
    if (typeof offVolatile === 'function' && typeof anyCtx.effect === 'function') {
      anyCtx.effect(() => offVolatile, 'dsh-remote: volatile update listener')
    }
  }

  const getConfigEntry = (): unknown => {
    const editor = anyCtx.get?.('configEditor') as
      | { entries?(): Array<{ options?: { id?: unknown } }> }
      | undefined
    const fromEditor = editor?.entries?.().find(row => row.options?.id === 'dsh-remote')
    return fromEditor ?? anyCtx.fiber?.entry
  }

  const editConfig = (() => {
    const editor = anyCtx.get?.('configEditor') as
      | { edit(e: unknown, c: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>): Promise<void> }
      | undefined
    if (editor === undefined || typeof editor.edit !== 'function') return undefined
    return (entry: unknown, change: (current: Record<string, unknown>) => Record<string, unknown>) =>
      editor.edit(entry, current => change(current))
  })()

  // Register `/api/dsh-remote/*` panel RPC routes when `connection` is present.
  try {
    anyCtx.inject?.(['connection'], (cctx) => {
      const disposers = registerPanelRpc(cctx as Parameters<typeof registerPanelRpc>[0], {
        getStatus: () => manager.getStatus(),
        toggle: async (enabled) => {
          enabledOverride = enabled
          if (enabled) await manager.start()
          else await manager.stop()
          return await manager.getStatus()
        },
        rotateToken: async (revokeSessions) => {
          await manager.rotateToken(revokeSessions)
          return await manager.getStatus()
        },
        createQrTicket: async () => {
          manager.createQrTicket()
          return await manager.getStatus()
        },
        cancelQrTicket: async () => {
          manager.cancelQrTicket()
          return await manager.getStatus()
        },
        kickDevice: async (deviceId) => {
          const kicked = manager.kickDevice(deviceId)
          return { kicked, status: await manager.getStatus() }
        },
        kickAllDevices: async () => {
          const kicked = manager.kickAllDevices()
          return { kicked, status: await manager.getStatus() }
        },
        restart: async () => {
          await manager.restart()
          return await manager.getStatus()
        },
        getConfigEntry,
        editConfig,
      })
      if (disposers.length > 0 && typeof anyCtx.effect === 'function') {
        anyCtx.effect(() => () => {
          for (const dispose of disposers) dispose()
        }, 'dsh-remote: panel rpc routes')
      }
    })
  } catch (error) {
    anyCtx.logger?.warn?.('dsh-remote: panel rpc registration failed: %o', error)
  }

  // Register `/remote` slash command when `commands` service exists.
  try {
    const commands = anyCtx.get?.('commands') as CommandsSeam | undefined
    if (commands !== undefined && typeof commands.register === 'function') {
      const disposeCmd = commands.register({
        name: 'remote',
        description: '控制局域网 Web 远程入口（status | on | off | rotate | kick | qr；开启 Tailscale 模式后使用 Tailscale 域名）',
        handler: async (invocation) => {
          const parts = (invocation.args ?? '').trim().split(/\s+/).filter(Boolean)
          const sub = (parts[0] ?? 'status').toLowerCase()
          try {
            if (sub === 'status') {
              return { kind: 'success', text: formatStatusText(await manager.getStatus()) }
            }
            if (sub === 'on' || sub === 'start') {
              enabledOverride = true
              await manager.start()
              return { kind: 'success', text: formatStatusText(await manager.getStatus()) }
            }
            if (sub === 'off' || sub === 'stop') {
              enabledOverride = false
              await manager.stop()
              return { kind: 'success', text: formatStatusText(await manager.getStatus()) }
            }
            if (sub === 'rotate') {
              await manager.rotateToken(true)
              return { kind: 'success', text: `Token rotated and all devices disconnected.\n${formatStatusText(await manager.getStatus())}` }
            }
            if (sub === 'kick') {
              const id = parts[1]
              if (id === undefined || id === 'all') {
                const count = manager.kickAllDevices()
                return { kind: 'success', text: `Disconnected ${String(count)} device(s).` }
              }
              const ok = manager.kickDevice(id)
              return { kind: ok ? 'success' : 'error', text: ok ? `Disconnected device ${id}.` : `Device ${id} not found.` }
            }
            if (sub === 'qr') {
              return formatQrResult(await manager.getStatus())
            }
            return { kind: 'error', text: 'Usage: /remote [status|on|off|rotate|kick [id|all]|qr]' }
          } catch (error) {
            return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
          }
        },
      })
      if (typeof disposeCmd === 'function' && typeof anyCtx.effect === 'function') {
        anyCtx.effect(() => disposeCmd, 'dsh-remote: /remote command')
      }
    }
  } catch (error) {
    anyCtx.logger?.warn?.('dsh-remote: /remote command registration failed: %o', error)
  }

  // Start after `webServer` is available when in `in-process` mode (or right away in managed-web).
  const initial = effectiveConfig()
  const boot = (): void => {
    if (effectiveConfig().enabled) {
      void manager.start()
    }
  }

  const profileContext = anyCtx.get?.('profileContext') as { readonly name?: string } | undefined
  if (initial.upstreamMode === 'in-process' || (initial.upstreamMode === 'auto' && profileContext?.name === 'web')) {
    let started = false
    anyCtx.inject?.(['webServer', 'webApp', 'connection.authentication'], () => {
      if (started) return
      started = true
      const settled = (anyCtx.get?.('loader') as { await?(): Promise<void> } | undefined)?.await?.()
      if (settled !== undefined) {
        void settled.then(() => boot(), () => boot())
      } else {
        boot()
      }
    })
  } else {
    boot()
  }

  if (typeof anyCtx.effect === 'function') {
    anyCtx.effect(() => async () => {
      await manager.dispose()
    }, 'dsh-remote: stop proxy and managed upstream')
  }
}
