// End-to-end tests for third-party DSH Web client plugins (`dsh.client`) in DS Bot desktop:
//   - Settings sections & icons (`settings.section`, `settings.section.icon`, #2662 / #2655)
//   - Sidebar slots (`sidebar.panellist`, `sidebar.entry`, `sidebar.footer.action`, `main`, #2463)
//   - Markdown `dsh-ui` fences (`conversation.chat.markdown.fence`, #2665)
//   - Composer right slot (`conversation.input.right`)
//   - DSH RPC & Remote bridge (`ctx.connection.rpc.call`, `ctx.remote.<ns>.<method>`)
//   - ErrorBoundary isolation for throwing third-party plugins across every surface
//   - Clean unload & reload (style cleanup, slot disposal, factory cache invalidation)
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const appDir = fileURLToPath(new URL('..', import.meta.url))
const appRequire = createRequire(import.meta.url)

const entryCode = `
  import * as React from 'react'
  export { React }
  export { renderToStaticMarkup } from 'react-dom/server'
  export { createPluginRuntime } from './ui/src/plugin-runtime.js'
  export {
    createSlotRegistry,
    CONVERSATION_INPUT_RIGHT_SLOT,
    MAIN_PANEL_SLOT,
    MARKDOWN_FENCE_SLOT,
    SETTINGS_SECTION_ICON_SLOT,
    SETTINGS_SECTION_SLOT,
    SIDEBAR_ENTRY_SLOT,
    SIDEBAR_FOOTER_ACTION_SLOT,
    SIDEBAR_PANEL_LIST_SLOT,
    SIDEBAR_SETTINGS_SLOT,
    SlotEntryView,
    SlotErrorBoundary,
    FenceLayerBoundary,
    MarkdownFenceOutlet,
    slots as defaultSlots,
  } from './ui/src/slots.js'
  export { createLocale, setAppLocaleService } from './ui/src/locale.js'
  export { buildWorkspacePluginMenuItems } from './ui/src/right-panel-tabs.js'
  export { useDshSettingsBridge } from './ui/src/engine-settings-bridge.js'
  export { SidebarFooterActions, SidebarMainPanel, SidebarSlotRows, useSidebarPanel } from './ui/src/sidebar-slots.js'
  export { MarkdownText } from './ui/src/primitives.js'
  export {
    createDshClientLoader,
    createDshConnectionRpc,
    createDshRemote,
  } from './ui/src/dsh-client-bridge.js'
  export {
    resetExternalUiPluginsForTest,
    syncExternalUiPlugins,
  } from './ui/src/ui-plugin-loader.js'
`

const { outputFiles } = await build({
  stdin: {
    contents: entryCode,
    resolveDir: appDir,
    loader: 'js',
  },
  bundle: true,
  format: 'cjs',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  loader: { '.css': 'empty' },
  external: [
    'react',
    'react/jsx-runtime',
    'react-dom',
    'react-dom/client',
    'react-dom/server',
    '@deepseek-ai/dsh-client-ui-primitives',
  ],
  plugins: [{
    name: 'dsh-test-stubs',
    setup(bundler) {
      bundler.onResolve({ filter: /code-highlight\.js$|math-render\.js$|markdown-image\.js$|file-references\.js$/ }, (args) => {
        if (!args.resolveDir.replace(/\\/g, '/').endsWith('/app/ui/src')) return null
        return { path: args.path.split('/').pop(), namespace: 'test-stub' }
      })
      bundler.onLoad({ filter: /.*/, namespace: 'test-stub' }, (args) => {
        if (args.path === 'code-highlight.js') {
          return { contents: 'export const useHighlightedCode = () => null; export const renderHighlightedBlock = () => null;', loader: 'js' }
        }
        if (args.path === 'math-render.js') {
          return {
            contents: `
              export const MathExpression = ({ tex }) => tex
              export const escapeCurrencyDollars = s => s
              export const normalizeMathDelimiters = s => s
              export const remarkCjkFriendlyStrong = () => () => {}
              export const remarkGuardCurrencyMath = () => () => {}
              export const serializeMathCopySelection = () => null
            `,
            loader: 'js',
          }
        }
        if (args.path === 'markdown-image.js') {
          return {
            contents: `
              import { createContext } from 'react'
              export const MarkdownImageSession = createContext(null)
              export const MarkdownImage = ({ src, alt }) => null
              export const isLocalMarkdownImage = () => false
              export const normalizeMarkdownImageContext = (value) => {
                if (typeof value === 'string') return value.trim() ? { sessionId: value.trim() } : null
                if (!value || typeof value !== 'object' || typeof value.sessionId !== 'string' || !value.sessionId.trim()) return null
                return { sessionId: value.sessionId.trim(), botId: value.botId, baseDir: value.baseDir }
              }
            `,
            loader: 'js',
          }
        }
        if (args.path === 'file-references.js') {
          return {
            contents: `
              export const FileRefChip = () => null
              export const isInlineCodeFilePath = () => null
              export const matchFileMention = () => null
              export const parseLocalFileHref = () => null
              export const remarkFileReferences = () => () => {}
            `,
            loader: 'js',
          }
        }
        return null
      })
    },
  }],
})

