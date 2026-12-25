/**
 * LAN-side TLS material resolution for HTTPS / WSS serving.
 *
 * Modes:
 * - `'off'`: plain HTTP (returns `undefined`).
 * - `'custom'`: load user-supplied PEM certificate chain and unencrypted
 *   private key, validating the pair via `tls.createSecureContext`. Fails
 *   closed — never falls back to HTTP.
 * - `'self-signed'`: generate/reuse a persistent local Root CA under
 *   `$DSH_HOME/dsh-remote-tls` via `openssl` and sign a dynamic SAN server
 *   certificate covering all active LAN IPs + `127.0.0.1` + `::1` + `localhost`.
 *   Automatically re-signs when the SAN set changes or <14 days remain.
 */

import { execFile } from 'node:child_process'
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import tls from 'node:tls'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export type TlsMode = 'off' | 'self-signed' | 'custom'

export interface TlsMaterial {
  readonly mode: 'self-signed' | 'custom'
  readonly cert: Buffer
  readonly key: Buffer
  readonly caCert?: Buffer
  readonly caCertPath?: string
  readonly sans?: readonly string[]
}

export interface ResolveTlsOptions {
  readonly mode: TlsMode
  readonly certFile?: string
  readonly keyFile?: string
  readonly sans?: readonly string[]
  readonly tlsDir?: string
  readonly opensslBin?: string
  readonly now?: () => number
}

interface ServerMeta {
  readonly sans: readonly string[]
  readonly expiresAt: number
}

const CA_DAYS = 3650
const SERVER_DAYS = 365
const RENEW_MARGIN_MS = 14 * 86400 * 1000

export function resolveTlsDir(env: NodeJS.ProcessEnv = process.env): string {
  const dshHome = env.DSH_HOME?.trim()
  const base = dshHome !== undefined && dshHome !== '' ? dshHome : join(homedir(), '.dsh')
  return join(base, 'dsh-remote-tls')
}

function normalizeSans(inputs: readonly string[] | undefined): string[] {
  const ips = new Set<string>(['127.0.0.1', '::1'])
  const dns = new Set<string>(['localhost'])
  for (const raw of inputs ?? []) {
    const trimmed = raw.trim()
    if (trimmed === '') continue
    const unbracketed = trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed
    const zoneAt = unbracketed.indexOf('%')
    const bare = zoneAt === -1 ? unbracketed : unbracketed.slice(0, zoneAt)
    if (bare === '0.0.0.0' || bare === '::') continue
    if (isIP(bare) !== 0) {
      ips.add(bare)
    } else if (/^[A-Za-z0-9.-]+$/.test(bare)) {
      dns.add(bare.toLowerCase())
    }
  }
  const ipEntries = [...ips].sort().map(ip => `IP:${ip}`)
  const dnsEntries = [...dns].sort().map(name => `DNS:${name}`)
  return [...dnsEntries, ...ipEntries]
}

function validatePair(cert: Buffer, key: Buffer, label: string): void {
  if (cert.byteLength === 0) throw new Error(`dsh-remote: ${label} certificate is empty`)
  if (key.byteLength === 0) throw new Error(`dsh-remote: ${label} private key is empty`)
  try {
    tls.createSecureContext({ cert, key })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`dsh-remote: invalid ${label} TLS certificate/key pair: ${message}`)
  }
}

async function readIfExists(filePath: string): Promise<Buffer | undefined> {
  try {
    return await readFile(filePath)
  } catch {
    return undefined
  }
}

async function runOpenSsl(opensslBin: string, args: readonly string[]): Promise<void> {
  try {
    await execFileAsync(opensslBin, [...args], { timeout: 15_000 })
  } catch (error) {
    const err = error as Error & { stderr?: string }
    const stderr = typeof err.stderr === 'string' && err.stderr.trim() !== ''
      ? ` — ${err.stderr.trim()}`
      : ''
    throw new Error(`dsh-remote: openssl failed (${args[0] ?? ''}): ${err.message}${stderr}`)
  }
}

async function ensurePrivatePermissions(filePath: string): Promise<void> {
  try {
    await chmod(filePath, 0o600)
  } catch {
    // Best-effort on filesystems without POSIX mode bits.
  }
}

