/**
 * Authenticating HTTP/1.1 + SSE + WebSocket reverse proxy exposing the real
 * loopback DSH Web UI on the local network.
 */

import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import type { AddressInfo } from 'node:net'
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import {
  RemoteAuthManager,
  TOKEN_QUERY_PARAM,
  isAllowedRemoteRequest,
  renderLoginPage,
  renderQrRedeemPage,
  resolveRequestLang,
  type RemoteDeviceSession,
} from './auth.ts'
import { PROXY_AUTH_HEADER, extractSetCookieHeaders, type UpstreamTarget } from './upstream.ts'

const AUTH_PREFIX = '/_remote_auth'
const MAX_AUTH_BODY_BYTES = 16 * 1024

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

function formatAuthority(host: string, port: number): string {
  const bracketed = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
  return `${bracketed}:${String(port)}`
}

function parseConnectionHeaderTokens(value: string | string[] | undefined): Set<string> {
  const tokens = new Set<string>()
  const list = value === undefined ? [] : Array.isArray(value) ? value : [value]
  for (const entry of list) {
    for (const part of entry.split(',')) {
      const name = part.trim().toLowerCase()
      if (name !== '') tokens.add(name)
    }
  }
  return tokens
}

function isHtmlPreferred(req: IncomingMessage, pathname: string): boolean {
  if (pathname === '/' || pathname === '/index.html') return true
  const accept = typeof req.headers.accept === 'string' ? req.headers.accept : ''
  return accept.includes('text/html')
}

async function readBoundedBody(req: IncomingMessage, limitBytes: number): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let done = false
    const onData = (chunk: Buffer): void => {
      total += chunk.byteLength
      if (total > limitBytes) {
        done = true
        req.off('data', onData)
        req.off('end', onEnd)
        req.off('error', onError)
        req.resume()
        reject(new Error('request_body_too_large'))
        return
      }
      chunks.push(chunk)
    }
    const onEnd = (): void => {
      if (done) return
      done = true
      resolve(Buffer.concat(chunks).toString('utf8'))
    }
    const onError = (err: Error): void => {
      if (done) return
      done = true
      reject(err)
    }
    req.on('data', onData)
    req.once('end', onEnd)
    req.once('error', onError)
  })
}

function rewriteLocation(location: string, upstreamOrigin: string): string {
  try {
    const target = new URL(location, upstreamOrigin)
    if (target.origin === upstreamOrigin) {
      return `${target.pathname}${target.search}${target.hash}` || '/'
    }
  } catch {
    // Keep non-URL / malformed location values untouched.
  }
  return location
}

function buildSanitizedHeaders(
  incoming: IncomingHttpHeaders,
  upstreamHost: string,
  upstreamPort: number,
  upstreamProtocol: 'http:' | 'https:',
  upstreamAuthHeaders: Record<string, string>,
  preserveUpgrade: boolean,
): Record<string, string | string[]> {
  const upstreamAuthority = formatAuthority(upstreamHost, upstreamPort)
  const upstreamOrigin = `${upstreamProtocol}//${upstreamAuthority}`
  const connectionTokens = parseConnectionHeaderTokens(incoming.connection)
  const out: Record<string, string | string[]> = {}

  for (const [rawKey, value] of Object.entries(incoming)) {
    if (value === undefined) continue
    const key = rawKey.toLowerCase()
    if (key === 'cookie' || key === PROXY_AUTH_HEADER) continue
    if (key === 'host' || key === 'origin' || key === 'referer' || key === 'sec-fetch-site') continue
    if (HOP_BY_HOP_HEADERS.has(key) || connectionTokens.has(key)) continue
    out[key] = value
  }

  out.host = upstreamAuthority
  if (incoming.origin !== undefined) {
    out.origin = upstreamOrigin
  }
  if (typeof incoming.referer === 'string') {
    try {
      const refUrl = new URL(incoming.referer)
      out.referer = `${upstreamOrigin}${refUrl.pathname}${refUrl.search}`
    } catch {
      // Omit invalid referer.
    }
  }
  out['sec-fetch-site'] = 'same-origin'

  if (preserveUpgrade) {
    out.connection = 'Upgrade'
    if (incoming.upgrade !== undefined) {
      out.upgrade = incoming.upgrade
    }
  }

  for (const [k, v] of Object.entries(upstreamAuthHeaders)) {
    out[k.toLowerCase()] = v
  }
  return out
}