function makeFakeDocument() {
  const styles = []
  const bodyAttrs = new Map()
  const makeEl = (tag) => {
    const attrs = new Map()
    const el = {
      tagName: String(tag).toUpperCase(),
      textContent: '',
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: k => (attrs.has(k) ? attrs.get(k) : null),
      hasAttribute: k => attrs.has(k),
      remove: () => {
        const idx = styles.indexOf(el)
        if (idx >= 0) styles.splice(idx, 1)
      },
    }
    return el
  }
  const head = {
    append: (el) => { if (el.tagName === 'STYLE') styles.push(el) },
    appendChild: (el) => { if (el.tagName === 'STYLE') styles.push(el); return el },
    querySelector: (selector) => {
      if (selector === 'style[data-dsb-dsh-tokens]') {
        return styles.find(el => el.hasAttribute('data-dsb-dsh-tokens')) ?? null
      }
      return null
    },
  }
  const body = {
    hasAttribute: k => bodyAttrs.has(k),
    setAttribute: (k, v) => bodyAttrs.set(k, String(v)),
    removeAttribute: k => bodyAttrs.delete(k),
  }
  return {
    head,
    body,
    styles,
    createElement: makeEl,
    querySelectorAll: (selector) => {
      if (selector === 'style:not([data-plugin])') {
        return styles.filter(el => !el.hasAttribute('data-plugin'))
      }
      if (selector === 'style[data-plugin]') {
        return styles.filter(el => el.hasAttribute('data-plugin'))
      }
      return []
    },
  }
}

function loadBundleModule() {
  const fakeDoc = makeFakeDocument()
  const mod = { exports: {} }
  const sandbox = {
    module: mod,
    exports: mod.exports,
    require: (spec) => {
      if (spec === '@deepseek-ai/dsh-client-ui-primitives') {
        return {
          Button: ({ children, ...props }) => appRequire('react').createElement('button', { 'data-dsh-btn': '1', ...props }, children),
        }
      }
      return appRequire(spec)
    },
    console,
    process,
    Buffer,
    URL,
    AbortController,
    AbortSignal,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    structuredClone,
    document: fakeDoc,
    window: null,
    navigator: {},
    localStorage: {
      _map: new Map(),
      getItem(k) { return this._map.has(k) ? this._map.get(k) : null },
      setItem(k, v) { this._map.set(k, String(v)) },
      removeItem(k) { this._map.delete(k) },
    },
  }
  sandbox.window = sandbox
  sandbox.globalThis = sandbox
  runInNewContext(outputFiles[0].text, sandbox)
  return { mod: mod.exports, sandbox, fakeDoc }
}

