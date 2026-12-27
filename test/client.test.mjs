import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = await readFile(path.join(here, '..', 'src/client.js'), 'utf8')

function makeReact() {
  const stateSlots = []
  const refSlots = []
  let sIdx = 0
  let rIdx = 0
  const pendingEffects = []
  return {
    createElement(type, props, ...children) {
      const flat = children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false)
      const next = { ...(props ?? {}) }
      if (flat.length === 1) next.children = flat[0]
      else if (flat.length > 1) next.children = flat
      return { type, props: next }
    },
    useState(init) {
      const i = sIdx++
      if (stateSlots[i] === undefined) stateSlots[i] = typeof init === 'function' ? init() : init
      return [stateSlots[i], (next) => { stateSlots[i] = typeof next === 'function' ? next(stateSlots[i]) : next }]
    },
    useRef(init) {
      const i = rIdx++
      if (refSlots[i] === undefined) refSlots[i] = { current: init }
      return refSlots[i]
    },
    useEffect(fn) {
      pendingEffects.push(fn)
    },
    render(el) {
      sIdx = 0
      rIdx = 0
      const expand = (node) => {
        if (node === null || node === undefined || typeof node !== 'object') return node
        if (Array.isArray(node)) return node.map(expand)
        if (typeof node.type === 'function') {
          return expand(node.type(node.props ?? {}))
        }
        const children = node.props?.children
        if (children === undefined) return node
        return { ...node, props: { ...node.props, children: expand(children) } }
      }
      const tree = expand(el)
      return tree
    },
    flushEffects() {
      while (pendingEffects.length > 0) {
        const fn = pendingEffects.shift()
        fn()
      }
    },
  }
}

function collectElements(node, predicate, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) collectElements(item, predicate, out)
    return out
  }
  if (predicate(node)) out.push(node)
  if (node.props?.children !== undefined) collectElements(node.props.children, predicate, out)
  return out
}

function loadClientModule(react) {
  let loaded = null
  const sandbox = {
    globalThis: null,
    document: {
      head: { append(el) { sandbox._styles.push(el) } },
      createElement() { return { dataset: {}, textContent: '', remove() {} } },
    },
    navigator: { clipboard: { writeText: async () => {} } },
    URL,
    Date,
    Set,
    Object,
    Array,
    Promise,
    Error,
    Number,
    String,
    _styles: [],
  }
  sandbox.globalThis = sandbox
  sandbox.__ModuleLoader__ = {
    load(spec) { loaded = spec },
  }
  vm.runInNewContext(source, sandbox, { filename: 'src/client.js' })
  assert.ok(loaded, 'client.js must call __ModuleLoader__.load')
  assert.equal(loaded.id, '@aiwayds/dsh-remote')
  const mod = loaded.factory((id) => {
    if (id === 'react') return react
    throw new Error(`unexpected require(${id})`)
  })
  return { mod, sandbox }
}

test('client.js source hygiene and CSS contract', () => {
  assert.doesNotMatch(source, /^\s*(import|export)\s/m)
  assert.doesNotMatch(source, /@deepseek-ai\/dsh-client-ui-primitives/)
  assert.match(source, /rm-page-standalone\{[^}]*flex:1 1 0%[^}]*min-height:0[^}]*overflow-y:auto/)
  assert.match(source, /\.rm-page-standalone > \*\{flex-shrink:0\}/)
  assert.match(source, /body\[data-ds-dark-theme\] \.rm-page/)
  assert.match(source, /@container panel \(max-width:900px\)/)
  assert.match(source, /@container panel \(max-width:680px\)/)
  assert.match(source, /@container topbar \(max-width:560px\)/)
  assert.match(source, /prefers-reduced-motion:reduce/)
})

