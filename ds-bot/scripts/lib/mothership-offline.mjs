// Release-only adaptations for Mothership's offline rc.5 image. Never change the
// checkout, its installed dependencies, or the code used by ordinary npm builds.
import { satisfies, valid } from 'semver'

export function releaseVersion(version) {
  if (!version || valid(version) !== version) throw new Error('Expected a canonical plugin version')
  return version
}

// These optional DSH services are native imports in this distribution.
const services = [
  'dsh-agent', 'dsh-session', 'dsh-plugin-manager', 'dsh-atomic-write',
  'dsh-app-boot', 'dsh-host-plugin-inventory', 'dsh-schedule', 'libreoffice-kit', 'dsh-http-proxy',
]

// An upstream change to any edited distribution needs an explicit review.
const reviewed = {
  'playwright-core': ['1.64.1'],
  'real-require': ['0.2.0', '1.0.0'],
  saxes: ['6.0.0'],
  tlds: ['1.261.0'],
  ws: ['8.18.3'],
}

export function buildManifest(input, target, version) {
  const pkg = structuredClone(input)
  pkg.modificationNotice = 'Modified for WeBots offline distribution. Original licenses and attributions retained.'
  if (Object.hasOwn(reviewed, pkg.name) && !reviewed[pkg.name].includes(pkg.version)) {
    throw new Error('Review offline adaptations for ' + pkg.name + '@' + pkg.version)
  }
  for (const key of ['preinstall', 'install', 'postinstall', 'dependencies', 'pnpm:devPreinstall']) {
    if (pkg.scripts?.[key]) throw new Error(pkg.name + ' requires review of ' + key)
  }
  // npm registry artifacts are already compiled. Their contributor commands
  // (including prepare/prepublish) must not run in a user's profile.
  delete pkg.scripts
  delete pkg.devDependencies
  if (version) {
    pkg.version = version
    if (!pkg.files.includes('NOTICE')) pkg.files.push('NOTICE')
    pkg.engines = { ...pkg.engines, dsh: target.dshVersion }
    pkg.bundleDependencies = Object.keys(pkg.dependencies)
    for (const name of services) pkg.peerDependencies['@deepseek-ai/' + name] ??= '*'
  }
  for (const [name, range] of Object.entries(pkg.peerDependencies ?? {})) {
    if (pkg.name === 'ws' && ['bufferutil', 'utf-8-validate'].includes(name) && pkg.peerDependenciesMeta?.[name]?.optional) {
      delete pkg.peerDependencies[name]
      delete pkg.peerDependenciesMeta[name]
      continue
    }
    // Local peers such as selderee are resolved inside the tarball.
    if (!name.startsWith('@deepseek-ai/')) continue
    const actual = target.hostPeers[name]
    if (!actual || !satisfies(actual, range, { includePrerelease: true })) {
      throw new Error(pkg.name + ': incompatible host peer ' + name + '@' + range)
    }
    pkg.peerDependencies[name] = actual
  }
  return pkg
}

// The upload inspector resolves named dependencies, not a relative Board entry.
// Keep the regular npm distribution intact and adapt only the staged copy.
export function boardPackage(input, target, zod) {
  if (input.name !== 'dsh-rs-board' || input.dependencies || input.peerDependencies) {
    throw new Error('Review Board name and dependencies for offline packaging')
  }
  return buildManifest({
    ...input,
    files: [...input.files, 'board-tasks.js', 'LICENSE', 'NOTICE'],
    dependencies: { zod },
    engines: { ...input.engines, dsh: target.dshVersion },
    peerDependencies: {
      '@deepseek-ai/dsh-tools': '*',
      '@deepseek-ai/schemastery': '*',
      '@deepseek-ai/dsh-storage-domain': '*',
    },
  }, target)
}