test('third-party DSH plugin renders settings.section + icon + reactive hooks + locale and isolates crashes', async () => {
  const { mod, sandbox, fakeDoc } = loadBundleModule()
  const h = mod.React.createElement
  const locale = mod.createLocale('zh')
  mod.setAppLocaleService(locale)

  const slots = mod.createSlotRegistry()
  const runtime = mod.createPluginRuntime({ slots })
  const dshLoader = mod.createDshClientLoader({
    targetGlobal: sandbox,
    seedOverrides: {
      '@deepseek-ai/dsh-client-ui-primitives': {
        Button: ({ children, ...props }) => h('button', { 'data-dsh-btn': '1', ...props }, children),
      },
    },
    scriptLoader: async (url) => {
      if (url.includes('dsh-ssh')) {
        sandbox.__ModuleLoader__.load({
          id: '@linxin666/dsh-ssh',
          factory: (req) => {
            const React = req('react')
            const { createSnapshotStore } = req('@deepseek-ai/dsh-client-store')
            const { Button } = req('@deepseek-ai/dsh-client-ui-primitives')
            // Simulate a plugin injecting its own <style> tag on materialization.
            const style = fakeDoc.createElement('style')
            style.textContent = '.ssh-host{color:var(--dsw-alias-label-primary)}'
            fakeDoc.head.append(style)

            const store = createSnapshotStore({ hosts: ['prod-1'] })
            return {
              apply(ctx) {
                ctx.locale.register('dsh-ssh', {
                  en: { title: 'SSH Hosts', add: 'Add host' },
                  zh: { title: 'SSH 主机', add: '添加主机' },
                })
                ctx.slots.register({
                  name: 'settings.section.icon',
                  id: 'dsh-ssh',
                  component: ({ size }) => React.createElement('span', { 'data-ssh-icon': size }, 'S'),
                })
                ctx.slots.register({
                  name: 'settings.section',
                  id: 'dsh-ssh',
                  priority: 50,
                  locale: 'dsh-ssh',
                  options: { label: () => ctx.locale.t('dsh-ssh', 'title') },
                  inject: () => ({
                    hooks: { hosts: store },
                    addHost: (host) => store.update(draft => { draft.hosts.push(host) }),
                  }),
                  component: ({ useHosts, t }) => {
                    const list = useHosts(s => s.hosts)
                    return React.createElement('div', { className: 'ssh-settings' },
                      React.createElement('h3', null, t('title')),
                      React.createElement('span', { 'data-hosts': list.join(',') }, list.join(', ')),
                      React.createElement(Button, null, t('add')))
                  },
                })
                ctx.slots.register({
                  name: 'settings.section',
                  id: 'dsh-ssh-broken',
                  options: { label: 'Broken Section' },
                  component: () => { throw new Error('boom from third-party settings section') },
                })
              },
            }
          },
        })
      }
    },
  })

  await mod.syncExternalUiPlugins(runtime, {
    dshLoader,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        uiPluginsDir: '/tmp/ui-plugins',
        plugins: [{
          id: 'dsh:@linxin666/dsh-ssh',
          name: 'SSH Manager',
          source: 'dsh-bundle',
          kind: 'dsh-client',
          packageName: '@linxin666/dsh-ssh',
          url: '/api/ui-plugins/files/dsh%3A%40linxin666%2Fdsh-ssh/dist/client.js',
          assetsBase: '/api/ui-plugins/files/dsh%3A%40linxin666%2Fdsh-ssh/',
          clientDir: 'dist',
          pages: [],
          inject: [],
        }],
      }),
    }),
  })
  await new Promise(resolve => setTimeout(resolve, 25))

  assert.equal(runtime.getSnapshot().find(p => p.id === 'dsh:@linxin666/dsh-ssh')?.status, 'active')
  assert.ok(fakeDoc.head.querySelector('style[data-dsb-dsh-tokens]'), 'DSH CSS token bridge stylesheet must be mounted')
  assert.equal(
    fakeDoc.styles.filter(el => el.getAttribute('data-plugin') === '@linxin666/dsh-ssh').length,
    1,
    'plugin-injected <style> tag must be claimed under data-plugin',
  )

  let capturedBridge = null
  function BridgeProbe() {
    capturedBridge = mod.useDshSettingsBridge(slots, { runtime, surfaceMode: 'bot' })
    return h('div', null,
      capturedBridge.renderSlot('settings.section.icon', { size: 16 }, { only: 'dsh-ssh' }),
      capturedBridge.renderSlot('settings.section', { close: () => {} }, { only: 'dsh-ssh' }))
  }

  const html = mod.renderToStaticMarkup(h(BridgeProbe))
  assert.ok(capturedBridge.sections.some(s => s.id === 'dsh-ssh' && s.label === 'SSH 主机'), 'localized third-party settings section is registered')
  assert.match(html, /dsb-dsh-plugin-surface/, 'third-party settings section wraps in DSH plugin surface')
  assert.match(html, /data-ssh-icon="16"/)
  assert.match(html, /SSH 主机/)
  assert.match(html, /prod-1/)
  assert.match(html, /添加主机/)

  // Throwing settings section is isolated by SlotErrorBoundary instead of crashing the Settings dialog.
  const brokenEntry = slots.list(mod.SETTINGS_SECTION_SLOT).find(e => e.id === 'dsh-ssh-broken')
  assert.ok(brokenEntry)
  const boundary = new mod.SlotErrorBoundary({ slotName: 'settings.section:dsh-ssh-broken', resetKey: 'dsh-ssh-broken' })
  assert.equal(mod.SlotErrorBoundary.getDerivedStateFromError(new Error('boom')).failed, true)
  boundary.state = { ...boundary.state, failed: true }
  const fallbackHtml = mod.renderToStaticMarkup(boundary.render())
  assert.match(fallbackHtml, /dsb-slot-error/)
  assert.match(fallbackHtml, /Retry/)

  // Unloading via manifest sync removes slots AND owned <style data-plugin> tags cleanly.
  await mod.syncExternalUiPlugins(runtime, {
    dshLoader,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ uiPluginsDir: '/tmp/ui-plugins', plugins: [] }),
    }),
  })
  assert.equal(slots.list(mod.SETTINGS_SECTION_SLOT).length, 0, 'all third-party settings sections disposed on unload')
  assert.equal(
    fakeDoc.styles.filter(el => el.getAttribute('data-plugin') === '@linxin666/dsh-ssh').length,
    0,
    'plugin-injected <style> tag removed on unload',
  )
  mod.resetExternalUiPluginsForTest()
})