function writeRawUpgradeResponse(socket: Duplex, status: number, reason: string, body: string): void {
  const payload = Buffer.from(body, 'utf8')
  const headers = [
    `HTTP/1.1 ${String(status)} ${reason}`,
    'Connection: close',
    'Cache-Control: no-store',
    'Content-Type: text/plain; charset=utf-8',
    `Content-Length: ${String(payload.byteLength)}`,
    '',
    '',
  ].join('\r\n')
  try {
    socket.end(Buffer.concat([Buffer.from(headers, 'latin1'), payload]))
  } catch {
    try { socket.destroy() } catch { /* already closed */ }
  }
}

export interface RemoteProxyTlsOptions {
  readonly cert: Buffer
  readonly key: Buffer
  readonly caCert?: Buffer
}

export interface RemoteProxyServerOptions {
  readonly bindHost: string
  readonly port: number
  readonly auth: RemoteAuthManager
  readonly upstream: UpstreamTarget
  readonly tls?: RemoteProxyTlsOptions
  readonly onError?: (message: string, error?: unknown) => void
  readonly listenOptions?: { readonly ipv6Only?: boolean }
}

export class RemoteProxyServer {
  private readonly bindHost: string
  private readonly requestedPort: number
  private readonly auth: RemoteAuthManager
  private readonly upstream: UpstreamTarget
  private readonly tlsOptions: RemoteProxyTlsOptions | undefined
  private readonly onError: ((message: string, error?: unknown) => void) | undefined
  private readonly listenOptions: { readonly ipv6Only?: boolean } | undefined
  private readonly server: http.Server | https.Server
  private readonly openSockets = new Set<Duplex>()
  private listenedPort: number | undefined
  private listenedHost: string | undefined
  private closed = false

  constructor(options: RemoteProxyServerOptions) {
    this.bindHost = options.bindHost
    this.requestedPort = options.port
    this.auth = options.auth
    this.upstream = options.upstream
    this.tlsOptions = options.tls
    this.onError = options.onError
    this.listenOptions = options.listenOptions
    const onRequest = (req: IncomingMessage, res: ServerResponse): void => {
      void this.handleHttpRequest(req, res)
    }
    this.server = options.tls !== undefined
      ? https.createServer({ cert: options.tls.cert, key: options.tls.key }, onRequest)
      : http.createServer(onRequest)
    this.server.on('connection', (socket) => {
      this.openSockets.add(socket)
      socket.once('close', () => { this.openSockets.delete(socket) })
    })
    if (options.tls !== undefined) {
      this.server.on('secureConnection', (socket) => {
        this.openSockets.add(socket)
        socket.once('close', () => { this.openSockets.delete(socket) })
      })
    }
    this.server.on('upgrade', (req, socket, head) => {
      void this.handleUpgrade(req, socket, head)
    })
  }

  get protocol(): 'http:' | 'https:' {
    return this.tlsOptions !== undefined ? 'https:' : 'http:'
  }

  get port(): number | undefined {
    return this.listenedPort
  }

  get host(): string {
    return this.bindHost
  }

  get boundHost(): string | undefined {
    return this.listenedHost
  }

