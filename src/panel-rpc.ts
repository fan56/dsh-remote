/**
 * Web panel RPC data plane: `/api/dsh-remote/*` exact Fetch routes matching the
 * DSH `client-request` envelope contract (same pattern as `dsh-feishu`).
 */

import { validateConfigWrite } from './config.ts'
import type { RemoteStatus } from './manager.ts'

export const PANEL_API_PREFIX = '/api/dsh-remote'
export const PANEL_ENDPOINTS = [
  'status',
  'toggle',
  'rotate-token',
  'qr-ticket',
  'kick-device',
  'kick-all',
  'restart',
  'config/write',
] as const

export interface PanelRpcDeps {
  getStatus(): Promise<RemoteStatus>
  toggle(enabled: boolean): Promise<RemoteStatus>
  rotateToken(revokeSessions: boolean): Promise<RemoteStatus>
  createQrTicket(): Promise<RemoteStatus>
  cancelQrTicket(): Promise<RemoteStatus>
  kickDevice(deviceId: string): Promise<{ kicked: boolean; status: RemoteStatus }>
  kickAllDevices(): Promise<{ kicked: number; status: RemoteStatus }>
  restart(): Promise<RemoteStatus>
  getConfigEntry(): unknown
  editConfig?(entry: unknown, change: (current: Record<string, unknown>) => Record<string, unknown>): Promise<void>
}

class PanelRpcError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'PanelRpcError'
    this.code = code
  }
}

function advertisedHostOf(status: RemoteStatus): string {
  const planHost = status.tailscalePlan?.advertisedHost
  if (planHost !== undefined && planHost !== '') return planHost
  if (status.origin !== undefined) {
    try {
      return new URL(status.origin).host
    } catch {
      // fall through
    }
  }
  return status.advertisedHost ?? 'unknown'
}