test('third-party DSH plugin renders sidebar.panellist, main panel, sidebar.entry, footer action, and layout service', async () => {
  const { mod, sandbox } = loadBundleModule()
  const h = mod.React.createElement
  const slots = mod.createSlotRegistry()
  const runtime = mod.createPluginRuntime({ slots })

  let selectedPanel = null
  runtime.provide('layout', {
    selectPanel: id => { selectedPanel = id },
    closePanel: () => { selectedPanel = null },
    toggleSidebar: () => {},
  })

  const dshLoader = mod.createDshClientLoader({
    targetGlobal: sandbox,
    scriptLoader: async () => {
      sandbox.__ModuleLoader__.load({
        id: 'dshmarket',
        factory: (req) => {
          const React = req('react')
          return {
            apply(ctx) {
              ctx.slots.register({
                name: 'sidebar.panellist',
                id: 'dshmarket',
                options: { label: () => 'Plugin Market' },
                component: ({ size }) => React.createElement('span', { 'data-market-ico': size }, 'M'),
              })
              ctx.slots.register({
                name: 'main',
                key: 'dshmarket',
                component: () => React.createElement('div', { 'data-market-panel': '1' }, 'Market catalog ready'),
              })
              ctx.slots.register({
                name: 'sidebar.entry',
                id: 'market-badge',
                component: ({ wide }) => React.createElement('div', { 'data-market-entry': String(wide) }, 'New plugins'),
              })
              ctx.slots.register({
                name: 'sidebar.footer.action',
                id: 'market-sync',
                component: () => React.createElement('button', { type: 'button', 'data-market-foot': '1' }, 'Sync'),
              })
              ctx.layout.selectPanel('dshmarket')
            },
          }
        },
      })
    },
  })

  await mod.syncExternalUiPlugins(runtime, {
    dshLoader,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        plugins: [{
          id: 'dsh:dshmarket',
          name: 'Plugin Market',
          source: 'dsh-bundle',
          kind: 'dsh-client',
          packageName: 'dshmarket',
          url: '/api/ui-plugins/files/dsh%3Adshmarket/client.js',
          assetsBase: '/api/ui-plugins/files/dsh%3Adshmarket/',
        }],
      }),
    }),
  })
  await new Promise(resolve => setTimeout(resolve, 25))

  assert.equal(selectedPanel, 'dshmarket', 'third-party plugin can invoke ctx.layout.selectPanel')

  const sidebarHtml = mod.renderToStaticMarkup(h(mod.SidebarSlotRows, {
    registry: slots,
    wide: true,
    activePanel: 'dshmarket',
    onSelectPanel: () => {},
  }))
  assert.match(sidebarHtml, /Plugin Market/)
  assert.match(sidebarHtml, /aria-current="page"/)
  assert.match(sidebarHtml, /data-market-entry="true"/)

  const footerHtml = mod.renderToStaticMarkup(h(mod.SidebarFooterActions, {
    registry: slots,
    wide: true,
    className: 'dsb-sidebar-footer-actions',
  }))
  assert.match(footerHtml, /data-market-foot="1"/)

  const panelEntry = slots.list(mod.MAIN_PANEL_SLOT).find(e => e.key === 'dshmarket')
  assert.ok(panelEntry)
  const panelHtml = mod.renderToStaticMarkup(h(mod.SidebarMainPanel, {
    entry: panelEntry,
    onClose: () => {},
    registry: slots,
  }))
  assert.match(panelHtml, /dsb-sidebar-plugin-panel-title">Plugin Market</)
  assert.match(panelHtml, /dsb-dsh-plugin-surface/)
  assert.match(panelHtml, /Market catalog ready/)
  mod.resetExternalUiPluginsForTest()
})

test('third-party dsh-ui markdown fence renders inside MarkdownText and falls back cleanly when throwing', async () => {
  const { mod, sandbox } = loadBundleModule()
  const h = mod.React.createElement
  const runtime = mod.createPluginRuntime({ slots: mod.defaultSlots })

  const dshLoader = mod.createDshClientLoader({
    targetGlobal: sandbox,
    scriptLoader: async () => {
      sandbox.__ModuleLoader__.load({
        id: 'dsh-genui',
        factory: (req) => {
          const React = req('react')
          return {
            apply(ctx) {
              ctx.slots.register({
                name: 'conversation.chat.markdown.fence',
                key: 'dsh-ui',
                id: 'genui-card',
                component: ({ lang, code, streaming, meta, sessionId, children }) => {
                  const parsed = JSON.parse(code)
                  if (parsed.crash) throw new Error('broken card payload')
                  return React.createElement('section', {
                    'data-genui-card': parsed.title,
                    'data-lang': lang,
                    'data-meta': meta ?? '',
                    'data-streaming': String(streaming),
                    'data-session': sessionId ?? '',
                  }, parsed.title)
                },
              })
            },
          }
        },
      })
    },
  })

  await mod.syncExternalUiPlugins(runtime, {
    dshLoader,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        plugins: [{
          id: 'dsh:dsh-genui',
          name: 'GenUI',
          source: 'dsh-bundle',
          kind: 'dsh-client',
          packageName: 'dsh-genui',
          url: '/api/ui-plugins/files/dsh%3Adsh-genui/client.js',
          assetsBase: '/api/ui-plugins/files/dsh%3Adsh-genui/',
        }],
      }),
    }),
  })
  await new Promise(resolve => setTimeout(resolve, 25))

  const md = [
    'Before card.',
    '',
    '```dsh-ui mode=card',
    '{"title":"Revenue Q4"}',
    '```',
    '',
    '```js',
    'console.log(42)',
    '```',
  ].join('\n')

  const html = mod.renderToStaticMarkup(h(mod.MarkdownText, {
    text: md,
    sessionId: 'sess-99',
    streaming: false,
    labels: { code: { copyLabel: 'Copy', copiedLabel: 'Copied' } },
  }))

  assert.match(html, /dsb-fence-seat dsb-dsh-plugin-surface/, 'dsh-ui fence mounts inside fence seat')
  assert.match(html, /data-genui-card="Revenue Q4"/, 'dsh-ui fence renderer receives parsed code')
  assert.match(html, /data-lang="dsh-ui"/)
  assert.match(html, /data-meta="mode=card"/, 'fence info-string meta is forwarded')
  assert.match(html, /data-session="sess-99"/, 'sessionId is forwarded')
  assert.match(html, /md-code-lang">js</, 'regular js fence still renders normal code block')
  assert.match(html, /console\.log\(42\)/)

  // Verify FenceLayerBoundary falls back cleanly to the inner default code block on crash
  // without breaking sibling fences.
  const fallbackEl = h('div', { className: 'md-code' }, '{"crash":true}')
  const boundaryInst = new mod.FenceLayerBoundary({
    lang: 'dsh-ui',
    entryId: 'bad-fence',
    fallback: fallbackEl,
    children: h('div', null, 'should not render'),
  })
  assert.equal(mod.FenceLayerBoundary.getDerivedStateFromError(new Error('fence crash')).failed, true)
  boundaryInst.state = { failed: true }
  const recoveredHtml = mod.renderToStaticMarkup(boundaryInst.render())
  assert.match(recoveredHtml, /class="md-code"/, 'crashing fence layer falls back to the plain code block')

  // Verify conversation.input.right slot renders cleanly via SlotEntryView.
  const inputSlots = mod.createSlotRegistry()
  inputSlots.register({
    name: mod.CONVERSATION_INPUT_RIGHT_SLOT,
    id: 'voice-plugin-btn',
    component: ({ sessionId }) => h('button', { type: 'button', 'data-input-right': sessionId }, 'Voice'),
  })
  const inputEntry = inputSlots.list(mod.CONVERSATION_INPUT_RIGHT_SLOT)[0]
  const inputHtml = mod.renderToStaticMarkup(h(mod.SlotEntryView, {
    name: mod.CONVERSATION_INPUT_RIGHT_SLOT,
    entry: inputEntry,
    owner: { sessionId: 'sess-99' },
    registry: inputSlots,
  }))
  assert.match(inputHtml, /data-input-right="sess-99"/)

  mod.resetExternalUiPluginsForTest()
})

