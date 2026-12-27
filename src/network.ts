/**
 * Local network interface discovery, bind target resolution, and URL formatting.
 */

import { isIP } from 'node:net'
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'

export type InterfaceKind = 'lan' | 'tailscale' | 'other' | 'virtual'

export interface DiscoveredInterface {
  readonly name: string
  readonly address: string
  readonly family: 'IPv4'
  readonly kind: InterfaceKind
  readonly priority: number
}

export interface ResolvedBindTarget {
  readonly bindHost: string
  readonly advertisedHost: string
  readonly candidateHosts: readonly string[]
  readonly warning?: string
}

const VIRTUAL_IFACE_PATTERN = /^(?:docker\d*|veth[0-9a-zA-Z]*|br-[0-9a-f]+|bridge\d*|vmnet\d*|vboxnet\d*|virbr\d*|lo\d*|awdl\d*|llw\d*|anpi\d*|gif\d*|stf\d*)$/i

function parseIpv4Octets(address: string): [number, number, number, number] | undefined {
  const parts = address.split('.')
  if (parts.length !== 4) return undefined
  const nums: number[] = []
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return undefined
    const n = Number(part)
    if (n < 0 || n > 255) return undefined
    nums.push(n)
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!]
}

function isLoopbackIpv4(octets: [number, number, number, number]): boolean {
  return octets[0] === 127
}

function isLinkLocalIpv4(octets: [number, number, number, number]): boolean {
  return octets[0] === 169 && octets[1] === 254
}

function isRfc1918(octets: [number, number, number, number]): boolean {
  return octets[0] === 10
    || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
    || (octets[0] === 192 && octets[1] === 168)
}

/** CGNAT 100.64.0.0/10 — commonly Tailscale / WireGuard / overlay VPN. */
function isOverlayIpv4(octets: [number, number, number, number]): boolean {
  return octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127
}

function isPreferredLanName(name: string): boolean {
  return /^(?:en\d+|eth\d+|wlan\d+|wlp\S+|enp\S+|ens\S+)$/i.test(name)
}

function isIpv4Family(family: string | number): boolean {
  return family === 'IPv4' || family === 4
}

function classifyInterface(name: string, address: string, octets: [number, number, number, number]): { kind: InterfaceKind; priority: number } {
  if (VIRTUAL_IFACE_PATTERN.test(name)) {
    return { kind: 'virtual', priority: 90 }
  }
  if (isOverlayIpv4(octets) || /^(?:utun|tailscale|wg)/i.test(name)) {
    if (isOverlayIpv4(octets)) return { kind: 'tailscale', priority: 20 }
  }
  if (isRfc1918(octets)) {
    return { kind: 'lan', priority: isPreferredLanName(name) ? 0 : 10 }
  }
  if (isOverlayIpv4(octets)) {
    return { kind: 'tailscale', priority: 20 }
  }
  return { kind: 'other', priority: isPreferredLanName(name) ? 30 : 40 }
}

/**
 * Enumerate non-internal, non-link-local IPv4 addresses sorted by LAN preference:
 * physical RFC1918 LAN -> Tailscale/CGNAT overlay -> other IPv4 -> virtual bridges.
 */
export function discoverNetworkInterfaces(
  raw: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): DiscoveredInterface[] {
  const results: DiscoveredInterface[] = []
  const seen = new Set<string>()
  for (const [name, entries] of Object.entries(raw)) {
    if (entries === undefined) continue
    for (const info of entries) {
      if (info.internal || !isIpv4Family(info.family)) continue
      const octets = parseIpv4Octets(info.address)
      if (octets === undefined || isLoopbackIpv4(octets) || isLinkLocalIpv4(octets)) continue
      const key = `${name}:${info.address}`
      if (seen.has(key)) continue
      seen.add(key)
      const { kind, priority } = classifyInterface(name, info.address, octets)
      results.push({ name, address: info.address, family: 'IPv4', kind, priority })
    }
  }
  results.sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name) || a.address.localeCompare(b.address))
  return results
}

/** Format an HTTP(S) origin from host and port, bracketing IPv6 literals and omitting default ports. */
export function formatOrigin(host: string, port: number, protocol: 'http:' | 'https:' = 'http:'): string {
  const trimmed = host.trim()
  const bracketed = trimmed.includes(':') && !trimmed.startsWith('[') ? `[${trimmed}]` : trimmed
  const isDefaultPort = (protocol === 'http:' && port === 80) || (protocol === 'https:' && port === 443)
  return isDefaultPort ? `${protocol}//${bracketed}` : `${protocol}//${bracketed}:${String(port)}`
}

/**
 * Resolve a configured `host` string (`auto`, `0.0.0.0`, interface name, or IP literal)
 * into the socket bind address plus advertised browser URLs.
 */