test('apply() registers 3 effects, shares RowPage across row & main, toggles sidebar, and renders switches + QR SVG', async () => {
  const react = makeReact()
  const { mod, sandbox } = loadClientModule(react)
  assert.deepEqual([...mod.inject], ['slots', 'locale', 'connection'])

  let effectCount = 0
  let dicts = null
  const slotRegistrations = []
  let formSnap = { revision: 1, value: { navbarEntry: 'auto', enabled: true, host: 'auto', port: 3890 } }
  const formListeners = new Set()
  const formSource = {
    getSnapshot: () => formSnap,
    subscribe: (fn) => { formListeners.add(fn); return () => formListeners.delete(fn) },
    mutate: async () => true,
  }
  const sidebarDisposers = []

  const ctx = {
    locale: {
      register(_ns, map) { dicts = map; return () => {} },
      bind() { return (key) => dicts?.zh?.[key] ?? key },
    },
    connection: {
      rpc: {
        async call(channel, method) {
          assert.equal(channel, '/api')
          if (method === 'dsh-remote/status') {
            return {
              ok: true,
              value: {
                version: '0.1.0',
                state: 'running',
                enabled: true,
                configuredMode: 'auto',
                upstreamMode: 'managed-web',
                upstreamProfile: 'web',
                origin: 'http://192.168.1.25:3890',
                port: 3890,
                tokenLoginUrl: 'http://192.168.1.25:3890/?remote_token=secret123',
                tokenQr: { size: 21, quietZone: 2, viewBoxSize: 25, path: 'M2 2h7v1h-7z' },
                qrTicket: {
                  id: 't1',
                  createdAt: Date.now(),
                  expiresAt: Date.now() + 120000,
                  url: 'http://192.168.1.25:3890/_remote_auth/qr#abc',
                  qr: { size: 21, quietZone: 2, viewBoxSize: 25, path: 'M2 2h7v1h-7z' },
                },
                devices: [],
                interfaces: [{ name: 'en0', address: '192.168.1.25', kind: 'lan' }],
                candidateUrls: ['http://192.168.1.25:3890'],
                singleWriterNote: true,
              },
            }
          }
          return { ok: true, value: {} }
        },
      },
    },
    get(key) {
      if (key === 'configForms') return { get: (id) => (id === 'dsh-remote' ? formSource : undefined) }
      return undefined
    },
    effect(fn) {
      effectCount++
      return fn()
    },
    slots: {
      inject(_name, factory) {
        const d = factory()
        if (_name === 'sidebar.panellist') {
          let disposed = false
          const wrap = () => { disposed = true; sidebarDisposers.push(true); d?.() }
          wrap._disposed = () => disposed
          return wrap
        }
        return d
      },
      register(meta, component) {
        slotRegistrations.push({ meta, component })
        return () => {}
      },
    },
  }

  mod.apply(ctx)
  assert.equal(effectCount, 3)
  assert.equal(sandbox._styles.length, 1)
  assert.equal(sandbox._styles[0].dataset.plugin, '@aiwayds/dsh-remote')

  const rowReg = slotRegistrations.find(r => r.meta.name === 'plugins.row.config')
  const bundleReg = slotRegistrations.find(r => r.meta.name === 'plugins.bundle.config')
  const mainReg = slotRegistrations.find(r => r.meta.name === 'main')
  const sidebarReg = slotRegistrations.find(r => r.meta.name === 'sidebar.panellist')
  assert.ok(rowReg && bundleReg && mainReg && sidebarReg)
  assert.equal(rowReg.component, mainReg.component)
  assert.equal(bundleReg.component, rowReg.component)
  assert.equal(rowReg.meta.key, '@aiwayds/dsh-remote#dsh-remote')
  assert.equal(bundleReg.meta.key, '@aiwayds/dsh-remote')
  assert.equal(bundleReg.meta.locale, 'dsh-remote')
  assert.equal(mainReg.meta.key, 'dsh-remote')
  assert.equal(rowReg.meta.inject().standalone, undefined)
  assert.equal(bundleReg.meta.inject().standalone, undefined)
  assert.ok(bundleReg.meta.inject().formSource)
  assert.equal(typeof bundleReg.meta.inject().formSource.getSnapshot, 'function')
  assert.equal(typeof bundleReg.meta.inject().formSource.subscribe, 'function')
  assert.equal(typeof bundleReg.meta.inject().formSource.mutate, 'function')
  assert.equal(mainReg.meta.inject().standalone, true)

  // Every config key has non-empty label & explanation in both zh and en.
  const keys = [
    'enabled', 'host', 'port', 'cookieMaxAgeDays', 'qrTicketTtlMs', 'printStartupQr', 'navbarEntry', 'tlsMode',
    'upstreamMode', 'upstreamProfile', 'dshBin', 'tlsCert', 'tlsKey',
  ]
  for (const key of keys) {
    assert.ok(dicts.zh[key]?.length > 0, `zh missing ${key}`)
    assert.ok(dicts.zh[`explain_${key}`]?.length > 0, `zh missing explain_${key}`)
    assert.ok(dicts.en[key]?.length > 0, `en missing ${key}`)
    assert.ok(dicts.en[`explain_${key}`]?.length > 0, `en missing explain_${key}`)
  }

  // Sidebar hides dynamically when navbarEntry becomes 'hide'.
  formSnap = { revision: 2, value: { navbarEntry: 'hide' } }
  for (const fn of formListeners) fn()
  assert.ok(sidebarDisposers.length >= 1)

  // summary view returns a plain string without hooks.
  assert.equal(typeof rowReg.component({ view: 'summary', status: { state: 'running', origin: 'http://192.168.1.25:3890', devices: [] } }), 'string')
  assert.equal(typeof rowReg.component({ view: 'summary', status: null }), 'string')

  // Degraded render with missing props never throws.
  const degraded = react.render(react.createElement(rowReg.component, {}))
  assert.ok(degraded)

  // Main render loads status, renders button[role=switch] and inline SVG QR code.
  const mainProps = mainReg.meta.inject()
  react.render(react.createElement(mainReg.component, mainProps))
  react.flushEffects()
  await new Promise(resolve => setTimeout(resolve, 20))
  const tree = react.render(react.createElement(mainReg.component, mainProps))
  const switches = collectElements(tree, el => el.type === 'button' && el.props?.role === 'switch')
  assert.ok(switches.length >= 1)
  assert.equal(typeof switches[0].props['aria-checked'], 'boolean')
  assert.match(String(switches[0].props.children), /^(开|关|On|Off)$/)
  const qrSvgs = collectElements(tree, el => el.type === 'svg' && el.props?.className === 'rm-qr-svg')
  assert.equal(qrSvgs.length, 1)
})

