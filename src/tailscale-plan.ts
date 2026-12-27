/**
 * Startup binding plan: which addresses to try, which name to advertise,
 * and whether a manually configured tailscaleHost can be used.
 */

import { isIP } from 'node:net'
import type { NetworkInterfaceInfo } from 'node:os'
import {
  discoverNetworkInterfaces,
  hasGlobalIpv6,
  isCoveredByBind,
  listLocalAddresses,
  resolveBindTarget,
  type DiscoveredInterface,
  type ResolvedBindTarget,
} from './network.js'
import {
  normalizeHostname,
  type ProbeFailure,
  type TailscaleFacts,
  type TailscaleView,
} from './tailscale.js'

export type TsBindPolicy = 'dual-stack' | 'ipv4-only' | 'dual-stack-auto'
/** 绑定策略。本轮取 ipv4-only：只监听 IPv4，不暴露到公网 IPv6 */
export const TS_BIND_POLICY: TsBindPolicy = 'ipv4-only'
export const STARTUP_PLAN_BUDGET_MS = 2000
const MIN_MANUAL_RESOLVE_MS = 200

export type PlanKind = 'legacy' | 'tailscale' | 'lan-fallback'
export type AdvertisedKind = 'magic-dns' | 'lan-ip' | 'loopback'
export type NameSource = 'detected' | 'manual'
export type ManualHostState = 'unset' | 'invalid' | 'unverified' | 'verified-tailscale' | 'verified-lan' | 'equals-detected'
export type FallbackReason = ProbeFailure | 'address-gone' | 'bind-mismatch' | 'not-running' | 'ipv6-uncovered'

export interface TailscalePlan {
  readonly kind: PlanKind
  readonly bindPolicy: TsBindPolicy | undefined
  readonly bindAttempts: readonly string[]
  readonly advertisedHost: string | undefined
  readonly advertisedKind: AdvertisedKind | undefined
  readonly tailscaleName: string | undefined
  readonly nameSource: NameSource | undefined
  readonly nameAddresses: readonly string[] | undefined
  readonly manualHostState: ManualHostState
  readonly manualHostIssue: string | undefined
  readonly lanPrimary: string | undefined
  readonly candidateHosts: readonly string[]
  readonly ipv6Uncovered: boolean
  readonly warning: string | undefined
  readonly stale: boolean
  readonly fallbackReason: FallbackReason | undefined
  readonly fallbackDetail: string | undefined
  readonly facts: TailscaleFacts | undefined
}

export interface PlanInput {
  readonly cfg: {
    readonly tailscale: boolean
    readonly tailscaleHost: string
    readonly host: string
    readonly tlsMode?: string | undefined
  }
  readonly forceProbe?: boolean | undefined
  readonly cachedView?: TailscaleView | undefined
  readonly lastGood?: TailscaleFacts | undefined
  readonly probe?: ((timeoutMs: number) => Promise<TailscaleView>) | undefined
  readonly resolveName?: ((name: string, timeoutMs: number) => Promise<readonly string[] | undefined>) | undefined
  readonly interfaces?: NodeJS.Dict<NetworkInterfaceInfo[]> | undefined
  readonly now?: () => number
  readonly policy?: TsBindPolicy | undefined
}

const DUAL_STACK_WARNING = 'Tailscale mode: listening on :: (dual stack). Reachable on every IPv4 and IPv6 address of this machine, including LAN, Tailscale, and global IPv6 if any. Tailscale ACLs only cover tailnet traffic; limit other access with a router or host firewall.'
const IPV4_ONLY_WARNING = 'Tailscale mode: listening on 0.0.0.0 (IPv4 only). Reachable on every IPv4 address of this machine, including LAN, Tailscale 100.x, and any public IPv4 address if this machine has one. Tailscale ACLs only cover tailnet traffic; limit other access with a router or host firewall.'
const AUTO_REBIND_WARNING = 'Global IPv6 detected; binding 0.0.0.0 instead of :: to avoid exposing the service on public IPv6.'
const STALE_WARNING = 'Using previously detected Tailscale name; re-run restart to refresh.'
const TLS_OFF_WARNING = 'tlsMode is off: traffic is plain HTTP on every reachable address, and the login token is unencrypted.'

export function viewTtlMs(view: TailscaleView): number {
  if (view.kind === 'ok') return 60000
  if (view.reason === 'timeout' || view.reason === 'not-running') return 15000
  if (view.reason === 'cli-not-found') return 120000
  return 60000
}

