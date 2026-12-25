/**
 * Outer LAN authentication, single-use QR tickets, signed session cookies,
 * per-device session tracking, CSRF/Origin fence, and login/redeem HTML pages.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingHttpHeaders } from 'node:http'
import type { Duplex } from 'node:stream'
import { StateStore, generateSecretToken } from './state-store.ts'

export const SESSION_COOKIE_NAME = 'dsh_remote_session'
export const TOKEN_QUERY_PARAM = 'remote_token'
const COOKIE_VERSION = 'v1'

export type AuthMethod = 'token' | 'qr'

export interface RemoteDeviceSession {
  readonly id: string
  readonly ip: string
  readonly userAgent: string
  readonly deviceLabel: string
  readonly authMethod: AuthMethod
  readonly createdAt: number
  lastSeenAt: number
  readonly expiresAt: number
  readonly activeSockets: Set<Duplex>
}

export interface RemoteDeviceSummary {
  readonly id: string
  readonly ip: string
  readonly deviceLabel: string
  readonly authMethod: AuthMethod
  readonly createdAt: number
  readonly lastSeenAt: number
  readonly expiresAt: number
  readonly activeConnections: number
}

export interface QrTicketPublic {
  readonly id: string
  readonly createdAt: number
  readonly expiresAt: number
  readonly url: string
}

interface StoredQrTicket {
  readonly id: string
  readonly tokenHash: Buffer
  readonly createdAt: number
  readonly expiresAt: number
  readonly rawToken: string
}

interface CookiePayload {
  readonly v: 1
  readonly id: string
  readonly iat: number
  readonly exp: number
}

export interface RemoteAuthManagerOptions {
  readonly store: StateStore
  readonly cookieMaxAgeDays?: number
  readonly onDeviceRevoked?: (deviceId: string) => void
  readonly now?: () => number
}

function headerString(headers: IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name.toLowerCase()]
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value[0]
  return undefined
}

function constantTimeEqualString(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8')
  const b = Buffer.from(right, 'utf8')
  if (a.byteLength !== b.byteLength) return false
  return timingSafeEqual(a, b)
}

function hashToken(raw: string): Buffer {
  return createHash('sha256').update('dsh-remote:qr\0').update(raw).digest()
}

/** Extract a raw access token or the `?remote_token=` query param from a pasted URL. */
export function extractTokenInput(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  if (/^https?:\/\//i.test(trimmed) || trimmed.includes('?')) {
    try {
      const url = new URL(trimmed, 'http://placeholder.invalid')
      const tokens = url.searchParams.getAll(TOKEN_QUERY_PARAM)
      if (tokens.length === 1 && tokens[0] !== undefined && tokens[0].trim() !== '') {
        return tokens[0].trim()
      }
      return undefined
    } catch {
      return undefined
    }
  }
  return trimmed
}

/** Produce a concise human-readable device label from User-Agent. */
export function parseDeviceLabel(userAgent: string): string {
  const ua = userAgent || ''
  let browser = 'Browser'
  if (/EdgA?|EdgiOS/i.test(ua)) browser = 'Edge'
  else if (/CriOS|Chrome/i.test(ua) && !/OPR|SamsungBrowser/i.test(ua)) browser = 'Chrome'
  else if (/Firefox|FxiOS/i.test(ua)) browser = 'Firefox'
  else if (/Safari/i.test(ua) && !/Chrome|CriOS/i.test(ua)) browser = 'Safari'
  else if (/curl/i.test(ua)) browser = 'curl'

  let os = ''
  if (/iPhone/i.test(ua)) os = 'iPhone'
  else if (/iPad/i.test(ua)) os = 'iPad'
  else if (/Android/i.test(ua)) os = 'Android'
  else if (/Macintosh|Mac OS X/i.test(ua)) os = 'macOS'
  else if (/Windows/i.test(ua)) os = 'Windows'
  else if (/Linux/i.test(ua)) os = 'Linux'

  return os === '' ? browser : `${browser} · ${os}`
}

/** Parse one cookie value from a raw `Cookie` request header. */
export function readCookieValue(cookieHeader: string | undefined, name: string): string | undefined {
  if (cookieHeader === undefined || cookieHeader === '') return undefined
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    const key = part.slice(0, eq).trim()
    if (key === name) return part.slice(eq + 1).trim()
  }
  return undefined
}