test('dsh-client-bridge RPC & remote facade speaks DSH client-request / server-response wire format', async () => {
  const { mod } = loadBundleModule()
  const requests = []
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body)
    requests.push({ url, method: init.method, body })
    if (body.method === 'ssh/fail') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          type: 'server-response',
          rpcId: body.rpcId,
          result: { ok: false, error: { code: 'E_DENIED', message: 'Permission denied' } },
        }),
      }
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        type: 'server-response',
        rpcId: body.rpcId,
        result: { ok: true, value: { echo: body.payload } },
      }),
    }
  }

  const rpc = mod.createDshConnectionRpc(fetchImpl)
  const remote = mod.createDshRemote(rpc)

  const okValue = await remote.ssh.listHosts({ group: 'prod' })
  assert.deepEqual(okValue, { echo: { group: 'prod' } })
  assert.equal(requests[0].url, 'api/ssh/listHosts')
  assert.equal(requests[0].method, 'POST')
  assert.equal(requests[0].body.type, 'client-request')
  assert.equal(requests[0].body.method, 'ssh/listHosts')

  const unmount = remote.$mount([{ namespace: 'market', method: 'search' }])
  const searchRes = await remote.market.search({ q: 'genui' })
  assert.deepEqual(searchRes, { echo: { q: 'genui' } })
  assert.equal(requests[1].url, 'api/market/search')
  unmount()

  await assert.rejects(
    () => remote.ssh.fail({}),
    err => err.message === 'Permission denied' && err.code === 'E_DENIED',
  )
})