async function loadCustomTls(certFile: string | undefined, keyFile: string | undefined): Promise<TlsMaterial> {
  const certPath = certFile?.trim() ?? ''
  const keyPath = keyFile?.trim() ?? ''
  if (certPath === '' || keyPath === '') {
    throw new Error('dsh-remote: tlsMode "custom" requires both tlsCert and tlsKey paths')
  }
  let cert: Buffer
  let key: Buffer
  try {
    cert = await readFile(certPath)
  } catch (error) {
    throw new Error(`dsh-remote: failed to read tlsCert "${certPath}": ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    key = await readFile(keyPath)
  } catch (error) {
    throw new Error(`dsh-remote: failed to read tlsKey "${keyPath}": ${error instanceof Error ? error.message : String(error)}`)
  }
  validatePair(cert, key, 'custom')
  return { mode: 'custom', cert, key }
}

async function ensureSelfSignedTls(options: ResolveTlsOptions): Promise<TlsMaterial> {
  const tlsDir = options.tlsDir ?? resolveTlsDir()
  const opensslBin = options.opensslBin ?? 'openssl'
  const now = (options.now ?? (() => Date.now()))()
  const sans = normalizeSans(options.sans)

  await mkdir(tlsDir, { recursive: true, mode: 0o700 })

  const caKeyPath = join(tlsDir, 'ca-key.pem')
  const caCertPath = join(tlsDir, 'ca-cert.pem')
  const caExtPath = join(tlsDir, 'ca-ext.cnf')
  const serverKeyPath = join(tlsDir, 'server-key.pem')
  const serverCsrPath = join(tlsDir, 'server.csr')
  const serverCertPath = join(tlsDir, 'server-cert.pem')
  const serverExtPath = join(tlsDir, 'server-ext.cnf')
  const serverMetaPath = join(tlsDir, 'server-meta.json')

  let caCert = await readIfExists(caCertPath)
  let caKey = await readIfExists(caKeyPath)
  let caRecreated = false
  if (caCert === undefined || caKey === undefined || caCert.byteLength === 0 || caKey.byteLength === 0) {
    caRecreated = true
    await writeFile(caExtPath, [
      '[req]',
      'prompt = no',
      'distinguished_name = dn',
      'x509_extensions = v3_ca',
      '[dn]',
      'CN = dsh-remote Local CA',
      'O = dsh-remote',
      '[v3_ca]',
      'basicConstraints = critical, CA:TRUE',
      'keyUsage = critical, keyCertSign, cRLSign',
      'subjectKeyIdentifier = hash',
      '',
    ].join('\n'), 'utf8')
    try {
      await runOpenSsl(opensslBin, [
        'req', '-x509', '-newkey', 'ec',
        '-pkeyopt', 'ec_paramgen_curve:prime256v1',
        '-nodes',
        '-keyout', caKeyPath,
        '-out', caCertPath,
        '-days', String(CA_DAYS),
        '-config', caExtPath,
        '-extensions', 'v3_ca',
      ])
      await ensurePrivatePermissions(caKeyPath)
    } finally {
      await rm(caExtPath, { force: true }).catch(() => undefined)
    }
    caCert = await readFile(caCertPath)
    caKey = await readFile(caKeyPath)
  }

  let canReuse = false
  if (!caRecreated) {
    const existingCert = await readIfExists(serverCertPath)
    const existingKey = await readIfExists(serverKeyPath)
    const rawMeta = await readIfExists(serverMetaPath)
    if (existingCert !== undefined && existingKey !== undefined && rawMeta !== undefined) {
      try {
        const meta = JSON.parse(rawMeta.toString('utf8')) as Partial<ServerMeta>
        const sameSans = Array.isArray(meta.sans)
          && meta.sans.length === sans.length
          && meta.sans.every((v, i) => v === sans[i])
        const freshEnough = typeof meta.expiresAt === 'number' && meta.expiresAt - now > RENEW_MARGIN_MS
        if (sameSans && freshEnough) {
          validatePair(existingCert, existingKey, 'self-signed')
          canReuse = true
          return {
            mode: 'self-signed',
            cert: existingCert,
            key: existingKey,
            caCert,
            caCertPath,
            sans,
          }
        }
      } catch {
        canReuse = false
      }
    }
  }

  if (!canReuse) {
    const sanLine = sans.join(', ')
    await writeFile(serverExtPath, [
      'basicConstraints = critical, CA:FALSE',
      'keyUsage = critical, digitalSignature, keyEncipherment',
      'extendedKeyUsage = serverAuth',
      'subjectKeyIdentifier = hash',
      'authorityKeyIdentifier = keyid,issuer',
      `subjectAltName = ${sanLine}`,
      '',
    ].join('\n'), 'utf8')
    try {
      await runOpenSsl(opensslBin, [
        'req', '-new', '-newkey', 'ec',
        '-pkeyopt', 'ec_paramgen_curve:prime256v1',
        '-nodes',
        '-keyout', serverKeyPath,
        '-out', serverCsrPath,
        '-subj', '/CN=dsh-remote Server/O=dsh-remote',
      ])
      await ensurePrivatePermissions(serverKeyPath)
      await runOpenSsl(opensslBin, [
        'x509', '-req',
        '-in', serverCsrPath,
        '-CA', caCertPath,
        '-CAkey', caKeyPath,
        '-CAcreateserial',
        '-out', serverCertPath,
        '-days', String(SERVER_DAYS),
        '-sha256',
        '-extfile', serverExtPath,
      ])
    } finally {
      await rm(serverCsrPath, { force: true }).catch(() => undefined)
      await rm(serverExtPath, { force: true }).catch(() => undefined)
    }

    const meta: ServerMeta = {
      sans,
      expiresAt: now + SERVER_DAYS * 86400 * 1000,
    }
    await writeFile(serverMetaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
  }

  const cert = await readFile(serverCertPath)
  const key = await readFile(serverKeyPath)
  validatePair(cert, key, 'self-signed')
  return {
    mode: 'self-signed',
    cert,
    key,
    caCert,
    caCertPath,
    sans,
  }
}

/** Resolve LAN TLS material for the requested mode. Returns `undefined` when `mode === 'off'`. */
export async function resolveTlsMaterial(options: ResolveTlsOptions): Promise<TlsMaterial | undefined> {
  if (options.mode === 'off') return undefined
  if (options.mode === 'custom') return await loadCustomTls(options.certFile, options.keyFile)
  if (options.mode === 'self-signed') return await ensureSelfSignedTls(options)
  throw new Error(`dsh-remote: unsupported tlsMode "${String(options.mode)}"`)
}