export function isViewFresh(view: TailscaleView | undefined, now: number): boolean {
  if (view === undefined) return false
  return now - view.probedAt < viewTtlMs(view)
}

function joinWarnings(parts: ReadonlyArray<string | undefined>): string | undefined {
  const filtered = parts.filter((part): part is string => part !== undefined && part !== '')
  return filtered.length > 0 ? filtered.join(' ') : undefined
}

function withTlsWarning(warning: string | undefined, tlsMode: string | undefined): string | undefined {
  if (tlsMode !== 'off') return warning
  return joinWarnings([warning, TLS_OFF_WARNING])
}

function dedupe(values: ReadonlyArray<string>): string[] {
  return Array.from(new Set(values))
}

function advertisedKindOf(host: string): AdvertisedKind {
  return host === '127.0.0.1' || host === '::1' ? 'loopback' : 'lan-ip'
}

function unavailableView(reason: ProbeFailure, detail: string, probedAt: number): TailscaleView {
  return { kind: 'unavailable', reason, detail, probedAt }
}

interface LegacyFields {
  readonly legacy: ResolvedBindTarget
  readonly bindAttempts: readonly string[]
  readonly advertisedHost: string
  readonly advertisedKind: AdvertisedKind
  readonly lanPrimary: string
  readonly candidateHosts: readonly string[]
}

function legacyFields(cfgHost: string, discovered: readonly DiscoveredInterface[]): LegacyFields {
  const legacy = resolveBindTarget(cfgHost, discovered)
  return {
    legacy,
    bindAttempts: [legacy.bindHost],
    advertisedHost: legacy.advertisedHost,
    advertisedKind: advertisedKindOf(legacy.advertisedHost),
    lanPrimary: legacy.advertisedHost,
    candidateHosts: legacy.candidateHosts,
  }
}

function buildLegacyPlan(cfgHost: string, discovered: readonly DiscoveredInterface[]): TailscalePlan {
  const fields = legacyFields(cfgHost, discovered)
  return {
    kind: 'legacy',
    bindPolicy: undefined,
    bindAttempts: fields.bindAttempts,
    advertisedHost: fields.advertisedHost,
    advertisedKind: fields.advertisedKind,
    tailscaleName: undefined,
    nameSource: undefined,
    nameAddresses: undefined,
    manualHostState: 'unset',
    manualHostIssue: undefined,
    lanPrimary: fields.lanPrimary,
    candidateHosts: fields.candidateHosts,
    ipv6Uncovered: false,
    warning: fields.legacy.warning,
    stale: false,
    fallbackReason: undefined,
    fallbackDetail: undefined,
    facts: undefined,
  }
}

interface PolicyResolution {
  readonly policy: TsBindPolicy
  readonly bindHost: string
  readonly bindAttempts: readonly string[]
  readonly ipv6Uncovered: boolean
  readonly warning: string
  readonly rebindWarning: string | undefined
}

function resolvePolicy(requested: TsBindPolicy, interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> | undefined): PolicyResolution {
  if (requested === 'dual-stack') {
    return {
      policy: 'dual-stack',
      bindHost: '::',
      bindAttempts: ['::', '0.0.0.0'],
      ipv6Uncovered: false,
      warning: DUAL_STACK_WARNING,
      rebindWarning: undefined,
    }
  }
  if (requested === 'dual-stack-auto') {
    if (hasGlobalIpv6(interfaces)) {
      return {
        policy: 'ipv4-only',
        bindHost: '0.0.0.0',
        bindAttempts: ['0.0.0.0'],
        ipv6Uncovered: true,
        warning: IPV4_ONLY_WARNING,
        rebindWarning: AUTO_REBIND_WARNING,
      }
    }
    return {
      policy: 'dual-stack',
      bindHost: '::',
      bindAttempts: ['::', '0.0.0.0'],
      ipv6Uncovered: false,
      warning: DUAL_STACK_WARNING,
      rebindWarning: undefined,
    }
  }
  return {
    policy: 'ipv4-only',
    bindHost: '0.0.0.0',
    bindAttempts: ['0.0.0.0'],
    ipv6Uncovered: true,
    warning: IPV4_ONLY_WARNING,
    rebindWarning: undefined,
  }
}

export async function buildPlan(input: PlanInput): Promise<TailscalePlan> {
  try {
    return await buildPlanInner(input)
  } catch {
    return emergencyPlan(input)
  }
}