export function formatQrUnreachableMessage(status: RemoteStatus): string {
  const host = advertisedHostOf(status)
  const reason = status.unreachableReason ?? 'unknown'
  const head = `dsh-remote is running, but its advertised address ${host} is unreachable (${reason}).`
  if (status.candidateUrls.length > 0) {
    return `${head} Try: ${status.candidateUrls.join(', ')}. Run /remote status for details.`
  }
  return `${head} No alternative address is available. Run /remote restart to re-detect.`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

let clientRequestSchemaPromise: Promise<{ clientRequestSchema: { safeParse(raw: unknown): { success: boolean; data?: unknown } } } | undefined> | undefined
function loadClientRequestSchema(): Promise<{ clientRequestSchema: { safeParse(raw: unknown): { success: boolean; data?: unknown } } } | undefined> {
  clientRequestSchemaPromise ??= import('@deepseek-ai/dsh-client-connection')
    .then(module => module as unknown as { clientRequestSchema: { safeParse(raw: unknown): { success: boolean; data?: unknown } } })
    .catch(() => undefined)
  return clientRequestSchemaPromise
}

export function parseClientRequestFallback(
  raw: unknown,
  expectedMethod: string,
): { success: boolean; data?: { type: 'client-request'; rpcId: string; method: string; payload: unknown } } {
  if (!isRecord(raw) || raw.type !== 'client-request' || typeof raw.rpcId !== 'string' || raw.rpcId.trim() === '') {
    return { success: false }
  }
  if (typeof raw.method !== 'string' || raw.method !== expectedMethod) return { success: false }
  return {
    success: true,
    data: { type: 'client-request', rpcId: raw.rpcId, method: raw.method, payload: raw.payload },
  }
}

export async function parseClientRequest(
  raw: unknown,
  expectedMethod: string,
): Promise<{ success: boolean; data?: { type: 'client-request'; rpcId: string; method: string; payload: unknown } }> {
  const schema = await loadClientRequestSchema()
  if (schema === undefined) return parseClientRequestFallback(raw, expectedMethod)
  return schema.clientRequestSchema.safeParse(raw) as { success: boolean; data?: { type: 'client-request'; rpcId: string; method: string; payload: unknown } }
}

function failureOf(error: unknown): { code: string; message: string; details: Record<string, never> } {
  if (error instanceof PanelRpcError) return { code: error.code, message: error.message, details: {} }
  return { code: 'io_error', message: error instanceof Error ? error.message : String(error), details: {} }
}

function requireEmptyPayload(payload: unknown, endpoint: string): void {
  if (payload !== undefined && !(isRecord(payload) && Object.keys(payload).length === 0)) {
    throw new PanelRpcError('invalid_input', `${endpoint} does not accept parameters`)
  }
}

export function registerPanelRpc(
  ctx: {
    connection?: {
      fetch?: {
        register?(route: {
          path: string
          methods: string[]
          requestBody: string
          fetch(request: Request): Promise<Response>
        }): (() => void) | void
      }
    }
  },
  deps: PanelRpcDeps,
): (() => void)[] {
  const register = ctx.connection?.fetch?.register
  if (typeof register !== 'function') return []

  const handlers: Record<(typeof PANEL_ENDPOINTS)[number], (payload: unknown) => Promise<unknown>> = {
    status: async (payload) => {
      requireEmptyPayload(payload, 'status')
      return await deps.getStatus()
    },
    toggle: async (payload) => {
      if (!isRecord(payload) || typeof payload.enabled !== 'boolean') {
        throw new PanelRpcError('invalid_input', 'toggle requires { enabled: boolean }')
      }
      return await deps.toggle(payload.enabled)
    },
    'rotate-token': async (payload) => {
      let revokeSessions = true
      if (payload !== undefined) {
        if (!isRecord(payload)) throw new PanelRpcError('invalid_input', 'rotate-token requires an object payload')
        if (payload.revokeSessions !== undefined) {
          if (typeof payload.revokeSessions !== 'boolean') {
            throw new PanelRpcError('invalid_input', 'revokeSessions must be a boolean')
          }
          revokeSessions = payload.revokeSessions
        }
      }
      return await deps.rotateToken(revokeSessions)
    },
    'qr-ticket': async (payload) => {
      if (!isRecord(payload) || (payload.action !== 'create' && payload.action !== 'cancel')) {
        throw new PanelRpcError('invalid_input', 'qr-ticket requires { action: "create" | "cancel" }')
      }
      if (payload.action === 'cancel') return await deps.cancelQrTicket()
      const status = await deps.createQrTicket()
      if (status.tailscaleMode === true) {
        if (status.state !== 'running') {
          throw new PanelRpcError('not_running', 'dsh-remote is not running.')
        }
        if (status.advertisedReachable === false) {
          throw new PanelRpcError('address_unreachable', formatQrUnreachableMessage(status))
        }
      }
      return status
    },
    'kick-device': async (payload) => {
      if (!isRecord(payload) || typeof payload.deviceId !== 'string' || payload.deviceId.trim() === '') {
        throw new PanelRpcError('invalid_input', 'kick-device requires { deviceId: string }')
      }
      return await deps.kickDevice(payload.deviceId.trim())
    },
    'kick-all': async (payload) => {
      requireEmptyPayload(payload, 'kick-all')
      return await deps.kickAllDevices()
    },
    restart: async (payload) => {
      requireEmptyPayload(payload, 'restart')
      return await deps.restart()
    },
    'config/write': async (payload) => {
      if (!isRecord(payload)) throw new PanelRpcError('invalid_input', 'config/write requires { key, value }')
      const keys = Object.keys(payload)
      if (keys.length !== 2 || !keys.includes('key') || !keys.includes('value')) {
        throw new PanelRpcError('invalid_input', 'config/write only accepts { key, value }')
      }
      const { key, value } = payload
      if (typeof key !== 'string' || key.trim() === '') {
        throw new PanelRpcError('invalid_input', 'config/write requires a non-empty key')
      }
      const rejection = validateConfigWrite(key, value)
      if (rejection !== undefined) throw new PanelRpcError('invalid_input', rejection)
      if (typeof deps.editConfig !== 'function') {
        throw new PanelRpcError('config_editor_unavailable', 'config editor unavailable')
      }
      const entry = deps.getConfigEntry()
      if (entry === undefined || entry === null) {
        throw new PanelRpcError('config_editor_unavailable', 'config entry unavailable')
      }
      await deps.editConfig(entry, current => ({ ...current, [key]: value }))
      return { ok: true, key, value, reload: true }
    },
  }

  const disposers: (() => void)[] = []
  for (const endpoint of PANEL_ENDPOINTS) {
    const path = `${PANEL_API_PREFIX}/${endpoint}`
    const method = path.slice('/api/'.length)
    const disposer = register.call(ctx.connection!.fetch, {
      path,
      methods: ['POST'],
      requestBody: 'buffered',
      async fetch(request: Request): Promise<Response> {
        if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
          return Response.json({ error: 'unsupported_media_type' }, { status: 415 })
        }
        let raw: unknown
        try {
          raw = await request.json()
        } catch {
          return Response.json({ error: 'invalid_json' }, { status: 400 })
        }
        let rpcId: string | undefined = isRecord(raw) && typeof raw.rpcId === 'string' ? raw.rpcId : undefined
        try {
          const envelope = await parseClientRequest(raw, method)
          if (!envelope.success || envelope.data === undefined || envelope.data.method !== method) {
            return Response.json({ error: 'invalid_rpc_envelope' }, { status: 400 })
          }
          if (typeof envelope.data.rpcId !== 'string' || envelope.data.rpcId.trim() === '') {
            return Response.json({ error: 'invalid_rpc_envelope' }, { status: 400 })
          }
          rpcId = envelope.data.rpcId
          request.signal.throwIfAborted()
          const value = await handlers[endpoint](envelope.data.payload)
          return Response.json({ type: 'server-response', rpcId, result: { ok: true, value } })
        } catch (error) {
          return Response.json({
            type: 'server-response',
            rpcId,
            result: { ok: false, error: failureOf(error) },
          })
        }
      },
    })
    if (typeof disposer === 'function') disposers.push(disposer)
  }
  return disposers
}
