/**
 * Install-hook linker: point every `node_modules/@deepseek-ai/*` entry at the
 * global dsh closure.
 *
 * The contract: ALL `@deepseek-ai/*` resolve to that single closure instance,
 * so there is exactly one `@deepseek-ai/cordis` in the type graph. They stay
 * undeclared in package.json so pnpm/npm never install a second local copy.
 * Bound to `prepare` (never `postinstall`) so published tarballs carry no
 * consumer-side install hook.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)))
if (!existsSync(join(repoRoot, 'src'))) {
  process.exit(0)
}
const initCwd = process.env.INIT_CWD
if (initCwd !== undefined && initCwd !== '') {
  try {
    if (realpathSync(initCwd) !== realpathSync(repoRoot)) process.exit(0)
  } catch {
    process.exit(0)
  }
}
const scopeDir = join(repoRoot, 'node_modules', '@deepseek-ai')

function findDshClosure() {
  const override = process.env.DSH_CLOSURE_DIR
  if (override !== undefined && override !== '') {
    const dir = realpathSync(override)
    if (existsSync(join(dir, 'cordis'))) return dir
    console.warn(`[link-dsh-closure] DSH_CLOSURE_DIR=${override} lacks @deepseek-ai/cordis — ignoring override`)
  }
  try {
    const bin = execFileSync('which', ['dsh'], { encoding: 'utf8' }).trim()
    if (bin !== '') {
      const real = realpathSync(bin)
      const closure = join(dirname(dirname(real)), 'node_modules', '@deepseek-ai')
      if (existsSync(join(closure, 'cordis'))) return closure
    }
  } catch { /* dsh not on PATH */ }
  try {
    const root = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim()
    const nested = join(root, '@deepseek-ai', 'dsh', 'node_modules', '@deepseek-ai')
    if (existsSync(join(nested, 'cordis'))) return nested
    const flat = join(root, '@deepseek-ai')
    if (existsSync(join(flat, 'cordis'))) return flat
  } catch { /* npm unavailable */ }
  return undefined
}

const closure = findDshClosure()
if (closure === undefined) {
  console.warn('[link-dsh-closure] global dsh not found — skipping @deepseek-ai links (dev without dsh)')
  process.exit(0)
}

mkdirSync(scopeDir, { recursive: true })
let linked = 0
for (const name of readdirSync(closure)) {
  const target = join(scopeDir, name)
  const source = join(closure, name)
  try {
    rmSync(target, { recursive: true, force: true })
    symlinkSync(source, target, 'junction')
    linked++
  } catch (error) {
    console.warn(`[link-dsh-closure] failed to link ${name}: ${(error instanceof Error ? error.message : String(error))}`)
  }
}
console.log(`[link-dsh-closure] linked ${linked} @deepseek-ai/* packages from ${closure}`)