function emergencyPlan(input: PlanInput): TailscalePlan {
  const cfg = input.cfg ?? { tailscale: false, tailscaleHost: '', host: 'auto' }
  let discovered: DiscoveredInterface[] = []
  try {
    discovered = discoverNetworkInterfaces(input.interfaces)
  } catch {
    discovered = []
  }
  const tailscale = cfg.tailscale === true
  let fields: LegacyFields
  try {
    fields = legacyFields(tailscale ? '0.0.0.0' : cfg.host, discovered)
  } catch {
    const bindHost = tailscale ? '0.0.0.0' : '127.0.0.1'
    fields = {
      legacy: { bindHost, advertisedHost: '127.0.0.1', candidateHosts: ['127.0.0.1'] },
      bindAttempts: [bindHost],
      advertisedHost: '127.0.0.1',
      advertisedKind: 'loopback',
      lanPrimary: '127.0.0.1',
      candidateHosts: ['127.0.0.1'],
    }
  }
  return {
    kind: tailscale ? 'lan-fallback' : 'legacy',
    bindPolicy: undefined,
    bindAttempts: fields.bindAttempts,
    advertisedHost: fields.advertisedHost,
    advertisedKind: fields.advertisedKind,
    tailscaleName: undefined,
    nameSource: undefined,
    nameAddresses: undefined,
    manualHostState: 'unset',
    manualHostIssue: undefined,
    lanPrimary: fields.lanPrimary,
    candidateHosts: fields.candidateHosts,
    ipv6Uncovered: false,
    warning: tailscale ? withTlsWarning(fields.legacy.warning, cfg.tlsMode) : fields.legacy.warning,
    stale: false,
    fallbackReason: tailscale ? 'cli-unsupported' : undefined,
    fallbackDetail: tailscale ? 'unexpected planning error' : undefined,
    facts: undefined,
  }
}