test('board-style dsh-client plugin gets sidebarRightTabs/sidebarRight, tab meta, menu item, and opener', async () => {
  const { mod, sandbox, fakeDoc } = loadBundleModule()
  const h = mod.React.createElement
  const slots = mod.createSlotRegistry()
  const runtime = mod.createPluginRuntime({ slots })
  const opened = []
  runtime.provide('layout', {
    openPluginTab: (tabId) => { opened.push(tabId) },
    selectPanel: () => {},
    closePanel: () => {},
    toggleSidebar: () => {},
  })

  const dshLoader = mod.createDshClientLoader({
    targetGlobal: sandbox,
    scriptLoader: async () => {
      sandbox.__ModuleLoader__.load({
        id: 'dsh-rs-board',
        factory: (req) => {
          const React = req('react')
          function Logo() { return React.createElement('span', { 'data-board-logo': '1' }, 'B') }
          sandbox.__boardLogo = Logo
          function GroupsLogo() { return React.createElement('span', { 'data-groups-logo': '1' }, 'G') }
          sandbox.__groupsLogo = GroupsLogo
          function BoardPanel({ useTabInfo }) {
            const { tab } = useTabInfo()
            return React.createElement('section', {
              'data-board-panel': tab.id,
              'data-board-visible': String(tab.visible),
              'data-board-kind': tab.kind,
            }, tab.title)
          }
          function GroupsPanel({ useTabInfo }) {
            const { tab } = useTabInfo()
            return React.createElement('section', {
              'data-groups-panel': tab.id,
              'data-groups-visible': String(tab.visible),
              'data-groups-kind': tab.kind,
            }, tab.title)
          }
          return {
            inject: ['slots', 'sidebarRightTabs', 'sidebarRight'],
            apply(ctx) {
              sandbox.__boardCtx = ctx
              ctx.effect(() => ctx.sidebarRightTabs.register({
                id: 'dsh-rs-board',
                kind: 'rs-board',
                title: () => 'Board',
                guide: [{
                  id: 'board',
                  order: 15,
                  title: () => 'Board',
                  description: () => 'DSH 会话、任务与消息',
                  icon: Logo,
                }],
              }))
              ctx.effect(() => ctx.sidebarRightTabs.register({
                id: 'dsh-rs-board-groups',
                kind: 'rs-board-groups',
                title: () => '群组',
                guide: [{
                  id: 'board-groups',
                  order: 16,
                  title: () => '群组',
                  description: () => 'Board 群组、参与者与对话',
                  icon: GroupsLogo,
                }],
              }))
              ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () =>
                ctx.slots.register({ name: 'sidebar.right.pane.tab', key: 'dsh-rs-board' }, BoardPanel)))
              ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () =>
                ctx.slots.register({ name: 'sidebar.right.pane.tab', key: 'dsh-rs-board-groups' }, GroupsPanel)))
              ctx.effect(() => ctx.slots.inject('conversation.session.header.utilities', () =>
                ctx.slots.register({ name: 'conversation.session.header.utilities', id: 'rs-board', order: 60 }, () => null)))
            },
          }
        },
      })
    },
  })

  await mod.syncExternalUiPlugins(runtime, {
    dshLoader,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        uiPluginsDir: '/tmp/ui-plugins',
        plugins: [{
          id: 'dsh:dsh-rs-board',
          name: 'Board',
          source: 'dsh-bundle',
          kind: 'dsh-client',
          packageName: 'dsh-rs-board',
          url: '/api/ui-plugins/files/dsh%3Adsh-rs-board/client.js',
          assetsBase: '/api/ui-plugins/files/dsh%3Adsh-rs-board/',
          pages: [],
          inject: [],
          dshInject: ['@deepseek-ai/dsh-client-ui-sidebar-right', '@deepseek-ai/dsh-client-ui-conversation'],
        }],
      }),
    }),
  })
  await new Promise(resolve => setTimeout(resolve, 25))

  const snapshot = runtime.getSnapshot().find(p => p.id === 'dsh:dsh-rs-board')
  assert.equal(snapshot?.status, 'active', 'board plugin activates without sidebarRightTabs TypeError')
  assert.equal(snapshot?.error, null)

  const ctx = sandbox.__boardCtx
  assert.ok(ctx.sidebarRightTabs, 'ctx.sidebarRightTabs is available')
  assert.ok(ctx.sidebarRight, 'ctx.sidebarRight is available')
  assert.equal(ctx.get('sidebarRightTabs'), ctx.sidebarRightTabs)
  assert.equal(ctx.get('sidebarRight'), ctx.sidebarRight)
  assert.equal(ctx.has('sidebarRightTabs'), true)
  assert.equal(ctx.has('sidebarRight'), true)

  const tabs = ctx.sidebarRightTabs
  assert.equal(tabs.entries().length, 2)
  assert.equal(tabs.get('rs-board').id, 'dsh-rs-board')
  assert.equal(tabs.get('rs-board-groups').id, 'dsh-rs-board-groups')
  const boxes = tabs.guide()
  assert.equal(boxes.length, 2)
  assert.equal(boxes[0].kind, 'rs-board')
  assert.equal(boxes[0].providerId, 'dsh-rs-board')
  assert.equal(boxes[0].title(), 'Board')
  assert.equal(boxes[0].icon, sandbox.__boardLogo)
  assert.equal(boxes[1].kind, 'rs-board-groups')
  assert.equal(boxes[1].providerId, 'dsh-rs-board-groups')
  assert.equal(boxes[1].title(), '群组')
  assert.equal(boxes[1].icon, sandbox.__groupsLogo)

  const entries = slots.list('sidebar.right.pane.tab')
  assert.equal(entries.length, 2)
  const entry = entries[0]
  assert.equal(entry.id, 'dsh-rs-board')
  assert.equal(typeof entry.meta.label, 'function')
  assert.equal(entry.meta.label(), 'Board')
  assert.equal(entry.meta.icon, sandbox.__boardLogo)
  const groupsEntry = entries[1]
  assert.equal(groupsEntry.id, 'dsh-rs-board-groups')
  assert.equal(typeof groupsEntry.meta.label, 'function')
  assert.equal(groupsEntry.meta.label(), '群组')
  assert.equal(groupsEntry.meta.icon, sandbox.__groupsLogo)
  assert.equal(slots.list('conversation.session.header.utilities').length, 0, 'unknown slot stays silently empty')

  let picked = null
  const menu = mod.buildWorkspacePluginMenuItems(entries, tabId => { picked = tabId })
  assert.equal(menu.length, 2)
  assert.equal(menu[0].key, 'plugin:dsh-rs-board')
  assert.equal(menu[0].label, 'Board')
  assert.equal(menu[0].icon, sandbox.__boardLogo)
  assert.equal(menu[1].key, 'plugin:dsh-rs-board-groups')
  assert.equal(menu[1].label, '群组')
  assert.equal(menu[1].icon, sandbox.__groupsLogo)
  menu[0].onPick()
  menu[1].onPick()
  assert.equal(picked, 'plugin:dsh-rs-board-groups')
  assert.deepEqual(opened, [], 'picking the menu item goes through the existing right-panel action')

  ctx.sidebarRight.openTab('rs-board')
  assert.deepEqual(opened, ['plugin:dsh-rs-board'], 'openTab resolves kind -> definition id -> slot entry -> opener')
  assert.equal(ctx.sidebarRight.active().kind, 'rs-board')
  assert.equal(ctx.sidebarRight.active().id, 'plugin:dsh-rs-board')
  ctx.sidebarRight.openTab('rs-board-groups')
  assert.deepEqual(opened, ['plugin:dsh-rs-board', 'plugin:dsh-rs-board-groups'], 'second tab from the same plugin opens its own slot entry')
  assert.equal(ctx.sidebarRight.active().kind, 'rs-board-groups')
  assert.equal(ctx.sidebarRight.active().id, 'plugin:dsh-rs-board-groups')
  assert.equal(ctx.sidebarRight.isExpanded(), true)
  ctx.sidebarRight.toggleExpanded()
  assert.equal(ctx.sidebarRight.isExpanded(), false)
  ctx.sidebarRight.openTab('missing-kind')
  assert.equal(opened.length, 2, 'unknown kind is a safe no-op')
  ctx.sidebarRight.openResource('dsh-resource://unknown/file', {})
  assert.equal(opened.length, 2, 'unknown resource is a safe no-op')
  assert.equal(typeof ctx.sidebarRight.flashOf('s1').getSnapshot, 'function')
  assert.equal(typeof ctx.sidebarRight.registerCloseHandler('rs-board', () => {}), 'function')
  assert.equal(typeof ctx.sidebarRight.registerCloseHandler('rs-board-groups', () => {}), 'function')

  // Both tab bodies render against the injected hook shape.
  const rendered = mod.renderToStaticMarkup(h(entry.component, {
    sessionId: 's1',
    useTabInfo: () => ({
      sidebar: { expanded: true, fullscreen: false },
      panel: { id: 'sidebar', isFloating: false },
      tab: { id: 'plugin:dsh-rs-board', kind: 'dsh-rs-board', title: 'Board', visible: true, signal: new AbortController().signal },
    }),
  }))
  assert.match(rendered, /data-board-panel="plugin:dsh-rs-board"/)
  assert.match(rendered, /data-board-visible="true"/)
  assert.match(rendered, /Board/)
  const groupsRendered = mod.renderToStaticMarkup(h(groupsEntry.component, {
    sessionId: 's1',
    useTabInfo: () => ({
      sidebar: { expanded: true, fullscreen: false },
      panel: { id: 'sidebar', isFloating: false },
      tab: { id: 'plugin:dsh-rs-board-groups', kind: 'dsh-rs-board-groups', title: '群组', visible: true, signal: new AbortController().signal },
    }),
  }))
  assert.match(groupsRendered, /data-groups-panel="plugin:dsh-rs-board-groups"/)
  assert.match(groupsRendered, /data-groups-visible="true"/)
  assert.match(groupsRendered, /群组/)

  // Unload removes slot entries and disposes the owner tab registry; reload re-registers cleanly.
  await mod.syncExternalUiPlugins(runtime, {
    dshLoader,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ uiPluginsDir: '/tmp/ui-plugins', plugins: [] }),
    }),
  })
  assert.equal(slots.list('sidebar.right.pane.tab').length, 0, 'slot entries disposed on unload')
  assert.equal(tabs.entries().length, 0, 'tab definitions disposed on unload')
  assert.equal(tabs.guide().length, 0)

  await mod.syncExternalUiPlugins(runtime, {
    dshLoader,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        plugins: [{
          id: 'dsh:dsh-rs-board',
          name: 'Board',
          source: 'dsh-bundle',
          kind: 'dsh-client',
          packageName: 'dsh-rs-board',
          url: '/api/ui-plugins/files/dsh%3Adsh-rs-board/client.js',
          assetsBase: '/api/ui-plugins/files/dsh%3Adsh-rs-board/',
          pages: [],
          inject: [],
          dshInject: ['@deepseek-ai/dsh-client-ui-sidebar-right'],
        }],
      }),
    }),
  })
  await new Promise(resolve => setTimeout(resolve, 25))
  const reloadedEntries = slots.list('sidebar.right.pane.tab')
  assert.equal(reloadedEntries.length, 2, 'both slot entries restored after reload')
  assert.equal(reloadedEntries[0].meta.label(), 'Board')
  assert.equal(reloadedEntries[1].meta.label(), '群组')
  assert.equal(sandbox.__boardCtx.sidebarRightTabs.entries().length, 2)
  mod.resetExternalUiPluginsForTest()
})