  async listen(): Promise<number> {
    if (this.listenedPort !== undefined) return this.listenedPort
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error): void => {
        this.server.off('error', onError)
        reject(err)
      }
      this.server.once('error', onError)
      const onListening = (): void => {
        this.server.off('error', onError)
        const address = this.server.address() as AddressInfo | null
        if (address === null) {
          reject(new Error('dsh-remote: HTTP server bound without an address'))
          return
        }
        this.listenedPort = address.port
        this.listenedHost = this.bindHost
        resolve()
      }
      if (this.listenOptions !== undefined) {
        this.server.listen({ port: this.requestedPort, host: this.bindHost, ...this.listenOptions }, onListening)
      } else {
        this.server.listen(this.requestedPort, this.bindHost, onListening)
      }
    })
    return this.listenedPort!
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    if (this.listenedPort === undefined) return
    this.server.closeAllConnections?.()
    for (const socket of [...this.openSockets]) {
      try { socket.destroy() } catch { /* already closed */ }
    }
    this.openSockets.clear()
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve())
    })
  }

  private async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const rawUrl = req.url ?? '/'
    let url: URL
    try {
      url = new URL(rawUrl, 'http://lan.invalid')
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      res.end('bad request')
      return
    }
    const method = (req.method ?? 'GET').toUpperCase()
    const pathname = url.pathname

    // Handle local authentication endpoints before checking session cookies.
    if (pathname === `${AUTH_PREFIX}/login` && (method === 'GET' || method === 'HEAD')) {
      this.serveLoginPage(req, res, 200, undefined)
      return
    }
    if (pathname === `${AUTH_PREFIX}/login` && method === 'POST') {
      await this.handleTokenLoginPost(req, res)
      return
    }
    if (pathname === `${AUTH_PREFIX}/qr` && (method === 'GET' || method === 'HEAD')) {
      const lang = resolveRequestLang(req.headers)
      const html = renderQrRedeemPage({ lang })
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
      })
      res.end(method === 'HEAD' ? undefined : html)
      return
    }
    if (pathname === `${AUTH_PREFIX}/redeem` && method === 'POST') {
      await this.handleQrRedeemPost(req, res)
      return
    }
    if (pathname === `${AUTH_PREFIX}/logout` && method === 'POST') {
      this.handleLogoutPost(req, res)
      return
    }
    if (pathname === `${AUTH_PREFIX}/ca.crt` && (method === 'GET' || method === 'HEAD') && this.tlsOptions?.caCert !== undefined) {
      const caCert = this.tlsOptions.caCert
      res.writeHead(200, {
        'content-type': 'application/x-x509-ca-cert',
        'content-disposition': 'attachment; filename="dsh-remote-ca.crt"',
        'content-length': String(caCert.byteLength),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      })
      res.end(method === 'HEAD' ? undefined : caCert)
      return
    }

    // One-click token login via `GET /?remote_token=...`.
    if (pathname === '/' && (method === 'GET' || method === 'HEAD') && url.searchParams.has(TOKEN_QUERY_PARAM)) {
      if (!isAllowedRemoteRequest(req.headers, { method, allowCrossSiteNavigation: true })) {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
        res.end('forbidden')
        return
      }
      const tokens = url.searchParams.getAll(TOKEN_QUERY_PARAM)
      const candidate = tokens.length === 1 ? (tokens[0] ?? '') : ''
      if (this.auth.verifyAccessToken(candidate)) {
        const { setCookie } = this.auth.issueSession({
          ip: req.socket.remoteAddress,
          userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined,
          authMethod: 'token',
          secure: this.protocol === 'https:',
        })
        res.writeHead(303, {
          'location': '/',
          'set-cookie': setCookie,
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
        })
        res.end()
        return
      }
      const lang = resolveRequestLang(req.headers)
      this.serveLoginPage(
        req,
        res,
        401,
        lang === 'zh' ? '访问令牌无效，请检查链接或重新复制。' : 'Invalid access token. Check the link and try again.',
      )
      return
    }

    // Outer CSRF/Origin fence for all proxied routes.
    if (!isAllowedRemoteRequest(req.headers, { method, allowCrossSiteNavigation: true })) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      res.end('forbidden')
      return
    }

    // Require a live authenticated LAN session cookie.
    const session = this.auth.authenticateHeaders(req.headers)
    if (session === undefined) {
      if ((method === 'GET' || method === 'HEAD') && isHtmlPreferred(req, pathname)) {
        this.serveLoginPage(req, res, 401, undefined)
      } else {
        res.writeHead(401, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ error: 'unauthorized' }))
      }
      return
    }

    await this.proxyHttpRequest(req, res, rawUrl, session)
  }

  private serveLoginPage(req: IncomingMessage, res: ServerResponse, status: number, error: string | undefined): void {
    const lang = resolveRequestLang(req.headers)
    const hostLabel = typeof req.headers.host === 'string' ? req.headers.host : formatAuthority(this.bindHost, this.listenedPort ?? this.requestedPort)
    const html = renderLoginPage({ lang, hostLabel, error })
    res.writeHead(status, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'self'; frame-ancestors 'none'",
    })
    res.end((req.method ?? 'GET').toUpperCase() === 'HEAD' ? undefined : html)
  }

  private async handleTokenLoginPost(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isAllowedRemoteRequest(req.headers, { method: 'POST' })) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      res.end('forbidden')
      return
    }
    const contentType = (req.headers['content-type'] ?? '').toLowerCase()
    const wantsJson = contentType.includes('application/json') || (req.headers.accept ?? '').includes('application/json')
    let rawBody: string
    try {
      rawBody = await readBoundedBody(req, MAX_AUTH_BODY_BYTES)
    } catch {
      res.writeHead(413, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      res.end('payload too large')
      return
    }
    let token = ''
    if (contentType.includes('application/json')) {
      try {
        const parsed = JSON.parse(rawBody) as { token?: unknown }
        if (typeof parsed.token === 'string') token = parsed.token
      } catch {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ ok: false, error: 'invalid_json' }))
        return
      }
    } else {
      const params = new URLSearchParams(rawBody)
      token = params.get('token') ?? ''
    }

    if (!this.auth.verifyAccessToken(token)) {
      if (wantsJson) {
        res.writeHead(401, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ ok: false, error: 'invalid_token' }))
      } else {
        const lang = resolveRequestLang(req.headers)
        this.serveLoginPage(
          req,
          res,
          401,
          lang === 'zh' ? '访问令牌无效，请检查后重试。' : 'Invalid access token. Please try again.',
        )
      }
      return
    }

    const { setCookie } = this.auth.issueSession({
      ip: req.socket.remoteAddress,
      userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined,
      authMethod: 'token',
      secure: this.protocol === 'https:',
    })
    if (wantsJson) {
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'set-cookie': setCookie,
        'cache-control': 'no-store',
      })
      res.end(JSON.stringify({ ok: true }))
    } else {
      res.writeHead(303, {
        'location': '/',
        'set-cookie': setCookie,
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      })
      res.end()
    }
  }

  private async handleQrRedeemPost(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isAllowedRemoteRequest(req.headers, { method: 'POST' })) {
      res.writeHead(403, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify({ ok: false, error: 'forbidden' }))
      return
    }
    let rawBody: string
    try {
      rawBody = await readBoundedBody(req, MAX_AUTH_BODY_BYTES)
    } catch {
      res.writeHead(413, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify({ ok: false, error: 'payload_too_large' }))
      return
    }
    let ticket = ''
    try {
      const parsed = JSON.parse(rawBody) as { ticket?: unknown }
      if (typeof parsed.ticket === 'string') ticket = parsed.ticket
    } catch {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify({ ok: false, error: 'invalid_json' }))
      return
    }
    if (!this.auth.redeemQrTicket(ticket)) {
      res.writeHead(401, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify({ ok: false, error: 'invalid_or_expired_ticket' }))
      return
    }
    const { setCookie } = this.auth.issueSession({
      ip: req.socket.remoteAddress,
      userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined,
      authMethod: 'qr',
      secure: this.protocol === 'https:',
    })
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'set-cookie': setCookie,
      'cache-control': 'no-store',
    })
    res.end(JSON.stringify({ ok: true }))
  }

  private handleLogoutPost(req: IncomingMessage, res: ServerResponse): void {
    if (!isAllowedRemoteRequest(req.headers, { method: 'POST' })) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      res.end('forbidden')
      return
    }
    const session = this.auth.authenticateHeaders(req.headers)
    if (session !== undefined) {
      this.auth.kickDevice(session.id)
    }
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'set-cookie': this.auth.clearCookieHeader(this.protocol === 'https:'),
      'cache-control': 'no-store',
    })
    res.end(JSON.stringify({ ok: true }))
  }

  private async proxyHttpRequest(
    req: IncomingMessage,
    res: ServerResponse,
    rawUrl: string,
    session: RemoteDeviceSession,
    isRetry = false,
  ): Promise<void> {
    let authHeaders: Record<string, string>
    try {
      authHeaders = await this.upstream.getAuthHeaders(session.id)
    } catch (error) {
      this.onError?.('upstream auth failed', error)
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ error: 'upstream_auth_failed', message: error instanceof Error ? error.message : String(error) }))
      }
      return
    }

    const { protocol, host, port } = this.upstream.endpoint
    const upstreamOrigin = `${protocol}//${formatAuthority(host, port)}`
    const outboundHeaders = buildSanitizedHeaders(req.headers, host, port, protocol, authHeaders, false)
    const detachClientSocket = this.auth.trackSocket(session, req.socket)

    const requester = protocol === 'https:' ? https.request : http.request
    const upstreamReq = requester({
      hostname: host,
      port,
      method: req.method,
      path: rawUrl,
      headers: outboundHeaders,
    }, (upstreamRes) => {
      const setCookies = extractSetCookieHeaders(upstreamRes.headers)
      if (setCookies.length > 0) {
        this.upstream.onUpstreamSetCookie?.(session.id, setCookies)
      }

      const method = (req.method ?? 'GET').toUpperCase()
      if (upstreamRes.statusCode === 401 && !isRetry && (method === 'GET' || method === 'HEAD') && this.upstream.invalidateDeviceAuth !== undefined) {
        upstreamRes.resume()
        detachClientSocket()
        this.upstream.invalidateDeviceAuth(session.id)
        void this.proxyHttpRequest(req, res, rawUrl, session, true)
        return
      }

      const resConnectionTokens = parseConnectionHeaderTokens(upstreamRes.headers.connection)
      const responseHeaders: Record<string, string | string[]> = {}
      for (const [rawKey, value] of Object.entries(upstreamRes.headers)) {
        if (value === undefined) continue
        const key = rawKey.toLowerCase()
        if (key === 'set-cookie') continue
        if (HOP_BY_HOP_HEADERS.has(key) || resConnectionTokens.has(key)) continue
        if (key === 'location' && typeof value === 'string') {
          responseHeaders[key] = rewriteLocation(value, upstreamOrigin)
          continue
        }
        responseHeaders[key] = value
      }

      const contentType = typeof responseHeaders['content-type'] === 'string'
        ? responseHeaders['content-type'].toLowerCase()
        : ''
      const isSse = contentType.includes('text/event-stream')
      if (isSse) {
        res.socket?.setNoDelay(true)
        responseHeaders['x-accel-buffering'] = 'no'
      }

      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.statusMessage, responseHeaders)
      if (isSse) res.flushHeaders()

      upstreamRes.on('error', () => {
        detachClientSocket()
        if (!res.destroyed) res.destroy()
      })
      upstreamRes.on('end', () => { detachClientSocket() })
      upstreamRes.pipe(res)
    })

    const onClientClose = (): void => {
      detachClientSocket()
      if (!upstreamReq.destroyed) upstreamReq.destroy()
    }
    res.once('close', onClientClose)
    upstreamReq.once('close', () => {
      res.off('close', onClientClose)
    })
    upstreamReq.once('error', (error) => {
      detachClientSocket()
      this.onError?.('upstream http error', error)
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ error: 'bad_gateway', message: error.message }))
      } else if (!res.destroyed) {
        res.destroy()
      }
    })

    req.pipe(upstreamReq)
  }

  private async handleUpgrade(req: IncomingMessage, clientSocket: Duplex, head: Buffer): Promise<void> {
    if (!isAllowedRemoteRequest(req.headers, { method: 'GET' })) {
      writeRawUpgradeResponse(clientSocket, 403, 'Forbidden', 'forbidden')
      return
    }
    const session = this.auth.authenticateHeaders(req.headers)
    if (session === undefined) {
      writeRawUpgradeResponse(clientSocket, 401, 'Unauthorized', 'unauthorized')
      return
    }

    let authHeaders: Record<string, string>
    try {
      authHeaders = await this.upstream.getAuthHeaders(session.id)
    } catch (error) {
      this.onError?.('upstream upgrade auth failed', error)
      writeRawUpgradeResponse(clientSocket, 502, 'Bad Gateway', 'upstream auth failed')
      return
    }

    const { protocol, host, port } = this.upstream.endpoint
    const rawUrl = req.url ?? '/'
    const outboundHeaders = buildSanitizedHeaders(req.headers, host, port, protocol, authHeaders, true)
    const lines: string[] = [`GET ${rawUrl} HTTP/1.1`]
    for (const [key, value] of Object.entries(outboundHeaders)) {
      if (Array.isArray(value)) {
        for (const item of value) lines.push(`${key}: ${item}`)
      } else {
        lines.push(`${key}: ${value}`)
      }
    }
    const requestHead = Buffer.from(`${lines.join('\r\n')}\r\n\r\n`, 'latin1')

    const upstreamSocket: Duplex = protocol === 'https:'
      ? tls.connect({ host, port })
      : net.connect({ host, port })

    if ('setNoDelay' in clientSocket && typeof clientSocket.setNoDelay === 'function') {
      clientSocket.setNoDelay(true)
    }
    if ('setNoDelay' in upstreamSocket && typeof upstreamSocket.setNoDelay === 'function') {
      upstreamSocket.setNoDelay(true)
    }

    this.openSockets.add(clientSocket)
    this.openSockets.add(upstreamSocket)
    const detachClient = this.auth.trackSocket(session, clientSocket)
    const detachUpstream = this.auth.trackSocket(session, upstreamSocket)

    const cleanup = (): void => {
      detachClient()
      detachUpstream()
      this.openSockets.delete(clientSocket)
      this.openSockets.delete(upstreamSocket)
      if (!clientSocket.destroyed) clientSocket.destroy()
      if (!upstreamSocket.destroyed) upstreamSocket.destroy()
    }

    clientSocket.once('error', cleanup)
    clientSocket.once('close', cleanup)
    upstreamSocket.once('error', (error) => {
      this.onError?.('upstream ws error', error)
      cleanup()
    })
    upstreamSocket.once('close', cleanup)

    upstreamSocket.once('connect', () => {
      if (clientSocket.destroyed || upstreamSocket.destroyed) {
        cleanup()
        return
      }
      upstreamSocket.write(requestHead)
      if (head.byteLength > 0) upstreamSocket.write(head)
      upstreamSocket.pipe(clientSocket)
      clientSocket.pipe(upstreamSocket)
    })
  }
}
