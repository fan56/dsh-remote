import test from 'node:test'
import assert from 'node:assert/strict'
import { X509Certificate } from 'node:crypto'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { resolveTlsMaterial } from '../lib/index.js'

test('resolveTlsMaterial returns undefined when mode is off', async () => {
  assert.equal(await resolveTlsMaterial({ mode: 'off' }), undefined)
})

test('resolveTlsMaterial self-signed generates CA + SAN cert, reuses cache, and re-signs on IP change', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-remote-tls-'))
  try {
    const first = await resolveTlsMaterial({
      mode: 'self-signed',
      tlsDir: dir,
      sans: ['192.168.1.20', '0.0.0.0'],
    })
    assert.ok(first)
    assert.equal(first.mode, 'self-signed')
    assert.ok(first.caCert && first.caCert.byteLength > 0)
    assert.ok(first.sans.includes('IP:192.168.1.20'))
    assert.ok(first.sans.includes('IP:127.0.0.1'))
    assert.ok(first.sans.includes('DNS:localhost'))
    assert.equal(first.sans.includes('IP:0.0.0.0'), false)

    const caKeyMode = (await stat(path.join(dir, 'ca-key.pem'))).mode & 0o777
    const srvKeyMode = (await stat(path.join(dir, 'server-key.pem'))).mode & 0o777
    assert.equal(caKeyMode, 0o600)
    assert.equal(srvKeyMode, 0o600)

    const cert1 = await readFile(path.join(dir, 'server-cert.pem'), 'utf8')

    // Reusing the exact same SAN list keeps the cached cert untouched.
    const second = await resolveTlsMaterial({
      mode: 'self-signed',
      tlsDir: dir,
      sans: ['192.168.1.20'],
    })
    assert.equal(second.cert.toString('utf8'), cert1)

    // Changing the LAN IP triggers automatic re-signing with the same Root CA.
    const third = await resolveTlsMaterial({
      mode: 'self-signed',
      tlsDir: dir,
      sans: ['192.168.1.55'],
    })
    assert.equal(third.caCert.toString('utf8'), first.caCert.toString('utf8'))
    assert.notEqual(third.cert.toString('utf8'), cert1)
    assert.ok(third.sans.includes('IP:192.168.1.55'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('48 self-signed cert writes Tailscale MagicDNS name and tailnet/LAN addresses into SAN', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-remote-tls-ts-'))
  try {
    const first = await resolveTlsMaterial({
      mode: 'self-signed',
      tlsDir: dir,
      sans: ['machine1.tailabcd.ts.net', '100.64.1.2', 'fd7a:115c:a1e0::1', '192.168.1.10'],
    })
    assert.ok(first)
    assert.equal(first.mode, 'self-signed')

    const firstX509 = new X509Certificate(first.cert)
    assert.match(firstX509.subjectAltName, /DNS:machine1\.tailabcd\.ts\.net/)
    assert.match(firstX509.subjectAltName, /IP Address:100\.64\.1\.2/)
    assert.match(firstX509.subjectAltName, /IP Address:FD7A:115C:A1E0:0:0:0:0:1/)
    assert.match(firstX509.subjectAltName, /IP Address:192\.168\.1\.10/)
    assert.match(firstX509.subjectAltName, /DNS:localhost/)
    assert.match(firstX509.subjectAltName, /IP Address:127\.0\.0\.1/)

    const second = await resolveTlsMaterial({
      mode: 'self-signed',
      tlsDir: dir,
      sans: ['machine2.tailabcd.ts.net', '100.64.1.2', 'fd7a:115c:a1e0::1', '192.168.1.10'],
    })
    assert.ok(second)
    assert.equal(second.caCert.toString('utf8'), first.caCert.toString('utf8'))
    assert.notEqual(second.cert.toString('utf8'), first.cert.toString('utf8'))

    const secondX509 = new X509Certificate(second.cert)
    assert.match(secondX509.subjectAltName, /DNS:machine2\.tailabcd\.ts\.net/)
    assert.doesNotMatch(secondX509.subjectAltName, /machine1\.tailabcd\.ts\.net/)
    assert.match(secondX509.subjectAltName, /IP Address:100\.64\.1\.2/)
    assert.match(secondX509.subjectAltName, /IP Address:FD7A:115C:A1E0:0:0:0:0:1/)
    assert.match(secondX509.subjectAltName, /IP Address:192\.168\.1\.10/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('48a normalizeSans keeps a trailing dot on a domain input', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-remote-tls-ts-dot-'))
  try {
    const material = await resolveTlsMaterial({
      mode: 'self-signed',
      tlsDir: dir,
      sans: ['machine1.tailabcd.ts.net.'],
    })
    assert.ok(material)
    assert.ok(material.sans.includes('DNS:machine1.tailabcd.ts.net.'))
    assert.equal(material.sans.includes('DNS:machine1.tailabcd.ts.net'), false)
    assert.match(new X509Certificate(material.cert).subjectAltName, /DNS:machine1\.tailabcd\.ts\.net\./)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('resolveTlsMaterial custom loads valid pair and fails closed on missing/mismatched files', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-remote-tls-custom-'))
  try {
    const gen1 = await resolveTlsMaterial({ mode: 'self-signed', tlsDir: path.join(dir, 'a'), sans: ['127.0.0.1'] })
    const gen2 = await resolveTlsMaterial({ mode: 'self-signed', tlsDir: path.join(dir, 'b'), sans: ['127.0.0.1'] })
    assert.ok(gen1 && gen2)

    const loaded = await resolveTlsMaterial({
      mode: 'custom',
      certFile: path.join(dir, 'a', 'server-cert.pem'),
      keyFile: path.join(dir, 'a', 'server-key.pem'),
    })
    assert.equal(loaded.mode, 'custom')
    assert.equal(loaded.cert.toString('utf8'), gen1.cert.toString('utf8'))

    await assert.rejects(() => resolveTlsMaterial({ mode: 'custom', certFile: '' }), /requires both/)
    await assert.rejects(
      () => resolveTlsMaterial({
        mode: 'custom',
        certFile: path.join(dir, 'a', 'server-cert.pem'),
        keyFile: path.join(dir, 'b', 'server-key.pem'),
      }),
      /invalid custom TLS certificate\/key pair/,
    )
    await assert.rejects(
      () => resolveTlsMaterial({
        mode: 'custom',
        certFile: path.join(dir, 'missing.pem'),
        keyFile: path.join(dir, 'a', 'server-key.pem'),
      }),
      /failed to read tlsCert/,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
