// The DSH-native Board is bundled in ds-bot, so a stock app profile mounts its
// host tools and route and the desktop UI discovery serves its panel client
// without a separately installed dsh-rs-board package.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { loadAppProfile } from '../src/profile.mjs'
import { createUiPluginsResource, discoverUiPlugins } from '../engine/ui-plugins.js'

const DS_BOT = fileURLToPath(new URL('../../ds-bot', import.meta.url))

test('the app profile mounts the Board plugin bundled in ds-bot', () => {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-board-profile-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const profile = loadAppProfile()
    assert.deepEqual(profile.skippedBundles, [])
    const entries = composeEntries([...profile.layers.map((layer) => layer.patches), profile.patches])
    const board = entries.find((entry) => entry.id === 'rs-board')
    assert.ok(board, 'the ds-bot bundle patch mounts rs-board')
    assert.notEqual(board.disabled, true)
    assert.match(String(board.name), /\/ds-bot\/src\/board\/index\.js$/u)
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(home, { recursive: true, force: true })
  }
})

test('desktop UI discovery serves the Board client nested in the ds-bot package', async () => {
  const patches = loadOverlayPatches('dsh', join(DS_BOT, 'cordis.patch.yml'))
  const rows = composeEntries([patches.filter((item) => item.insert !== undefined)])
  const boardRow = rows.find((row) => row.id === 'rs-board')
  assert.ok(boardRow, 'the ds-bot patch declares the rs-board row')
  const snapshot = await discoverUiPlugins({
    uiPluginsDir: null,
    botHome: null,
    bundles: [{
      name: 'ds-bot',
      enabled: true,
      rows: [{ rowId: 'rs-board', moduleName: boardRow.name, enabled: true }],
    }],
    plugins: [],
    resolveBundleDir: async (name) => (name === 'ds-bot' ? DS_BOT : null),
  })
  assert.equal(
    snapshot.plugins.some((plugin) => plugin.packageName === 'ds-bot' || plugin.id === 'dsh:ds-bot'),
    false,
    'the core ds-bot browser client stays out of desktop UI plugin discovery',
  )
  const board = snapshot.plugins.find((plugin) => plugin.id === 'dsh:dsh-rs-board')
  assert.ok(board, `expected the nested Board client, got ${JSON.stringify(snapshot.plugins)}`)
  assert.equal(board.kind, 'dsh-client')
  assert.equal(board.packageName, 'dsh-rs-board')
  assert.equal(board.error, undefined)
  assert.equal(board.url, '/api/ui-plugins/files/dsh%3Adsh-rs-board/client.js')
  const resource = createUiPluginsResource({
    getSnapshot: async () => snapshot,
    authorizeRequest: () => undefined,
  })
  const response = await resource(
    new Request('http://127.0.0.1/api/ui-plugins/files/dsh%3Adsh-rs-board/client.js'),
    { principal: { kind: 'owner' } },
  )
  assert.equal(response.status, 200)
  assert.match(await response.text(), /window\.__ModuleLoader__\.load\(\{\s*id: 'dsh-rs-board'/u)
})