async function buildPlanInner(input: PlanInput): Promise<TailscalePlan> {
  const nowFn = input.now ?? Date.now
  const cfg = input.cfg
  const discovered = discoverNetworkInterfaces(input.interfaces)

  if (!cfg.tailscale) {
    return buildLegacyPlan(cfg.host, discovered)
  }

  const t0 = nowFn()
  const deadline = t0 + STARTUP_PLAN_BUDGET_MS

  const policy = resolvePolicy(input.policy ?? TS_BIND_POLICY, input.interfaces)
  const warnings: string[] = [policy.warning]
  if (policy.rebindWarning !== undefined) warnings.push(policy.rebindWarning)

  const localAddresses = listLocalAddresses(input.interfaces)

  let view: TailscaleView
  if (input.forceProbe !== true && input.cachedView !== undefined && isViewFresh(input.cachedView, t0)) {
    view = input.cachedView
  } else {
    const remaining = deadline - nowFn()
    if (input.probe !== undefined && remaining > 0) {
      try {
        view = await input.probe(Math.min(STARTUP_PLAN_BUDGET_MS, remaining))
      } catch {
        view = unavailableView('timeout', 'probe failed', nowFn())
      }
    } else if (input.probe === undefined) {
      view = unavailableView('cli-not-found', 'probe not available', nowFn())
    } else {
      view = unavailableView('timeout', 'startup plan budget exhausted', nowFn())
    }
  }

  let manualHostState: ManualHostState
  let manualHostIssue: string | undefined
  let manualName: string | undefined
  const rawManual = typeof cfg.tailscaleHost === 'string' ? cfg.tailscaleHost.trim() : ''
  if (rawManual === '') {
    manualHostState = 'unset'
  } else {
    const check = normalizeHostname(rawManual)
    if (check.ok) {
      manualHostState = 'unverified'
      manualName = check.name
    } else {
      manualHostState = 'invalid'
      manualHostIssue = check.error
    }
  }

  let facts: TailscaleFacts | undefined
  let stale = false
  if (view.kind === 'ok') {
    facts = view.facts
  } else if (
    input.lastGood !== undefined
    && input.lastGood.ipv4 !== undefined
    && localAddresses.includes(input.lastGood.ipv4)
    && isCoveredByBind(policy.bindHost, input.lastGood.ipv4)
  ) {
    facts = input.lastGood
    stale = true
    warnings.push(STALE_WARNING)
  }

  const buildTailscalePlan = (
    name: string,
    nameSource: NameSource,
    nameAddresses: readonly string[],
    usedFacts: TailscaleFacts | undefined,
  ): TailscalePlan => {
    const lanPrimary = resolveBindTarget('auto', discovered).advertisedHost
    const legacyCandidates = resolveBindTarget('0.0.0.0', discovered).candidateHosts
    const candidateHosts = dedupe([
      name,
      ...(usedFacts?.ipv4 !== undefined ? [usedFacts.ipv4] : []),
      ...legacyCandidates,
    ])
    return {
      kind: 'tailscale',
      bindPolicy: policy.policy,
      bindAttempts: policy.bindAttempts,
      advertisedHost: name,
      advertisedKind: 'magic-dns',
      tailscaleName: name,
      nameSource,
      nameAddresses,
      manualHostState,
      manualHostIssue,
      lanPrimary,
      candidateHosts,
      ipv6Uncovered: policy.ipv6Uncovered,
      warning: withTlsWarning(joinWarnings(warnings), cfg.tlsMode),
      stale,
      fallbackReason: undefined,
      fallbackDetail: undefined,
      facts: usedFacts,
    }
  }

  const buildFallbackPlan = (
    reason: FallbackReason,
    detail: string,
    usedFacts: TailscaleFacts | undefined,
  ): TailscalePlan => {
    const fields = legacyFields('0.0.0.0', discovered)
    const fallbackSentence = `Tailscale address unavailable (${reason}): ${detail}; falling back to LAN address.`
    return {
      kind: 'lan-fallback',
      bindPolicy: policy.policy,
      bindAttempts: fields.bindAttempts,
      advertisedHost: fields.advertisedHost,
      advertisedKind: fields.advertisedKind,
      tailscaleName: undefined,
      nameSource: undefined,
      nameAddresses: undefined,
      manualHostState,
      manualHostIssue,
      lanPrimary: fields.lanPrimary,
      candidateHosts: fields.candidateHosts,
      ipv6Uncovered: policy.ipv6Uncovered,
      warning: withTlsWarning(joinWarnings([...warnings, fields.legacy.warning, fallbackSentence]), cfg.tlsMode),
      stale,
      fallbackReason: reason,
      fallbackDetail: detail,
      facts: usedFacts,
    }
  }

  const resolveManual = async (name: string): Promise<readonly string[] | undefined> => {
    const remaining = deadline - nowFn()
    if (remaining < MIN_MANUAL_RESOLVE_MS || input.resolveName === undefined) return undefined
    try {
      return await input.resolveName(name, remaining)
    } catch {
      return undefined
    }
  }

  if (facts !== undefined && facts.selfDnsName !== undefined && facts.selfDnsName !== '') {
    const detectedName = facts.selfDnsName
    const factsIpv4 = facts.ipv4
    if (factsIpv4 === undefined || !localAddresses.includes(factsIpv4)) {
      const detail = factsIpv4 === undefined
        ? 'Tailscale IPv4 address is missing'
        : `Tailscale IPv4 address ${factsIpv4} is no longer present on this machine`
      return buildFallbackPlan('address-gone', detail, facts)
    }
    if (!isCoveredByBind(policy.bindHost, factsIpv4)) {
      const detail = `Tailscale IPv4 address ${factsIpv4} is not covered by bind address ${policy.bindHost}`
      return buildFallbackPlan('bind-mismatch', detail, facts)
    }
    const baseAddresses = dedupe([
      factsIpv4,
      ...(facts.ipv6 !== undefined ? [facts.ipv6] : []),
    ])

    if (manualHostState === 'unset') {
      return buildTailscalePlan(detectedName, 'detected', baseAddresses, facts)
    }
    if (manualHostState === 'invalid') {
      warnings.push(`Ignoring invalid tailscaleHost: ${manualHostIssue}`)
      return buildTailscalePlan(detectedName, 'detected', baseAddresses, facts)
    }

    const manual = manualName!
    if (manual === detectedName) {
      manualHostState = 'equals-detected'
      return buildTailscalePlan(manual, 'manual', baseAddresses, facts)
    }

    const resolved = await resolveManual(manual)
    if (resolved === undefined) {
      manualHostState = 'unverified'
      warnings.push(`tailscaleHost ${manual} could not be verified; using detected name instead.`)
      return buildTailscalePlan(detectedName, 'detected', baseAddresses, facts)
    }

    const matchesTailscale = resolved.some(address => (
      address === factsIpv4 || (facts.ipv6 !== undefined && address === facts.ipv6)
    ))
    if (matchesTailscale) {
      manualHostState = 'verified-tailscale'
      return buildTailscalePlan(manual, 'manual', dedupe([...baseAddresses, ...resolved]), facts)
    }

    const matchesLan = resolved.some(address => localAddresses.includes(address))
    if (matchesLan) {
      manualHostState = 'verified-lan'
      return buildTailscalePlan(manual, 'manual', dedupe([...baseAddresses, ...resolved]), facts)
    }

    manualHostState = 'unverified'
    warnings.push(`tailscaleHost ${manual} could not be verified; using detected name instead.`)
    return buildTailscalePlan(detectedName, 'detected', baseAddresses, facts)
  }

  if (manualHostState === 'unverified' && manualName !== undefined) {
    const resolved = await resolveManual(manualName)
    if (resolved !== undefined && resolved.some(address => localAddresses.includes(address))) {
      manualHostState = 'verified-lan'
      return buildTailscalePlan(manualName, 'manual', [...resolved], undefined)
    }
  }

  if (view.kind === 'unavailable') {
    return buildFallbackPlan(view.reason, view.detail, undefined)
  }
  return buildFallbackPlan('dnsname-missing', 'Tailscale MagicDNS name is unavailable', undefined)
}