export function resolveBindTarget(
  hostSetting: string,
  discovered: readonly DiscoveredInterface[] = discoverNetworkInterfaces(),
): ResolvedBindTarget {
  const setting = hostSetting.trim()
  const usable = discovered.filter(item => item.kind !== 'virtual')
  const candidateHosts = Array.from(new Set(usable.map(item => item.address)))

  if (setting === '' || setting.toLowerCase() === 'auto') {
    const primary = usable[0]
    if (primary === undefined) {
      return {
        bindHost: '127.0.0.1',
        advertisedHost: '127.0.0.1',
        candidateHosts: ['127.0.0.1'],
        warning: 'No reachable LAN IPv4 interface found; falling back to 127.0.0.1',
      }
    }
    return {
      bindHost: primary.address,
      advertisedHost: primary.address,
      candidateHosts,
    }
  }

  if (setting === '0.0.0.0' || setting === '::') {
    const primary = usable[0]
    return {
      bindHost: setting,
      advertisedHost: primary?.address ?? '127.0.0.1',
      candidateHosts: candidateHosts.length > 0 ? candidateHosts : ['127.0.0.1'],
      warning: primary === undefined
        ? `Bound to ${setting}, but no LAN IPv4 interface was detected`
        : `Bound to wildcard address ${setting}; reachable on all local interfaces`,
    }
  }

  // Interface name match (e.g. "en0", "eth0").
  const byName = discovered.find(item => item.name === setting)
  if (byName !== undefined) {
    return {
      bindHost: byName.address,
      advertisedHost: byName.address,
      candidateHosts: Array.from(new Set([byName.address, ...candidateHosts])),
    }
  }

  // Explicit IPv4 / IPv6 literal.
  const stripped = setting.startsWith('[') && setting.endsWith(']') ? setting.slice(1, -1) : setting
  const zoneAt = stripped.indexOf('%')
  const bareIp = zoneAt === -1 ? stripped : stripped.slice(0, zoneAt)
  if (isIP(bareIp) !== 0) {
    return {
      bindHost: stripped,
      advertisedHost: bareIp,
      candidateHosts: Array.from(new Set([bareIp, ...candidateHosts])),
    }
  }

  // Unknown interface name or invalid host — fall back to auto with a clear warning.
  const fallback = usable[0]
  return {
    bindHost: fallback?.address ?? '127.0.0.1',
    advertisedHost: fallback?.address ?? '127.0.0.1',
    candidateHosts: candidateHosts.length > 0 ? candidateHosts : ['127.0.0.1'],
    warning: `Host "${setting}" did not match an IP literal or active interface; using ${fallback?.address ?? '127.0.0.1'}`,
  }
}

function isIpv6Family(family: string | number): boolean {
  return family === 'IPv6' || family === 6
}

function stripIpv6Zone(address: string): string {
  const zoneAt = address.indexOf('%')
  return zoneAt === -1 ? address : address.slice(0, zoneAt)
}

function normalizeIpLiteral(value: string): string {
  let normalized = value.trim()
  if (normalized.startsWith('[') && normalized.endsWith(']')) {
    normalized = normalized.slice(1, -1)
  }
  normalized = stripIpv6Zone(normalized)
  return normalized.toLowerCase()
}

/** 列出本机所有非 internal 网卡的 IPv4 和 IPv6 地址，IPv6 去掉 %zone，按出现顺序去重 */
export function listLocalAddresses(raw: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): string[] {
  const results: string[] = []
  const seen = new Set<string>()
  for (const entries of Object.values(raw)) {
    if (entries === undefined) continue
    for (const info of entries) {
      if (info.internal) continue
      const address = isIpv6Family(info.family) ? stripIpv6Zone(info.address) : info.address
      if (seen.has(address)) continue
      seen.add(address)
      results.push(address)
    }
  }
  return results
}

/** boundHost 是实际监听地址：'::'、'0.0.0.0' 或具体 IP；address 是 IPv4 或 IPv6 字面量，可带方括号和 %zone */
export function isCoveredByBind(boundHost: string, address: string): boolean {
  try {
    const host = normalizeIpLiteral(boundHost)
    const addr = normalizeIpLiteral(address)
    const addrFamily = isIP(addr)
    if (addrFamily === 0) return false
    if (host === '::') return true
    if (host === '0.0.0.0') return addrFamily === 4
    if (isIP(host) === 0) return false
    return host === addr
  } catch {
    return false
  }
}

/** 本机任一非 internal 网卡上有 2000::/3 的 IPv6 地址时为 true */
export function hasGlobalIpv6(raw: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): boolean {
  try {
    for (const entries of Object.values(raw)) {
      if (entries === undefined) continue
      for (const info of entries) {
        if (info.internal || !isIpv6Family(info.family)) continue
        const address = stripIpv6Zone(info.address)
        const firstHextet = address.split(':')[0] ?? ''
        if (!/^[0-9a-fA-F]{1,4}$/.test(firstHextet)) continue
        const value = Number.parseInt(firstHextet, 16)
        if (value >= 0x2000 && value <= 0x3fff) return true
      }
    }
    return false
  } catch {
    return false
  }
}