test('plugins.bundle.config renders non-standalone cleanly when props.form is undefined and uses props.formSource', async () => {
  const react = makeReact()
  const { mod } = loadClientModule(react)
  const slotRegistrations = []
  let dicts = null
  const formSnap = {
    revision: 3,
    value: { navbarEntry: 'auto', enabled: true, host: '0.0.0.0', port: 4444, tlsMode: 'self-signed' },
  }
  const mutated = []
  const formSource = {
    getSnapshot: () => formSnap,
    subscribe: () => () => {},
    mutate: async (ops, rev) => { mutated.push({ ops, rev }); return true },
  }
  let effectCount = 0

  mod.apply({
    locale: {
      register(_ns, map) { dicts = map; return () => {} },
      bind() { return (key) => dicts?.zh?.[key] ?? key },
    },
    connection: {
      rpc: {
        async call() {
          return {
            ok: true,
            value: {
              version: '0.1.0',
              state: 'running',
              enabled: true,
              configuredMode: 'auto',
              upstreamMode: 'in-process',
              origin: 'https://192.168.1.25:4444',
              protocol: 'https:',
              port: 4444,
              devices: [],
              interfaces: [],
              candidateUrls: [],
            },
          }
        },
      },
    },
    get(key) {
      if (key === 'configForms') return { get: (id) => (id === 'dsh-remote' ? formSource : undefined) }
      return undefined
    },
    effect(fn) {
      effectCount++
      return fn()
    },
    slots: {
      inject(_name, factory) { return factory() },
      register(meta, component) {
        slotRegistrations.push({ meta, component })
        return () => {}
      },
    },
  })

  assert.equal(effectCount, 3)
  const bundleReg = slotRegistrations.find(r => r.meta.name === 'plugins.bundle.config')
  const rowReg = slotRegistrations.find(r => r.meta.name === 'plugins.row.config')
  assert.ok(bundleReg)
  assert.equal(bundleReg.meta.key, '@aiwayds/dsh-remote')
  assert.equal(bundleReg.component, rowReg.component)

  const injected = bundleReg.meta.inject()
  assert.equal(injected.standalone, undefined)
  assert.equal(injected.form, undefined)
  assert.ok(injected.formSource)

  // Explicitly pass form: undefined to match DSH 0.4.0-rc.1 plugins.bundle.config.
  const bundleProps = { ...injected, form: undefined }
  react.render(react.createElement(bundleReg.component, bundleProps))
  react.flushEffects()
  await new Promise(resolve => setTimeout(resolve, 20))
  let tree = react.render(react.createElement(bundleReg.component, bundleProps))

  // Non-standalone root (no nested scroll class) and no duplicate page title.
  assert.equal(tree.props.className, 'rm-page rm-row')
  assert.doesNotMatch(tree.props.className, /rm-page-standalone/)
  const titles = collectElements(tree, el => el.type === 'h1' && el.props?.className === 'rm-title')
  assert.equal(titles.length, 0)

  // Switch to settings tab and verify formSource drives fields without fallback notice.
  const tabs = collectElements(tree, el => el.type === 'button' && el.props?.role === 'tab')
  const settingsTab = tabs.find(el => el.props.children === dicts.zh.tabSettings)
  assert.ok(settingsTab)
  settingsTab.props.onClick()
  tree = react.render(react.createElement(bundleReg.component, bundleProps))
  const unavailableNotices = collectElements(tree, el => el.props?.className === 'rm-notice' && el.props?.children === dicts.zh.formUnavailable)
  assert.equal(unavailableNotices.length, 0)

  const portInputs = collectElements(tree, el => el.type === 'input' && el.props?.type === 'number' && el.props?.defaultValue === '4444')
  assert.equal(portInputs.length, 1)
  portInputs[0].props.onBlur({ target: { value: '5555' } })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(mutated.length, 1)
  assert.deepEqual(JSON.parse(JSON.stringify(mutated[0])), { ops: [{ op: 'set', path: ['port'], value: 5555 }], rev: 3 })
})
