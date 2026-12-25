/**
 * Durable secret store for `cookieSecret` and `accessToken`.
 * Persisted atomically with 0o600 permissions under `$DSH_HOME/dsh-remote-state.json`.
 */

import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile, chmod } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export interface PersistedAuthState {
  readonly version: 1
  readonly cookieSecret: string
  readonly accessToken: string
  readonly createdAt: number
  readonly rotatedAt: number
}

export function resolveStatePath(env: NodeJS.ProcessEnv = process.env): string {
  const dshHome = env.DSH_HOME?.trim()
  const base = dshHome !== undefined && dshHome !== '' ? dshHome : join(homedir(), '.dsh')
  return join(base, 'dsh-remote-state.json')
}

export function generateSecretToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url')
}

function isValidState(raw: unknown): raw is PersistedAuthState {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return false
  const rec = raw as Record<string, unknown>
  return rec.version === 1
    && typeof rec.cookieSecret === 'string' && rec.cookieSecret.length >= 32
    && typeof rec.accessToken === 'string' && rec.accessToken.length >= 32
    && typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt)
    && typeof rec.rotatedAt === 'number' && Number.isFinite(rec.rotatedAt)
}

export class StateStore {
  readonly path: string
  private cached: PersistedAuthState | undefined

  constructor(path: string = resolveStatePath()) {
    this.path = path
  }

  /** Load persisted state, generating and saving fresh secrets on first run or corruption. */
  async load(): Promise<PersistedAuthState> {
    if (this.cached !== undefined) return this.cached
    try {
      const content = await readFile(this.path, 'utf8')
      const parsed: unknown = JSON.parse(content)
      if (isValidState(parsed)) {
        this.cached = parsed
        return parsed
      }
    } catch {
      // Missing or corrupted file — regenerate fresh secrets below.
    }
    const now = Date.now()
    const fresh: PersistedAuthState = {
      version: 1,
      cookieSecret: generateSecretToken(32),
      accessToken: generateSecretToken(32),
      createdAt: now,
      rotatedAt: now,
    }
    await this.save(fresh)
    return fresh
  }

  /** Rotate `accessToken` (and optionally `cookieSecret` to invalidate all cookies). */
  async rotateAccessToken(rotateCookieSecret = false): Promise<PersistedAuthState> {
    const current = await this.load()
    const next: PersistedAuthState = {
      version: 1,
      cookieSecret: rotateCookieSecret ? generateSecretToken(32) : current.cookieSecret,
      accessToken: generateSecretToken(32),
      createdAt: current.createdAt,
      rotatedAt: Date.now(),
    }
    await this.save(next)
    return next
  }

  /** Atomically persist auth state with owner-only permissions (0o600). */
  async save(state: PersistedAuthState): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true })
    const tmpPath = `${this.path}.tmp-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`
    const payload = `${JSON.stringify(state, null, 2)}\n`
    await writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 })
    try {
      await chmod(tmpPath, 0o600)
    } catch {
      // Best-effort on filesystems without POSIX mode bits.
    }
    await rename(tmpPath, this.path)
    this.cached = state
  }
}