export type UnreachableReason = 'not-running' | 'ipv6-uncovered' | 'address-gone' | 'bind-mismatch'
export type ReachabilityCheck =
  | { readonly ok: true; readonly ipv6Uncovered: boolean }
  | { readonly ok: false; readonly reason: UnreachableReason }

function normalizeIpLiteral(value: string): string {
  let normalized = value.trim()
  if (normalized.startsWith('[') && normalized.endsWith(']')) {
    normalized = normalized.slice(1, -1)
  }
  const zoneAt = normalized.indexOf('%')
  if (zoneAt !== -1) normalized = normalized.slice(0, zoneAt)
  return normalized.toLowerCase()
}

function firstIpv6Hextet(address: string): number | undefined {
  const head = address.split(':')[0] ?? ''
  if (!/^[0-9a-f]{1,4}$/.test(head)) return undefined
  return Number.parseInt(head, 16)
}

function isLoopbackAddress(address: string): boolean {
  const normalized = normalizeIpLiteral(address)
  const family = isIP(normalized)
  if (family === 4) return normalized.startsWith('127.')
  if (family === 6) return normalized === '::1'
  return false
}

function isLinkLocalAddress(address: string): boolean {
  const normalized = normalizeIpLiteral(address)
  const family = isIP(normalized)
  if (family === 4) return normalized.startsWith('169.254.')
  if (family === 6) {
    const hextet = firstIpv6Hextet(normalized)
    return hextet !== undefined && (hextet & 0xffc0) === 0xfe80
  }
  return false
}

function isPublicIpv6(address: string): boolean {
  const normalized = normalizeIpLiteral(address)
  if (isIP(normalized) !== 6) return false
  const hextet = firstIpv6Hextet(normalized)
  return hextet !== undefined && hextet >= 0x2000 && hextet <= 0x3fff
}

function localAddressSet(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> | undefined): Set<string> {
  const set = new Set<string>(['127.0.0.1', '::1'])
  for (const address of listLocalAddresses(interfaces)) {
    set.add(normalizeIpLiteral(address))
  }
  return set
}

function normalizeHostValue(value: string): string {
  let host = value.trim().toLowerCase()
  if (host.endsWith('.')) host = host.slice(0, -1)
  return host
}