/** Remove a specific cookie from a `Cookie` header (never used to pass cookies upstream — we strip all). */
export function normalizeIp(ip: string | undefined): string {
  if (ip === undefined || ip === '') return 'unknown'
  return ip.startsWith('::ffff:') ? ip.slice('::ffff:'.length) : ip
}

/**
 * Outer CSRF and Origin check for LAN requests.
 * Rejects cross-site requests and Origin/Host mismatches on mutating requests and WS upgrades.
 */
export function isAllowedRemoteRequest(
  headers: IncomingHttpHeaders,
  options: { readonly method: string; readonly allowCrossSiteNavigation?: boolean },
): boolean {
  const host = headerString(headers, 'host')
  if (host === undefined || host.trim() === '') return false

  const fetchSite = headerString(headers, 'sec-fetch-site')?.toLowerCase()
  const fetchMode = headerString(headers, 'sec-fetch-mode')?.toLowerCase()
  const isSafeMethod = options.method === 'GET' || options.method === 'HEAD'
  if (fetchSite === 'cross-site') {
    if (!(options.allowCrossSiteNavigation === true && isSafeMethod && fetchMode === 'navigate')) {
      return false
    }
  }

  const origin = headerString(headers, 'origin')
  if (origin !== undefined) {
    let originUrl: URL
    let hostUrl: URL
    try {
      originUrl = new URL(origin)
      if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') return false
      hostUrl = new URL(`${originUrl.protocol}//${host}`)
    } catch {
      return false
    }
    if (originUrl.host !== hostUrl.host) return false
  }
  return true
}

export class RemoteAuthManager {
  private readonly store: StateStore
  private cookieMaxAgeDays: number
  private readonly onDeviceRevoked: ((deviceId: string) => void) | undefined
  private readonly now: () => number

  private cookieSecret = ''
  private accessToken = ''
  private initialized = false
  private readonly sessions = new Map<string, RemoteDeviceSession>()
  private activeTicket: StoredQrTicket | undefined

  constructor(options: RemoteAuthManagerOptions) {
    this.store = options.store
    this.cookieMaxAgeDays = options.cookieMaxAgeDays ?? 30
    this.onDeviceRevoked = options.onDeviceRevoked
    this.now = options.now ?? (() => Date.now())
  }

  async init(): Promise<void> {
    if (this.initialized) return
    const state = await this.store.load()
    this.cookieSecret = state.cookieSecret
    this.accessToken = state.accessToken
    this.initialized = true
  }

  setCookieMaxAgeDays(days: number): void {
    this.cookieMaxAgeDays = days
  }

  getCookieMaxAgeDays(): number {
    return this.cookieMaxAgeDays
  }

  getAccessToken(): string {
    return this.accessToken
  }

  getTokenLoginUrl(origin: string): string {
    const url = new URL('/', origin)
    url.searchParams.set(TOKEN_QUERY_PARAM, this.accessToken)
    return url.href
  }

  /** Constant-time verification of a raw token or pasted login URL. */
  verifyAccessToken(rawInput: string): boolean {
    if (!this.initialized || this.accessToken === '') return false
    const candidate = extractTokenInput(rawInput)
    if (candidate === undefined) return false
    return constantTimeEqualString(candidate, this.accessToken)
  }

  /** Rotate the reusable access token; optionally revoke all existing sessions and rotate cookieSecret. */
  async rotateAccessToken(revokeSessions = true): Promise<string> {
    const next = await this.store.rotateAccessToken(revokeSessions)
    this.cookieSecret = next.cookieSecret
    this.accessToken = next.accessToken
    this.activeTicket = undefined
    if (revokeSessions) this.kickAllDevices()
    return this.accessToken
  }

  /** Mint a single-use QR ticket, replacing any previous ticket. */
  createQrTicket(origin: string, ttlMs: number): QrTicketPublic {
    const now = this.now()
    const rawToken = generateSecretToken(32)
    const id = generateSecretToken(12)
    const expiresAt = now + ttlMs
    this.activeTicket = {
      id,
      tokenHash: hashToken(rawToken),
      createdAt: now,
      expiresAt,
      rawToken,
    }
    const url = new URL('/_remote_auth/qr', origin)
    url.hash = rawToken
    return { id, createdAt: now, expiresAt, url: url.href }
  }