test('sidebar-right compat validates duplicates, isolates owners, supports registry queries, and flushes pending tab opens', async () => {
  const { mod, sandbox } = loadBundleModule()
  const plain = value => JSON.parse(JSON.stringify(value))
  const slots = mod.createSlotRegistry()
  const runtime = mod.createPluginRuntime({ slots })
  const opened = []
  runtime.provide('layout', { openPluginTab: tabId => { opened.push(tabId) } })

  const dshLoader = mod.createDshClientLoader({
    targetGlobal: sandbox,
    scriptLoader: async () => {
      sandbox.__ModuleLoader__.load({
        id: 'alpha-plugin',
        factory: (req) => {
          const React = req('react')
          return {
            inject: ['slots', 'sidebarRightTabs', 'sidebarRight'],
            apply(ctx) {
              sandbox.__alphaCtx = ctx
              ctx.effect(() => ctx.sidebarRightTabs.register({
                id: 'alpha-tab',
                kind: 'alpha-kind',
                title: () => 'Alpha',
                patterns: ['*.md', 'dsh-resource://alpha/**'],
                guide: [{ id: 'alpha-guide', order: 20, title: () => 'Alpha Guide' }],
              }))
              ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () =>
                ctx.slots.register({ name: 'sidebar.right.pane.tab', key: 'alpha-tab' }, () => React.createElement('div', null, 'alpha'))))
            },
          }
        },
      })
      sandbox.__ModuleLoader__.load({
        id: 'beta-plugin',
        factory: (req) => {
          const React = req('react')
          return {
            inject: ['slots', 'sidebarRightTabs', 'sidebarRight'],
            apply(ctx) {
              sandbox.__betaCtx = ctx
              ctx.effect(() => ctx.sidebarRightTabs.register({
                id: 'beta-tab',
                kind: 'beta-kind',
                title: () => 'Beta',
              }))
            },
          }
        },
      })
    },
  })

  await mod.syncExternalUiPlugins(runtime, {
    dshLoader,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        plugins: [
          { id: 'dsh:alpha-plugin', name: 'Alpha', source: 'dsh-bundle', kind: 'dsh-client', packageName: 'alpha-plugin', url: '/alpha.js', assetsBase: '/a/' },
          { id: 'dsh:beta-plugin', name: 'Beta', source: 'dsh-bundle', kind: 'dsh-client', packageName: 'beta-plugin', url: '/beta.js', assetsBase: '/b/' },
        ],
      }),
    }),
  })
  await new Promise(resolve => setTimeout(resolve, 25))

  const alpha = sandbox.__alphaCtx
  const beta = sandbox.__betaCtx
  assert.ok(alpha && beta)
  assert.deepEqual(plain(alpha.sidebarRightTabs.entries().map(d => d.id)), ['alpha-tab'])
  assert.deepEqual(plain(beta.sidebarRightTabs.entries().map(d => d.id)), ['beta-tab'])
  assert.equal(beta.sidebarRightTabs.get('alpha-kind'), undefined, 'tab registries are owner-isolated')
  assert.equal(alpha.sidebarRight.openTab('beta-kind'), undefined)
  assert.deepEqual(opened, [], 'owner cannot open another owner’s kind')

  // Registry validation and queries.
  const tabs = alpha.sidebarRightTabs
  assert.throws(() => tabs.register({ id: 'alpha-tab', kind: 'other-kind', title: () => 'Dup' }), /already registered/)
  assert.throws(() => tabs.register({ id: 'other-id', kind: 'alpha-kind', title: () => 'Dup' }), /already registered/)
  let notifications = 0
  const unsubscribe = tabs.subscribe(() => { notifications += 1 })
  const disposeGamma = tabs.register({
    id: 'gamma-tab',
    kind: 'gamma-kind',
    title: () => 'Gamma',
    patterns: ['dsh-resource://doc/**', 'notes/*.md'],
    guide: [{ id: 'gamma-guide', order: 5, title: () => 'Gamma Guide' }],
  })
  assert.equal(notifications, 1)
  assert.deepEqual(plain(tabs.entries().map(d => d.id)), ['alpha-tab', 'gamma-tab'])
  assert.deepEqual(plain(tabs.guide().map(box => `${box.kind}:${box.id}`)), ['gamma-kind:gamma-guide', 'alpha-kind:alpha-guide'])
  assert.deepEqual(plain(tabs.candidates('dsh-resource://doc/a.txt').map(d => d.id)), ['gamma-tab'])
  assert.equal(tabs.candidates('https://example.test/readme.md')[0]?.id, 'alpha-tab')
  assert.deepEqual(plain(tabs.claim('dsh-resource://doc/a.txt')), { kind: 'gamma-kind', contentId: 'dsh-resource://doc/a.txt', title: 'Gamma' })
  assert.throws(() => tabs.claim('dsh-resource://doc/a.txt', 'missing'), /no tab type/)
  disposeGamma()
  disposeGamma()
  unsubscribe()
  assert.equal(tabs.entries().length, 1)
  assert.equal(notifications, 2, 'disposer is idempotent and unsubscribe stops notifications')

  // Body not registered yet: openTab queues a pending open until the body slot arrives.
  alpha.sidebarRight.openTab('beta-kind')
  beta.sidebarRight.openTab('beta-kind')
  assert.deepEqual(opened, [], 'pending until the tab body is registered')
  const bodyDispose = beta.slots.register({ name: 'sidebar.right.pane.tab', key: 'beta-tab' }, () => null)
  assert.deepEqual(opened, ['plugin:beta-tab'], 'pending open flushes when the tab body registers')
  const betaEntry = beta.slots.list('sidebar.right.pane.tab').find(entry => entry.id === 'beta-tab')
  assert.equal(betaEntry.meta.label(), 'Beta')
  assert.equal(beta.slots.list('sidebar.right.pane.tab').some(entry => entry.id === 'beta-tab'), true)
  bodyDispose()

  // Facade methods stay safe.
  const right = alpha.sidebarRight
  assert.equal(typeof right.mounted.getSnapshot, 'function')
  assert.equal(typeof right.openTabs.getSnapshot, 'function')
  assert.deepEqual(plain(right.openTabs.getSnapshot()), [])
  assert.equal(right.split(), undefined)
  right.float('x')
  right.dock('x')
  right.close('x')
  right.hide('x')
  right.focus('x')
  opened.length = 0
  right.openResource('dsh-resource://doc/readme.md')
  assert.deepEqual(opened, ['plugin:alpha-tab'])
  assert.equal(right.active()?.kind, 'alpha-kind')
  assert.deepEqual(plain(right.openTabs.getSnapshot()).map(item => item.tabId), ['plugin:alpha-tab'])
  right.close('plugin:alpha-tab')
  assert.equal(right.active(), undefined)
  assert.deepEqual(plain(right.openTabs.getSnapshot()), [])
  opened.length = 0
  right.openResource('dsh-resource://alpha/file.md')
  assert.deepEqual(opened, ['plugin:alpha-tab'])
  assert.equal(right.active()?.kind, 'alpha-kind')
  assert.ok(right.tabsIn('s1').length === 0)
  assert.equal(typeof right.openTabFromTarget, 'function')
  mod.resetExternalUiPluginsForTest()
})
