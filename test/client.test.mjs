import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  IDENTITY_KEYS as CONFIG_IDENTITY_KEYS,
  VOLATILE_KEYS as CONFIG_VOLATILE_KEYS,
} from '../lib/index.js'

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

function loadClientModule(react, opts = {}) {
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
  if (opts.testHook !== false) sandbox.__DSH_REMOTE_CLIENT_TEST__ = true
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
                tailscaleMode: false,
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
    'tailscale', 'tailscaleHost',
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
  assert.equal(typeof rowReg.component({ view: 'summary', status: { state: 'running', origin: 'http://192.168.1.25:3890', devices: [], tailscaleMode: false } }), 'string')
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
              tailscaleMode: false,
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

function clientKeyList(name) {
  const m = source.match(new RegExp('var ' + name + ' = \\[([\\s\\S]*?)\\]'))
  assert.ok(m, `${name} not found in client.js`)
  return [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1])
}

function makeSettingsPanel({ formValue = {}, statusExtra = {} } = {}) {
  const react = makeReact()
  const { mod } = loadClientModule(react)
  let dicts = null
  const formSnap = {
    revision: 7,
    value: { navbarEntry: 'auto', enabled: true, host: 'auto', port: 3890, tlsMode: 'self-signed', ...formValue },
  }
  const mutated = []
  const formSource = {
    getSnapshot: () => formSnap,
    subscribe: () => () => {},
    mutate: async (ops, rev) => { mutated.push({ ops, rev }); return true },
  }
  const slotRegistrations = []
  mod.apply({
    locale: {
      register(_ns, map) { dicts = map; return () => {} },
      bind() { return (key) => dicts?.zh?.[key] ?? key },
    },
    connection: {
      rpc: {
        async call(channel, method) {
          if (method === 'dsh-remote/status') {
            return {
              ok: true,
              value: {
                version: '0.2.0',
                state: 'running',
                enabled: true,
                port: 3890,
                tailscaleMode: false,
                devices: [],
                interfaces: [],
                candidateUrls: [],
                ...statusExtra,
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
    effect(fn) { return fn() },
    slots: {
      inject(_name, factory) { return factory() },
      register(meta, component) {
        slotRegistrations.push({ meta, component })
        return () => {}
      },
    },
  })
  const bundleReg = slotRegistrations.find(r => r.meta.name === 'plugins.bundle.config')
  const props = { ...bundleReg.meta.inject(), form: undefined }
  const render = () => react.render(react.createElement(bundleReg.component, props))
  const openSettings = async () => {
    render()
    react.flushEffects()
    await new Promise(r => setTimeout(r, 20))
    let tree = render()
    const tabs = collectElements(tree, el => el.type === 'button' && el.props?.role === 'tab')
    const settingsTab = tabs.find(el => el.props.children === dicts.zh.tabSettings)
    assert.ok(settingsTab)
    settingsTab.props.onClick()
    tree = render()
    return tree
  }
  return { react, mod, dicts, mutated, formSource, render, openSettings }
}

function fieldRow(tree, title) {
  const rows = collectElements(tree, el => el.props?.className === 'rm-field-row')
  const row = rows.find(r => collectElements(r, el => el.props?.children === title).length > 0)
  assert.ok(row, `field row missing: ${title}`)
  return row
}

function hasExactText(tree, text) {
  return collectElements(tree, el => el.props?.children === text).length > 0
}

function tsPlan(overrides = {}) {
  return {
    kind: 'tailscale',
    bindPolicy: 'ipv4-only',
    advertisedHost: 'machine1.tailabcd.ts.net',
    advertisedKind: 'tailscale',
    tailscaleName: 'machine1.tailabcd.ts.net',
    nameSource: 'detected',
    manualHostState: 'unset',
    manualHostIssue: undefined,
    lanPrimary: '192.168.1.25',
    candidateHosts: ['machine1.tailabcd.ts.net'],
    ipv6Uncovered: false,
    warning: undefined,
    stale: false,
    fallbackReason: undefined,
    fallbackDetail: undefined,
    ...overrides,
  }
}

test('70. client.js VOLATILE_KEYS and IDENTITY_KEYS match src/config.ts exports including order', () => {
  assert.deepEqual(clientKeyList('VOLATILE_KEYS'), [...CONFIG_VOLATILE_KEYS])
  assert.deepEqual(clientKeyList('IDENTITY_KEYS'), [...CONFIG_IDENTITY_KEYS])
})

test('71. every new tailscale dictionary key exists and is non-empty in zh and en', () => {
  const { dicts } = makeSettingsPanel()
  const labeled = ['tailscale', 'tailscaleHost']
  for (const key of labeled) {
    for (const lang of ['zh', 'en']) {
      assert.ok(dicts[lang][key]?.length > 0, `${lang} missing ${key}`)
      assert.ok(dicts[lang][`explain_${key}`]?.length > 0, `${lang} missing explain_${key}`)
    }
  }
  const extra = [
    'tailscaleHostAuto', 'hostIgnoredByTailscale',
    'tsExposureIpv4', 'tsExposureDual', 'tsTlsOffWarning', 'tsIpv6Uncovered', 'tsUnverified',
    'tsInvalidHost', 'tsMismatch', 'tsStale', 'tsFallback', 'tsActiveName',
    'tsSourceDetected', 'tsSourceManual', 'tsUnknown', 'tsHostInvalid',
    'tsReason_cli-not-found', 'tsReason_cli-unsupported', 'tsReason_permission-denied',
    'tsReason_timeout', 'tsReason_not-running', 'tsReason_magicdns-off',
    'tsReason_dnsname-missing', 'tsReason_dnsname-invalid', 'tsReason_suffix-mismatch',
    'tsReason_no-ipv4', 'tsReason_address-gone', 'tsReason_bind-mismatch',
  ]
  for (const key of extra) {
    assert.ok(dicts.zh[key]?.length > 0, `zh missing ${key}`)
    assert.ok(dicts.en[key]?.length > 0, `en missing ${key}`)
  }
})

test('72. tailscale switch renders and toggling writes volatile key tailscale', async () => {
  const { dicts, mutated, openSettings } = makeSettingsPanel()
  const tree = await openSettings()
  const row = fieldRow(tree, dicts.zh.tailscale)
  const sw = collectElements(row, el => el.type === 'button' && el.props?.role === 'switch')[0]
  assert.ok(sw)
  assert.equal(sw.props['aria-checked'], false)
  sw.props.onClick()
  await new Promise(r => setTimeout(r, 10))
  assert.equal(mutated.length, 1)
  assert.deepEqual(JSON.parse(JSON.stringify(mutated[0].ops)), [{ op: 'set', path: ['tailscale'], value: true }])
})

test('73. tailscaleHost validates input, rejects invalid values without writing, and writes normalized values', async () => {
  const { dicts, mutated, render, openSettings } = makeSettingsPanel({ formValue: { tailscale: true } })
  let tree = await openSettings()
  const badValues = [
    'https://machine1.tailabcd.ts.net',
    'machine1.tailabcd.ts.net:443',
    'bad host name',
    '203.0.113.10',
    'a'.repeat(64) + '.tailabcd.ts.net',
    'machine1..tailabcd.ts.net',
  ]
  for (const bad of badValues) {
    const row = fieldRow(tree, dicts.zh.tailscaleHost)
    const input = collectElements(row, el => el.type === 'input')[0]
    assert.ok(input)
    input.props.onBlur({ target: { value: bad } })
    await new Promise(r => setTimeout(r, 5))
    assert.equal(mutated.length, 0, `must not write invalid value: ${bad}`)
    tree = render()
    const alerts = collectElements(tree, el => el.props?.role === 'alert' && hasExactText(el, dicts.zh.tsHostInvalid))
    assert.ok(alerts.length >= 1, `tsHostInvalid alert missing for ${bad}`)
  }

  // Input without trailing-dot normalization should not appear as saved.
  const row = fieldRow(tree, dicts.zh.tailscaleHost)
  const input = collectElements(row, el => el.type === 'input')[0]
  input.props.onBlur({ target: { value: ' Machine1.tailabcd.ts.net. ' } })
  await new Promise(r => setTimeout(r, 10))
  assert.equal(mutated.length, 1)
  assert.deepEqual(JSON.parse(JSON.stringify(mutated[0].ops)), [{ op: 'set', path: ['tailscaleHost'], value: 'machine1.tailabcd.ts.net' }])
  tree = render()
  const alertsAfter = collectElements(tree, el => el.props?.role === 'alert' && hasExactText(el, dicts.zh.tsHostInvalid))
  assert.equal(alertsAfter.length, 0)

  const input2 = collectElements(fieldRow(tree, dicts.zh.tailscaleHost), el => el.type === 'input')[0]
  input2.props.onBlur({ target: { value: '   ' } })
  await new Promise(r => setTimeout(r, 10))
  assert.equal(mutated.length, 2)
  assert.deepEqual(JSON.parse(JSON.stringify(mutated[1].ops)), [{ op: 'set', path: ['tailscaleHost'], value: '' }])

  // Pure validator access.
  assert.equal(typeof makeSettingsPanel().mod.isValidTailscaleHost, 'function')
})

test('73a. host control is disabled with notice in Tailscale mode and restored when off', async () => {
  const on = makeSettingsPanel({
    formValue: { tailscale: true },
    statusExtra: { tailscaleMode: true, tailscalePlan: tsPlan(), tailscale: { kind: 'ok', facts: { selfDnsName: 'machine1.tailabcd.ts.net', ipv4: '100.64.0.1' }, probedAt: 1 } },
  })
  let tree = await on.openSettings()
  const hostRow = fieldRow(tree, on.dicts.zh.host)
  const hostSelect = collectElements(hostRow, el => el.type === 'select')[0]
  const hostInput = collectElements(hostRow, el => el.type === 'input')[0]
  assert.equal(hostSelect.props.disabled, true)
  assert.equal(hostInput.props.disabled, true)
  assert.ok(hasExactText(tree, on.dicts.zh.hostIgnoredByTailscale))

  const off = makeSettingsPanel({ formValue: { tailscale: false, host: 'auto' } })
  tree = await off.openSettings()
  const hostRowOff = fieldRow(tree, off.dicts.zh.host)
  const hostSelectOff = collectElements(hostRowOff, el => el.type === 'select')[0]
  const hostInputOff = collectElements(hostRowOff, el => el.type === 'input')[0]
  assert.notEqual(hostSelectOff.props.disabled, true)
  assert.notEqual(hostInputOff.props.disabled, true)
  assert.equal(hasExactText(tree, off.dicts.zh.hostIgnoredByTailscale), false)
})

test('73b. exposure and TLS-off notices follow bindPolicy and tlsMode', async () => {
  const base = { formValue: { tailscale: true, tlsMode: 'self-signed' }, statusExtra: { tailscaleMode: true, tailscalePlan: tsPlan({ bindPolicy: 'ipv4-only' }), tailscale: { kind: 'ok', facts: {} } } }

  const a = makeSettingsPanel(base)
  let tree = await a.openSettings()
  assert.ok(hasExactText(tree, a.dicts.zh.tsExposureIpv4))
  assert.equal(hasExactText(tree, a.dicts.zh.tsExposureDual), false)
  const alertEl = collectElements(tree, el => el.props?.children === a.dicts.zh.tsExposureIpv4)[0]
  assert.equal(alertEl.props.role, 'alert')

  const b = makeSettingsPanel({ ...base, statusExtra: { ...base.statusExtra, tailscalePlan: tsPlan({ bindPolicy: 'dual-stack' }) } })
  tree = await b.openSettings()
  assert.ok(hasExactText(tree, b.dicts.zh.tsExposureDual))
  assert.equal(hasExactText(tree, b.dicts.zh.tsExposureIpv4), false)

  const c = makeSettingsPanel({ formValue: { tailscale: false } })
  tree = await c.openSettings()
  assert.equal(hasExactText(tree, c.dicts.zh.tsExposureIpv4), false)
  assert.equal(hasExactText(tree, c.dicts.zh.tsExposureDual), false)

  const d = makeSettingsPanel({ ...base, formValue: { tailscale: true, tlsMode: 'off' } })
  tree = await d.openSettings()
  assert.ok(hasExactText(tree, d.dicts.zh.tsTlsOffWarning))

  const e = makeSettingsPanel({ ...base, formValue: { tailscale: true, tlsMode: 'self-signed' } })
  tree = await e.openSettings()
  assert.equal(hasExactText(tree, e.dicts.zh.tsTlsOffWarning), false)
})

test('73c. fallback, unverified, stale, ipv6-uncovered and active-name notices render', async () => {
  const facts = { selfDnsName: 'machine1.tailabcd.ts.net', ipv4: '100.64.0.1' }

  const fb = makeSettingsPanel({
    formValue: { tailscale: true },
    statusExtra: {
      tailscaleMode: true,
      tailscalePlan: tsPlan({ kind: 'lan-fallback', bindPolicy: undefined, fallbackReason: 'cli-not-found' }),
      tailscale: { kind: 'unavailable', reason: 'cli-not-found', detail: 'x', probedAt: 1 },
    },
  })
  let tree = await fb.openSettings()
  const fbText = fb.dicts.zh.tsFallback.replace('{reason}', fb.dicts.zh['tsReason_cli-not-found'])
  assert.ok(hasExactText(tree, fbText))

  const un = makeSettingsPanel({
    formValue: { tailscale: true },
    statusExtra: {
      tailscaleMode: true,
      tailscalePlan: tsPlan({ manualHostState: 'unverified', advertisedHost: '192.168.1.25', tailscaleName: 'machine1.tailabcd.ts.net' }),
      tailscale: { kind: 'ok', facts, probedAt: 1 },
    },
  })
  tree = await un.openSettings()
  const unText = un.dicts.zh.tsUnverified.replace('{detected}', facts.selfDnsName).replace('{active}', '192.168.1.25')
  assert.ok(hasExactText(tree, unText))

  const stale = makeSettingsPanel({
    formValue: { tailscale: true },
    statusExtra: {
      tailscaleMode: true,
      tailscalePlan: tsPlan({ stale: true }),
      tailscale: { kind: 'ok', facts, probedAt: 1 },
    },
  })
  tree = await stale.openSettings()
  assert.ok(hasExactText(tree, stale.dicts.zh.tsStale))

  const v6 = makeSettingsPanel({
    formValue: { tailscale: true },
    statusExtra: {
      tailscaleMode: true,
      tailscalePlan: tsPlan({ kind: 'tailscale', ipv6Uncovered: true }),
      tailscale: { kind: 'ok', facts, probedAt: 1 },
    },
  })
  tree = await v6.openSettings()
  const v6Text = v6.dicts.zh.tsIpv6Uncovered.replace('{name}', 'machine1.tailabcd.ts.net').replace('{ipv4}', '100.64.0.1')
  assert.ok(hasExactText(tree, v6Text))
  const activeText = v6.dicts.zh.tsActiveName
    .replace('{name}', 'machine1.tailabcd.ts.net')
    .replace('{source}', v6.dicts.zh.tsSourceDetected)
  assert.ok(hasExactText(tree, activeText))
  const statusEl = collectElements(tree, el => el.props?.children === activeText)[0]
  assert.equal(statusEl.props.role, 'status')
})

function textOf(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'object' && node.props && node.props.children !== undefined) return textOf(node.props.children)
  return ''
}

function makeConnPanel({ statusExtra = {}, lang = 'zh', onAction, formValue = {} } = {}) {
  const react = makeReact()
  const { mod } = loadClientModule(react)
  let dicts = null
  const formSnap = { revision: 1, value: { navbarEntry: 'auto', enabled: true, host: 'auto', port: 3890, ...formValue } }
  const formSource = {
    getSnapshot: () => formSnap,
    subscribe: () => () => {},
    mutate: async () => true,
  }
  const slotRegistrations = []
  mod.apply({
    locale: {
      register(_ns, map) { dicts = map; return () => {} },
      bind() { return (key) => dicts?.[lang]?.[key] ?? key },
    },
    connection: {
      rpc: {
        async call(channel, method, payload) {
          assert.equal(channel, '/api')
          if (method === 'dsh-remote/status') {
            return {
              ok: true,
              value: {
                version: '0.2.0',
                state: 'running',
                enabled: true,
                port: 3890,
                tailscaleMode: false,
                devices: [],
                interfaces: [],
                candidateUrls: [],
                ...statusExtra,
              },
            }
          }
          if (onAction) return onAction(method, payload)
          return { ok: true, value: {} }
        },
      },
    },
    get(key) {
      if (key === 'configForms') return { get: (id) => (id === 'dsh-remote' ? formSource : undefined) }
      return undefined
    },
    effect(fn) { return fn() },
    slots: {
      inject(_name, factory) { return factory() },
      register(meta, component) {
        slotRegistrations.push({ meta, component })
        return () => {}
      },
    },
  })
  const bundleReg = slotRegistrations.find(r => r.meta.name === 'plugins.bundle.config')
  const props = { ...bundleReg.meta.inject(), form: undefined }
  const render = () => react.render(react.createElement(bundleReg.component, props))
  const openConn = async () => {
    render()
    react.flushEffects()
    await new Promise(r => setTimeout(r, 20))
    return render()
  }
  return { react, mod, dicts, render, openConn }
}

test('74. unreachable Tailscale status shows alert, candidates, hides login/QR areas, and shows ipv6 and no-candidates notices', async () => {
  const candidates = ['http://192.168.1.25:3890', 'http://192.168.1.26:3890']
  const facts = { selfDnsName: 'machine1.tailabcd.ts.net', ipv4: '100.64.0.1' }
  const statusExtra = {
    tailscaleMode: true,
    origin: 'https://machine1.tailabcd.ts.net:3890',
    tokenLoginUrl: 'https://machine1.tailabcd.ts.net:3890/?remote_token=secret123',
    tokenQr: { size: 21, quietZone: 2, viewBoxSize: 25, path: 'M2 2h7v1h-7z' },
    qrTicket: {
      id: 't1',
      createdAt: 1,
      expiresAt: Date.now() + 120000,
      url: 'https://machine1.tailabcd.ts.net:3890/_remote_auth/qr#abc',
      qr: { size: 21, quietZone: 2, viewBoxSize: 25, path: 'M2 2h7v1h-7z' },
    },
    candidateUrls: candidates,
    advertisedReachable: false,
    unreachableReason: 'address-gone',
    ipv6Uncovered: true,
    caCertUrl: 'https://192.168.1.25:3890/_remote_auth/ca.crt',
    tailscalePlan: tsPlan({ advertisedHost: 'machine1.tailabcd.ts.net', tailscaleName: 'machine1.tailabcd.ts.net' }),
    tailscale: { kind: 'ok', facts, probedAt: 1 },
  }

  const panel = makeConnPanel({ statusExtra })
  const d = panel.dicts.zh
  let tree = await panel.openConn()

  const alertText = d.tsUnreachable
    .replace('{host}', 'machine1.tailabcd.ts.net')
    .replace('{reason}', d['tsReason_address-gone'])
  const alertEl = collectElements(tree, el => el.props?.role === 'alert' && textOf(el) === alertText)[0]
  assert.ok(alertEl, 'unreachable alert missing')
  for (const u of candidates) {
    const buttons = collectElements(tree, el => el.type === 'button' && el.props?.children === u)
    assert.ok(buttons.length >= 1, `candidate copy button missing: ${u}`)
  }
  assert.equal(hasExactText(tree, d.tokenUrlLabel), false)
  assert.equal(hasExactText(tree, d.cardQr), false)
  assert.equal(hasExactText(tree, d.qrModeTicket), false)
  assert.equal(hasExactText(tree, d.qrModeToken), false)
  assert.equal(collectElements(tree, el => el.type === 'svg' && el.props?.className === 'rm-qr-svg').length, 0)
  assert.ok(hasExactText(tree, statusExtra.caCertUrl), 'CA cert row must remain visible')

  const ipv6Text = d.tsIpv6Uncovered
    .replace('{name}', 'machine1.tailabcd.ts.net')
    .replace('{ipv4}', '100.64.0.1')
  assert.ok(hasExactText(tree, ipv6Text), 'ipv6 uncovered notice missing')

  const empty = makeConnPanel({
    statusExtra: { ...statusExtra, candidateUrls: [] },
  })
  tree = await empty.openConn()
  assert.ok(hasExactText(tree, empty.dicts.zh.tsNoCandidates), 'no-candidates notice missing')
  assert.equal(hasExactText(tree, empty.dicts.zh.cardQr), false)
})

test('75. Tailscale active mode shows Tailscale labels, LAN row, active status, fallback, and QR RPC rejection', async () => {
  const facts = { selfDnsName: 'machine1.tailabcd.ts.net', ipv4: '100.64.0.1' }
  const baseStatus = {
    tailscaleMode: true,
    origin: 'https://machine1.tailabcd.ts.net:3890',
    lanOrigin: 'https://192.168.1.25:3890',
    tokenLoginUrl: 'https://machine1.tailabcd.ts.net:3890/?remote_token=secret123',
    advertisedReachable: true,
    tailscalePlan: tsPlan({
      kind: 'tailscale',
      advertisedHost: 'machine1.tailabcd.ts.net',
      tailscaleName: 'machine1.tailabcd.ts.net',
      nameSource: 'manual',
    }),
    tailscale: { kind: 'ok', facts, probedAt: 1 },
  }

  const active = makeConnPanel({ statusExtra: baseStatus })
  const d = active.dicts.zh
  let tree = await active.openConn()
  assert.ok(hasExactText(tree, d.accessUrlTsLabel), 'Tailscale access label missing')
  assert.ok(hasExactText(tree, d.lanUrlLabel), 'LAN label missing')
  assert.ok(hasExactText(tree, baseStatus.lanOrigin), 'LAN origin missing')
  const copyButtons = collectElements(tree, el => el.type === 'button' && el.props?.children === d.copyUrl)
  assert.equal(copyButtons.length, 2)
  const activeText = d.tsActiveName
    .replace('{name}', 'machine1.tailabcd.ts.net')
    .replace('{source}', d.tsSourceManual)
  const statusEl = collectElements(tree, el => el.props?.role === 'status' && textOf(el) === activeText)[0]
  assert.ok(statusEl, 'Tailscale active status row missing')

  const detected = makeConnPanel({
    statusExtra: {
      ...baseStatus,
      tailscalePlan: tsPlan({ kind: 'tailscale', tailscaleName: 'machine1.tailabcd.ts.net', nameSource: 'detected' }),
    },
  })
  tree = await detected.openConn()
  const detectedText = detected.dicts.zh.tsActiveName
    .replace('{name}', 'machine1.tailabcd.ts.net')
    .replace('{source}', detected.dicts.zh.tsSourceDetected)
  assert.ok(hasExactText(tree, detectedText), 'detected source row missing')

  const fallback = makeConnPanel({
    statusExtra: {
      tailscaleMode: true,
      origin: 'https://192.168.1.25:3890',
      advertisedReachable: true,
      tailscalePlan: tsPlan({ kind: 'lan-fallback', bindPolicy: undefined, fallbackReason: 'cli-not-found' }),
      tailscale: { kind: 'unavailable', reason: 'cli-not-found', detail: 'x', probedAt: 1 },
    },
  })
  tree = await fallback.openConn()
  const fallbackText = fallback.dicts.zh.tsFallback.replace('{reason}', fallback.dicts.zh['tsReason_cli-not-found'])
  const fallbackEl = collectElements(tree, el => el.props?.role === 'alert' && textOf(el) === fallbackText)[0]
  assert.ok(fallbackEl, 'fallback alert missing')

  const errorMessage = 'dsh-remote is running, but its advertised address machine1.tailabcd.ts.net is unreachable (address-gone).'
  const qrErr = makeConnPanel({
    statusExtra: baseStatus,
    onAction: async (method, payload) => {
      if (method === 'dsh-remote/qr-ticket' && payload?.action === 'create') {
        return { ok: false, error: { code: 'address_unreachable', message: errorMessage } }
      }
      return { ok: true, value: {} }
    },
  })
  tree = await qrErr.openConn()
  const genBtn = collectElements(tree, el => el.type === 'button' && el.props?.children === qrErr.dicts.zh.qrGenerate)[0]
  assert.ok(genBtn, 'generate QR button missing')
  genBtn.props.onClick()
  await new Promise(r => setTimeout(r, 20))
  tree = qrErr.render()
  const qrAlert = collectElements(tree, el => el.props?.role === 'alert' && textOf(el) === errorMessage)[0]
  assert.ok(qrAlert, 'QR RPC error alert missing')
  assert.equal(collectElements(tree, el => el.type === 'svg' && el.props?.className === 'rm-qr-svg').length, 0)
})

test('75a. Tailscale off conn tab keeps existing rows and QR areas without Tailscale copy', async () => {
  const statusExtra = {
    origin: 'http://192.168.1.25:3890',
    tokenLoginUrl: 'http://192.168.1.25:3890/?remote_token=secret123',
    tokenQr: { size: 21, quietZone: 2, viewBoxSize: 25, path: 'M2 2h7v1h-7z' },
    qrTicket: {
      id: 't1',
      createdAt: Date.now(),
      expiresAt: Date.now() + 120000,
      url: 'http://192.168.1.25:3890/_remote_auth/qr#abc',
      qr: { size: 21, quietZone: 2, viewBoxSize: 25, path: 'M2 2h7v1h-7z' },
    },
    advertisedReachable: true,
  }
  const panel = makeConnPanel({ statusExtra })
  const d = panel.dicts.zh
  let tree = await panel.openConn()
  assert.ok(hasExactText(tree, d.accessUrlLabel))
  assert.ok(hasExactText(tree, statusExtra.origin))
  assert.ok(hasExactText(tree, d.tokenUrlLabel))
  const maskedLogin = new URL(statusExtra.tokenLoginUrl)
  maskedLogin.searchParams.set('remote_token', '••••••••••••')
  assert.ok(hasExactText(tree, maskedLogin.href))
  const copyButtons = collectElements(tree, el => el.type === 'button' && el.props?.children === d.copyUrl)
  assert.equal(copyButtons.length, 1)
  assert.equal(copyButtons[0].props.disabled, false)
  assert.ok(hasExactText(tree, d.copyTokenUrl))
  assert.ok(hasExactText(tree, d.cardQr))
  assert.ok(hasExactText(tree, d.qrModeTicket))
  assert.ok(hasExactText(tree, d.qrModeToken))
  assert.equal(collectElements(tree, el => el.type === 'svg' && el.props?.className === 'rm-qr-svg').length, 1)

  const tokenTab = collectElements(tree, el => el.type === 'button' && el.props?.children === d.qrModeToken)[0]
  assert.ok(tokenTab)
  tokenTab.props.onClick()
  tree = panel.render()
  assert.equal(collectElements(tree, el => el.type === 'svg' && el.props?.className === 'rm-qr-svg').length, 1)
  assert.ok(hasExactText(tree, d.qrHintToken))

  const offEn = makeConnPanel({ statusExtra, lang: 'en' })
  tree = await offEn.openConn()
  const full = textOf(tree)
  assert.equal(full.includes('Tailscale'), false)
  assert.equal(full.includes(offEn.dicts.en.accessUrlTsLabel), false)
  assert.equal(full.includes('LAN address'), false)
  assert.equal(full.includes('is unreachable'), false)
  assert.equal(full.includes('No alternative address'), false)
  const labels = collectElements(tree, el => el.props?.className === 'rm-kv-label').map(el => textOf(el))
  assert.deepEqual(labels, [offEn.dicts.en.accessUrlLabel, offEn.dicts.en.tokenUrlLabel])
})

test('R11. qr-ticket not_running only becomes qrError when Tailscale mode is on', async () => {
  const errorMessage = 'dsh-remote is not running.'
  const rejectQr = async (method, payload) => {
    if (method === 'dsh-remote/qr-ticket' && payload?.action === 'create') {
      return { ok: false, error: { code: 'not_running', message: errorMessage } }
    }
    return { ok: true, value: {} }
  }
  const qrCardOf = (tree, d) => collectElements(tree, el => el.type === 'section' && el.props?.className === 'rm-card'
    && collectElements(el, c => c.props?.children === d.cardQr).length > 0)[0]
  const alertsIn = (node, message) => collectElements(node, el => el.props?.role === 'alert' && textOf(el) === message)

  const off = makeConnPanel({ statusExtra: { tailscaleMode: false, advertisedReachable: true }, onAction: rejectQr })
  let tree = await off.openConn()
  let genBtn = collectElements(tree, el => el.type === 'button' && el.props?.children === off.dicts.zh.qrGenerate)[0]
  assert.ok(genBtn)
  genBtn.props.onClick()
  await new Promise(r => setTimeout(r, 20))
  tree = off.render()
  const offCard = qrCardOf(tree, off.dicts.zh)
  assert.ok(offCard, 'QR card missing')
  assert.equal(alertsIn(offCard, errorMessage).length, 0, 'mode off must not render qrError')
  assert.equal(alertsIn(tree, errorMessage).length, 1, 'mode off must render loadError')

  const on = makeConnPanel({ statusExtra: { tailscaleMode: true, advertisedReachable: true }, onAction: rejectQr })
  tree = await on.openConn()
  genBtn = collectElements(tree, el => el.type === 'button' && el.props?.children === on.dicts.zh.qrGenerate)[0]
  assert.ok(genBtn)
  genBtn.props.onClick()
  await new Promise(r => setTimeout(r, 20))
  tree = on.render()
  const onCard = qrCardOf(tree, on.dicts.zh)
  assert.ok(onCard, 'QR card missing')
  assert.equal(alertsIn(onCard, errorMessage).length, 1, 'mode on must render qrError')
  assert.equal(alertsIn(tree, errorMessage).length, 1)
})

test('R12. conn tab shows plaintext warning only when Tailscale mode is on and tlsMode is off', async () => {
  const onOff = makeConnPanel({ statusExtra: { tailscaleMode: true, advertisedReachable: true }, formValue: { tlsMode: 'off' } })
  let tree = await onOff.openConn()
  const d = onOff.dicts.zh
  const warningAlerts = collectElements(tree, el => el.props?.role === 'alert' && el.props?.children === d.tsTlsOffWarning)
  assert.equal(warningAlerts.length, 1)

  const onTls = makeConnPanel({ statusExtra: { tailscaleMode: true, advertisedReachable: true }, formValue: { tlsMode: 'self-signed' } })
  tree = await onTls.openConn()
  assert.equal(hasExactText(tree, d.tsTlsOffWarning), false)

  const off = makeConnPanel({ statusExtra: { tailscaleMode: false, advertisedReachable: true }, formValue: { tlsMode: 'off' } })
  tree = await off.openConn()
  assert.equal(hasExactText(tree, d.tsTlsOffWarning), false)
})

test('R13. Tailscale mode on without a plan still renders as mode on', async () => {
  const conn = makeConnPanel({ statusExtra: { tailscaleMode: true } })
  const tree = await conn.openConn()
  assert.ok(hasExactText(tree, conn.dicts.zh.accessUrlTsLabel))
  assert.equal(hasExactText(tree, conn.dicts.zh.accessUrlLabel), false)

  const settings = makeSettingsPanel({ formValue: { tailscale: true }, statusExtra: { tailscaleMode: true } })
  const sTree = await settings.openSettings()
  const hostRow = fieldRow(sTree, settings.dicts.zh.host)
  assert.equal(collectElements(hostRow, el => el.type === 'select')[0].props.disabled, true)
  assert.equal(collectElements(hostRow, el => el.type === 'input')[0].props.disabled, true)
})

test('R14. unreachable reason ipv6-uncovered renders translated reason text', async () => {
  const panel = makeConnPanel({
    statusExtra: {
      tailscaleMode: true,
      advertisedReachable: false,
      unreachableReason: 'ipv6-uncovered',
      tailscalePlan: tsPlan(),
    },
  })
  const tree = await panel.openConn()
  const d = panel.dicts.zh
  const alertText = d.tsUnreachable
    .replace('{host}', 'machine1.tailabcd.ts.net')
    .replace('{reason}', d['tsReason_ipv6-uncovered'])
  const alert = collectElements(tree, el => el.props?.role === 'alert' && textOf(el) === alertText)[0]
  assert.ok(alert, 'unreachable alert with translated reason missing')
  assert.equal(textOf(tree).includes('tsReason_ipv6-uncovered'), false)
})

test('R15. stale detection uses tailscalePlan.facts over an unavailable tailscale view', async () => {
  const facts = { selfDnsName: 'machine1.tailabcd.ts.net', ipv4: '100.64.9.9' }
  const panel = makeSettingsPanel({
    formValue: { tailscale: true },
    statusExtra: {
      tailscaleMode: true,
      tailscalePlan: tsPlan({ stale: true, ipv6Uncovered: true, facts }),
      tailscale: { kind: 'unavailable', reason: 'timeout', detail: 'x', probedAt: 1 },
    },
  })
  const tree = await panel.openSettings()
  const d = panel.dicts.zh
  const expected = d.tsIpv6Uncovered
    .replace('{name}', 'machine1.tailabcd.ts.net')
    .replace('{ipv4}', facts.ipv4)
  assert.ok(hasExactText(tree, expected), 'ipv6 notice must use plan facts ipv4')
  const fallback = d.tsIpv6Uncovered
    .replace('{name}', 'machine1.tailabcd.ts.net')
    .replace('{ipv4}', d.tsUnknown)
  assert.equal(hasExactText(tree, fallback), false)
})

test('R16. unreachable state lists each candidate URL exactly once', async () => {
  const candidates = ['http://192.168.1.25:3890', 'http://192.168.1.26:3890']
  const panel = makeConnPanel({
    statusExtra: {
      tailscaleMode: true,
      origin: 'https://machine1.tailabcd.ts.net:3890',
      advertisedReachable: false,
      unreachableReason: 'address-gone',
      candidateUrls: candidates,
      tailscalePlan: tsPlan(),
    },
  })
  const tree = await panel.openConn()
  const full = textOf(tree)
  for (const u of candidates) {
    assert.equal(full.split(u).length - 1, 1, `candidate must appear once: ${u}`)
    assert.equal(collectElements(tree, el => el.type === 'button' && el.props?.children === u).length, 1)
  }
})

test('R17. isValidTailscaleHost matches server normalizeHostname rules', () => {
  const { mod } = makeSettingsPanel()
  assert.equal(typeof mod.isValidTailscaleHost, 'function')
  assert.equal(mod.isValidTailscaleHost('1.2.3.04'), true)
  assert.equal(mod.isValidTailscaleHost('1.2.3.4'), false)
  assert.equal(mod.isValidTailscaleHost('machine1.tailabcd.ts.net..'), false)
  assert.equal(mod.isValidTailscaleHost('machine1.tailabcd.ts.net.'), true)
})

test('R18. production factory exports only inject and apply', () => {
  const react = makeReact()
  const { mod } = loadClientModule(react, { testHook: false })
  assert.deepEqual(Object.keys(mod), ['inject', 'apply'])
})