  getActiveQrTicket(origin: string): QrTicketPublic | undefined {
    const ticket = this.activeTicket
    if (ticket === undefined) return undefined
    if (ticket.expiresAt <= this.now()) {
      this.activeTicket = undefined
      return undefined
    }
    const url = new URL('/_remote_auth/qr', origin)
    url.hash = ticket.rawToken
    return { id: ticket.id, createdAt: ticket.createdAt, expiresAt: ticket.expiresAt, url: url.href }
  }

  cancelQrTicket(): void {
    this.activeTicket = undefined
  }

  /** Consume the single-use QR ticket in constant time. Returns true only once while valid. */
  redeemQrTicket(rawToken: string): boolean {
    const ticket = this.activeTicket
    if (ticket === undefined) return false
    if (ticket.expiresAt <= this.now()) {
      this.activeTicket = undefined
      return false
    }
    const candidate = rawToken.trim()
    if (candidate === '') return false
    const match = timingSafeEqual(hashToken(candidate), ticket.tokenHash)
    if (!match) return false
    this.activeTicket = undefined
    return true
  }

  /** Create a tracked LAN device session and its signed `Set-Cookie` header value. */
  issueSession(meta: {
    readonly ip: string | undefined
    readonly userAgent: string | undefined
    readonly authMethod: AuthMethod
    readonly secure?: boolean
  }): { session: RemoteDeviceSession; setCookie: string } {
    const now = this.now()
    const maxAgeSeconds = Math.max(60, Math.floor(this.cookieMaxAgeDays * 86400))
    const expiresAt = now + maxAgeSeconds * 1000
    const id = generateSecretToken(16)
    const userAgent = meta.userAgent ?? ''
    const session: RemoteDeviceSession = {
      id,
      ip: normalizeIp(meta.ip),
      userAgent,
      deviceLabel: parseDeviceLabel(userAgent),
      authMethod: meta.authMethod,
      createdAt: now,
      lastSeenAt: now,
      expiresAt,
      activeSockets: new Set(),
    }
    this.sessions.set(id, session)
    const setCookie = this.formatSetCookie(id, now, expiresAt, maxAgeSeconds, meta.secure === true)
    return { session, setCookie }
  }

  /** Verify the signed session cookie against both HMAC and active (non-kicked) session table. */
  authenticateHeaders(headers: IncomingHttpHeaders): RemoteDeviceSession | undefined {
    const rawCookie = readCookieValue(headerString(headers, 'cookie'), SESSION_COOKIE_NAME)
    if (rawCookie === undefined) return undefined
    const parts = rawCookie.split('.')
    if (parts.length !== 3 || parts[0] !== COOKIE_VERSION) return undefined
    const body = parts[1] ?? ''
    const sig = parts[2] ?? ''
    if (body === '' || sig === '') return undefined
    const expected = this.sign(`${COOKIE_VERSION}.${body}`)
    if (!constantTimeEqualString(sig, expected)) return undefined

    let payload: unknown
    try {
      payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    } catch {
      return undefined
    }
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return undefined
    const rec = payload as Partial<CookiePayload>
    if (rec.v !== 1 || typeof rec.id !== 'string' || typeof rec.exp !== 'number') return undefined
    const now = this.now()
    if (rec.exp <= now) {
      this.sessions.delete(rec.id)
      return undefined
    }
    const session = this.sessions.get(rec.id)
    if (session === undefined || session.expiresAt <= now) {
      if (session !== undefined) this.sessions.delete(rec.id)
      return undefined
    }
    session.lastSeenAt = now
    return session
  }

  /** Track a live TCP/HTTP/WS socket so kicking the device drops it immediately. */
  trackSocket(session: RemoteDeviceSession, socket: Duplex): () => void {
    session.activeSockets.add(socket)
    const detach = (): void => {
      session.activeSockets.delete(socket)
    }
    socket.once('close', detach)
    socket.once('error', detach)
    return () => {
      socket.off('close', detach)
      socket.off('error', detach)
      session.activeSockets.delete(socket)
    }
  }

  listDevices(): RemoteDeviceSummary[] {
    const now = this.now()
    const out: RemoteDeviceSummary[] = []
    for (const [id, session] of this.sessions) {
      if (session.expiresAt <= now) {
        this.sessions.delete(id)
        continue
      }
      out.push({
        id: session.id,
        ip: session.ip,
        deviceLabel: session.deviceLabel,
        authMethod: session.authMethod,
        createdAt: session.createdAt,
        lastSeenAt: session.lastSeenAt,
        expiresAt: session.expiresAt,
        activeConnections: session.activeSockets.size,
      })
    }
    out.sort((a, b) => b.lastSeenAt - a.lastSeenAt)
    return out
  }