const host = {
  'cordis.patch.yml': [['name: ./src/board/index.js', 'name: dsh-rs-board']],
  'src/board/native.js': [['../shared/board-tasks.js', './board-tasks.js']],
  'src/host/session-pool.js': [
    ['return await import(specifier)', `if (specifier === DSH_AGENT_PKG) return await import('@deepseek-ai/dsh-agent')
      if (specifier === DSH_FORK_PKG) return await import('@deepseek-ai/dsh-session/fork')
      return undefined`],
  ],
  'src/host/update.js': [
    ['return await import(specifier)', `if (specifier === PLUGIN_OPERATIONS) return await import('@deepseek-ai/dsh-plugin-manager/operations')
    if (specifier === ATOMIC_WRITE) return await import('@deepseek-ai/dsh-atomic-write')
    return null`],
  ],
  'src/host/engine-settings.js': [
    ['await import(PLUGIN_INVENTORY_MODULE)', "await import('@deepseek-ai/dsh-host-plugin-inventory')"],
    ['await import(APP_BOOT_MODULE)', "await import('@deepseek-ai/dsh-app-boot')"],
  ],
  'src/host/plugins/index.js': [
    ['await import(APP_BOOT_MODULE)', "await import('@deepseek-ai/dsh-app-boot')"],
  ],
  'src/host/browser/session.js': [
    ["playwrightUrl ? await import(playwrightUrl) : await import('playwright').catch(() => import('playwright-core'))",
      "await import('playwright-core')"],
  ],
  // The classic DSH client embeds every locale. URL retries only apply to split web builds.
  'src/client/i18n.js': [
    ['bustedUrl ? import(/* @vite-ignore */ bustedUrl) : defaultImport()', 'defaultImport()'],
  ],
}

export const hostFiles = Object.keys(host).filter(file => file.startsWith('src/host/'))

// Playwright's published Node bundle also contains its CLI, Electron, BiDi,
// optional native accelerators, and external plugin loaders. The Bot only
// uses the included Chromium API. Keep its resources relative to the package.
const unavailable = feature => '(() => { throw new Error(' + JSON.stringify(feature + ' unavailable in offline DS Bot') + ') })()'
const bufferAddon = [/if \(!process\.env\.WS_NO_BUFFER_UTIL\) \{[\s\S]*?\n(?:    )?\}(?=\n  \}\n\}\);|\s*$)/g, '']
const utfAddon = [/else if \(!process\.env\.WS_NO_UTF_8_VALIDATE\) \{[\s\S]*?\n(?:    )?\}(?=\n  \}\n\}\);|\s*$)/g, '']
export const vendor = {
  'ws/lib/buffer-util.js': [bufferAddon],
  'ws/lib/validation.js': [utfAddon],
  'playwright-core/lib/utilsBundle.js': [
    bufferAddon, utfAddon,
    ['await import("kerberos")', unavailable('External Kerberos module')],
  ],
  'playwright-core/lib/coreBundle.js': [
    ['require(import_path8.default.join(packageRoot, "package.json"))', 'require("../package.json")'],
    ['require(import_path19.default.join(packageRoot, "browsers.json"))', 'require("../browsers.json")'],
    ['require(libPath("tools", "cli-client", "help.json"))', 'require("./tools/cli-client/help.json")'],
    ...['import_path19.default.join(linkTarget, "browsers.json")', 'import_path50.default.join(browser.referenceDir, "package.json")']
      .map(file => ['require(' + file + ')', 'JSON.parse(require("node:fs").readFileSync(' + file + ', "utf8"))']),
    ['require("chromium-bidi/lib/cjs/bidiMapper/BidiMapper")', unavailable('Chromium BiDi')],
    ['require("chromium-bidi/lib/cjs/cdp/CdpConnection")', unavailable('Chromium BiDi')],
    ['require("electron/index.js")', unavailable('External Electron')],
    ['require(initPage)', unavailable('External page initializer')],
    ['require(descriptor.playwrightLib)', unavailable('External Playwright')],
    // The CLI help code probes unrelated package installations to suggest a removal command.
    [/for \(const pkg of \["playwright", "playwright-chromium", "playwright-firefox", "playwright-webkit"\]\) \{[\s\S]*?require\.resolve\(pkg\);[\s\S]*?\n  \}/g, ''],
  ],
  // Node normally completes these paths with .js. The offline index needs
  // the exact export paths for cross-package submodules.
  'saxes/saxes.js': ['xml/1.0/ed5', 'xml/1.1/ed2', 'xmlns/1.0/ed3'].map(name =>
    ['require("xmlchars/' + name + '")', 'require("xmlchars/' + name + '.js")']),
}

// IMAP uses logger:false. Do not load arbitrary external pino transports.
for (const root of ['real-require', 'thread-stream/node_modules/real-require']) {
  vendor[root + '/src/index.js'] = [[/const realImport =[\s\S]*?(?=module.exports =)/g,
    "function realRequire() { throw new Error('External logging transports unavailable in offline DS Bot') }\nconst realImport = async () => realRequire()\n"]]
}

export function specialize(file, source) {
  for (const [match, replacement] of host[file] ?? vendor[file] ?? []) {
    const count = typeof match === 'string' ? source.split(match).length - 1 : source.match(match)?.length
    if (count !== 1) throw new Error('Review offline build rule for ' + file + ': ' + match)
    source = source.replace(match, () => replacement)
  }
  return source
}