/** 对外地址是否可达：在本机网卡上，且被实际监听地址覆盖。同步，不抛错，不起子进程。 */
export function checkAdvertisedReachability(input: {
  readonly plan: TailscalePlan
  readonly boundHost: string | undefined
  readonly interfaces?: NodeJS.Dict<NetworkInterfaceInfo[]> | undefined
}): ReachabilityCheck {
  try {
    const { plan, boundHost, interfaces } = input
    if (plan.kind === 'legacy') return { ok: true, ipv6Uncovered: false }
    if (boundHost === undefined) return { ok: false, reason: 'not-running' }
    const local = localAddressSet(interfaces)
    if (plan.advertisedKind === 'magic-dns') {
      const addresses = (plan.nameAddresses ?? []).map(normalizeIpLiteral)
      if (addresses.length === 0) return { ok: false, reason: 'address-gone' }
      const present = addresses.filter(address => local.has(address))
      if (present.length === 0) return { ok: false, reason: 'address-gone' }
      if (present.some(address => isCoveredByBind(boundHost, address))) {
        return { ok: true, ipv6Uncovered: plan.ipv6Uncovered }
      }
      const bound = normalizeIpLiteral(boundHost)
      const boundIsIpv4 = bound === '0.0.0.0' || isIP(bound) === 4
      const allIpv6 = present.every(address => isIP(address) === 6)
      if (allIpv6 && boundIsIpv4) return { ok: false, reason: 'ipv6-uncovered' }
      return { ok: false, reason: 'bind-mismatch' }
    }
    if (plan.advertisedHost === undefined) return { ok: false, reason: 'address-gone' }
    const advertised = normalizeIpLiteral(plan.advertisedHost)
    if (!local.has(advertised)) return { ok: false, reason: 'address-gone' }
    if (!isCoveredByBind(boundHost, advertised)) return { ok: false, reason: 'bind-mismatch' }
    return { ok: true, ipv6Uncovered: plan.ipv6Uncovered }
  } catch {
    return { ok: false, reason: 'address-gone' }
  }
}

/** 证书 SAN 列表：只含被实际监听覆盖的地址。永不含通配地址、回环、链路本地、公网 IPv6。 */
export function deriveSans(plan: TailscalePlan, actualBindHost: string): string[] {
  if (plan.kind !== 'tailscale') return []
  const result: string[] = []
  const seen = new Set<string>()
  const add = (value: string): void => {
    if (seen.has(value)) return
    seen.add(value)
    result.push(value)
  }
  if (plan.tailscaleName !== undefined && plan.tailscaleName !== '') {
    add(plan.tailscaleName)
  }
  const candidates = [...(plan.nameAddresses ?? []), ...plan.candidateHosts]
  for (const candidate of candidates) {
    const address = normalizeIpLiteral(candidate)
    if (isIP(address) === 0) continue
    if (address === '0.0.0.0' || address === '::') continue
    if (isLoopbackAddress(address)) continue
    if (isLinkLocalAddress(address)) continue
    if (isPublicIpv6(address)) continue
    if (!isCoveredByBind(actualBindHost, address)) continue
    add(address)
  }
  return result
}

/** 候选地址过滤。legacy 模式原样返回；Tailscale 模式只留仍在网卡上且被监听覆盖的地址。 */
export function filterCandidateHosts(input: {
  readonly plan: TailscalePlan
  readonly boundHost: string | undefined
  readonly hosts: readonly string[]
  readonly interfaces?: NodeJS.Dict<NetworkInterfaceInfo[]> | undefined
}): string[] {
  const { plan, boundHost, hosts, interfaces } = input
  if (plan.kind === 'legacy') return [...hosts]
  if (boundHost === undefined) return []
  const local = localAddressSet(interfaces)
  const tailscaleName = plan.tailscaleName === undefined ? undefined : normalizeHostValue(plan.tailscaleName)
  let magicDnsReachable: boolean | undefined
  const result: string[] = []
  const seen = new Set<string>()
  for (const host of hosts) {
    let keep = false
    if (tailscaleName !== undefined && normalizeHostValue(host) === tailscaleName) {
      if (magicDnsReachable === undefined) {
        magicDnsReachable = checkAdvertisedReachability({ plan, boundHost, interfaces }).ok
      }
      keep = magicDnsReachable
    } else {
      const address = normalizeIpLiteral(host)
      keep = isIP(address) !== 0 && local.has(address) && isCoveredByBind(boundHost, address)
    }
    if (!keep) continue
    const key = normalizeHostValue(host)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(host)
  }
  return result
}

/** 管理器与命令层之间的运行时注入。cache 可变，管理器每次探测后写入。 */
export interface TailscaleRuntime {
  readonly probe: (timeoutMs: number) => Promise<TailscaleView>
  readonly resolveName: (name: string, timeoutMs: number) => Promise<readonly string[] | undefined>
  readonly cache: { view: TailscaleView | undefined; facts: TailscaleFacts | undefined }
}

/** 管理器状态对象在 Tailscale 需求下新增的字段。管理器会让 RemoteStatus 继承它。 */
export interface TailscaleStatusFields {
  readonly tailscale: TailscaleView | undefined
  readonly tailscalePlan: TailscalePlan | undefined
  readonly advertisedReachable: boolean
  readonly unreachableReason: UnreachableReason | undefined
  readonly ipv6Uncovered: boolean
  readonly tailscaleHost: string
  readonly lanOrigin: string | undefined
}