  kickDevice(deviceId: string): boolean {
    const session = this.sessions.get(deviceId)
    if (session === undefined) return false
    this.sessions.delete(deviceId)
    for (const socket of [...session.activeSockets]) {
      try { socket.destroy() } catch { /* already closed */ }
    }
    session.activeSockets.clear()
    try { this.onDeviceRevoked?.(deviceId) } catch { /* contained */ }
    return true
  }

  kickAllDevices(): number {
    const ids = [...this.sessions.keys()]
    for (const id of ids) this.kickDevice(id)
    return ids.length
  }

  clearCookieHeader(secure = false): string {
    const base = `${SESSION_COOKIE_NAME}=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax`
    return secure ? `${base}; Secure` : base
  }

  private sign(data: string): string {
    return createHmac('sha256', this.cookieSecret).update(data).digest('base64url')
  }

  private formatSetCookie(id: string, iat: number, exp: number, maxAgeSeconds: number, secure: boolean): string {
    const payload: CookiePayload = { v: 1, id, iat, exp }
    const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
    const signed = `${COOKIE_VERSION}.${body}`
    const sig = this.sign(signed)
    const base = `${SESSION_COOKIE_NAME}=${signed}.${sig}; Max-Age=${String(maxAgeSeconds)}; Path=/; Expires=${new Date(exp).toUTCString()}; HttpOnly; SameSite=Lax`
    return secure ? `${base}; Secure` : base
  }
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function detectLang(acceptLanguage: string | undefined): 'zh' | 'en' {
  if (acceptLanguage !== undefined && /^zh\b/i.test(acceptLanguage.trim())) return 'zh'
  return 'en'
}

export function resolveRequestLang(headers: IncomingHttpHeaders): 'zh' | 'en' {
  return detectLang(headerString(headers, 'accept-language'))
}

const AUTH_PAGE_CSS = `
:root {
  color-scheme: light dark;
  --bg: #f4f6f8;
  --surface: #ffffff;
  --ink: #14212b;
  --ink-2: #3e4e5b;
  --ink-3: #566673;
  --line: #d5dde4;
  --line-strong: #7f8f9c;
  --accent: #0c5b66;
  --accent-hover: #094a53;
  --accent-ink: #ffffff;
  --danger: #a1242e;
  --danger-bg: #f8e5e7;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #121417;
    --surface: #181c20;
    --ink: #e8eef2;
    --ink-2: #b7c3cb;
    --ink-3: #93a2ad;
    --line: #2a3238;
    --line-strong: #5f6e79;
    --accent: #74c7d0;
    --accent-hover: #8ed4db;
    --accent-ink: #0a1b1e;
    --danger: #f08a92;
    --danger-bg: #2f1a1e;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 20px;
  background: var(--bg);
  color: var(--ink);
  font-family: "SF Pro Text", -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", "Segoe UI", sans-serif;
  line-height: 1.55;
}
.card {
  width: min(100%, 420px);
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 24px;
}
.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
}
.brand-mark {
  width: 28px;
  height: 28px;
  border-radius: 7px;
  background: var(--accent);
  color: var(--accent-ink);
  display: grid;
  place-items: center;
  font-weight: 700;
  font-size: 13px;
}
h1 { margin: 0; font-size: 18px; font-weight: 650; }
.sub { margin: 0 0 18px; color: var(--ink-2); font-size: 13px; }
label { display: block; font-size: 13px; font-weight: 600; margin-bottom: 6px; }
input[type="text"], input[type="password"] {
  width: 100%;
  min-height: 38px;
  padding: 8px 10px;
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  background: var(--surface);
  color: var(--ink);
  font-family: ui-monospace, "SF Mono", Menlo, monospace;
  font-size: 13px;
}
input:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
button {
  margin-top: 14px;
  width: 100%;
  min-height: 38px;
  border: 0;
  border-radius: 6px;
  background: var(--accent);
  color: var(--accent-ink);
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
}
button:hover { background: var(--accent-hover); }
.err {
  margin-bottom: 14px;
  padding: 9px 11px;
  border-radius: 6px;
  border: 1px solid var(--danger);
  background: var(--danger-bg);
  color: var(--danger);
  font-size: 13px;
}
.hint { margin-top: 14px; font-size: 12px; color: var(--ink-3); }
`.trim()

/** Self-contained LAN login page (zero external requests). */
export function renderLoginPage(options: { readonly lang: 'zh' | 'en'; readonly hostLabel: string; readonly error?: string }): string {
  const isZh = options.lang === 'zh'
  const title = isZh ? '登录 DeepSeek Harness 局域网入口' : 'Sign in to DeepSeek Harness LAN'
  const sub = isZh
    ? `当前地址：${options.hostLabel}。粘贴访问令牌或完整的登录链接即可进入官方 Web 界面。`
    : `Address: ${options.hostLabel}. Paste the access token or full login link to open the official Web UI.`
  const label = isZh ? '访问令牌或登录链接' : 'Access token or login link'
  const placeholder = isZh ? '例如 ?remote_token=… 或直接粘贴令牌' : 'Paste token or full ?remote_token=… URL'
  const btn = isZh ? '进入 Web 界面' : 'Continue'
  const hint = isZh
    ? '可在电脑端 DSH「dsh-remote」设置面板复制链接或扫码免输登录。'
    : 'Copy the login link or scan the QR code from the dsh-remote panel on your host.'
  const errHtml = options.error === undefined || options.error === ''
    ? ''
    : `<div class="err" role="alert">${escapeHtml(options.error)}</div>`

  return `<!doctype html>
<html lang="${isZh ? 'zh-CN' : 'en'}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>${AUTH_PAGE_CSS}</style>
</head>
<body>
<main class="card">
  <div class="brand"><div class="brand-mark">D</div><h1>${escapeHtml(title)}</h1></div>
  <p class="sub">${escapeHtml(sub)}</p>
  ${errHtml}
  <form method="post" action="/_remote_auth/login" autocomplete="off">
    <label for="token">${escapeHtml(label)}</label>
    <input id="token" name="token" type="password" required autofocus placeholder="${escapeHtml(placeholder)}" />
    <button type="submit">${escapeHtml(btn)}</button>
  </form>
  <p class="hint">${escapeHtml(hint)}</p>
</main>
</body>
</html>`
}

/** Self-contained QR fragment redemption page: reads `#ticket` and POSTs `/_remote_auth/redeem`. */
export function renderQrRedeemPage(options: { readonly lang: 'zh' | 'en' }): string {
  const isZh = options.lang === 'zh'
  const title = isZh ? '正在通过二维码登录…' : 'Signing in with QR code…'
  const missing = isZh ? '二维码链接缺少凭据，请重新扫码或改用访问令牌登录。' : 'QR link is missing a ticket. Scan again or sign in with a token.'
  const failed = isZh ? '二维码已过期或已被使用，请重新生成后再扫。' : 'This QR code has expired or was already used. Generate a new one and retry.'
  const back = isZh ? '返回令牌登录' : 'Use access token instead'

  return `<!doctype html>
<html lang="${isZh ? 'zh-CN' : 'en'}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>${AUTH_PAGE_CSS}</style>
</head>
<body>
<main class="card">
  <div class="brand"><div class="brand-mark">D</div><h1>${escapeHtml(title)}</h1></div>
  <p id="status" class="sub">${isZh ? '正在校验一次性登录凭据…' : 'Verifying your one-time sign-in ticket…'}</p>
  <div id="err" class="err" role="alert" hidden></div>
  <a id="back" href="/_remote_auth/login" hidden style="display:inline-block;margin-top:6px;color:var(--accent);font-size:13px;">${escapeHtml(back)}</a>
</main>
<script>
(function () {
  var status = document.getElementById('status');
  var err = document.getElementById('err');
  var back = document.getElementById('back');
  function fail(msg) {
    status.textContent = '';
    err.textContent = msg;
    err.hidden = false;
    back.hidden = false;
  }
  var ticket = (window.location.hash || '').replace(/^#/, '').trim();
  if (window.history && window.history.replaceState) {
    window.history.replaceState(null, '', window.location.pathname);
  }
  if (!ticket) { fail(${JSON.stringify(missing)}); return; }
  fetch('/_remote_auth/redeem', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ ticket: ticket }),
  }).then(function (res) {
    if (res.ok) {
      window.location.replace('/');
      return;
    }
    fail(${JSON.stringify(failed)});
  }).catch(function () {
    fail(${JSON.stringify(failed)});
  });
})();
</script>
</body>
</html>`
}
