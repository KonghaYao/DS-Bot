// Boots DS Bot's own web host from this checkout, for local development.
//
// `npm start` builds with Vite and starts Electron: it needs a GUI, a downloaded
// Electron binary, and the ELECTRON_RUN_AS_NODE / sandbox workarounds, and every change
// costs a rebuild. This script forks the same Host (app/src/host.mjs) in plain Node and
// points DSH's own HMR at this checkout's plugin sources, so an edit below ds-bot/
// reloads the plugin in place: the process, its port and its launch URL stay.
//
// Data lives in .local-data/ (gitignored): home/ is DSH_HOME and DS_BOT_HOME,
// userdsh/ is DS_BOT_USER_DSH_HOME. Override with DS_BOT_DATA / DS_BOT_PORT.
//
//   node app/dev-web.mjs
import { fork } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const packageDir = resolve(root, 'ds-bot')
const dataDir = resolve(process.env.DS_BOT_DATA || resolve(root, '.local-data'))
const home = resolve(dataDir, 'home')
const userDsh = resolve(dataDir, 'userdsh')
const port = process.env.DS_BOT_PORT || '56800'

mkdirSync(home, { recursive: true })
mkdirSync(userDsh, { recursive: true })

// DSH replaces a running plugin when a module below its watch roots changes, but the
// roots are profile configuration: dsh-base starts `hmr` with an empty list, so only
// profile changes hot-reload. The dev profile's patch layer (inside the gitignored data
// directory) adds the roots, and mounts the entry that imports the host statically —
// plugin.js imports it lazily (#1237), which hides every host module from HMR.
function watchPackageSources(profileDir) {
  const file = resolve(profileDir, 'cordis.patch.yml')
  const rows = []
  if (!hasRow(file, 'hmr')) {
    rows.push([
      '- id: hmr',
      '  disabled: false',
      '  config:',
      `    base: ${JSON.stringify(`${packageDir}/`)}`,
      '    root: ["."]',
    ].join('\n'))
  }
  if (!hasRow(file, 'bot-dev')) {
    // A patch cannot rename an existing entry (the loader rejects a name mismatch), so
    // the bundle's row is turned off and the dev entry inserted in its place.
    rows.push([
      '- id: bot',
      '  disabled: true',
      '- insert:',
      '    - id: bot-dev',
      '      name: ds-bot/dev/hmr-entry',
      '      config:',
      '        codeMode:',
      '          enabled: false',
    ].join('\n'))
  }
  if (rows.length === 0) {
    console.log(`HMR: watching ${packageDir} (from ${file})`)
    return
  }
  // The patch layer is a top-level YAML array; initProfile scaffolds it as `[]`. Appending
  // keeps whatever the developer put there, and the comment check sees through the
  // scaffold's header when deciding whether the list is empty.
  const existing = read(file)
  const list = existing.split('\n').filter(line => !line.trimStart().startsWith('#')).join('\n').trim()
  const kept = list === '' || list === '[]' ? '' : `${existing.trimEnd()}\n`
  writeFileSync(file, `${kept}${rows.join('\n')}\n`)
  console.log(`HMR: watching ${packageDir} (wrote ${file})`)
}

/** Whether the patch layer already has an entry with this id. */
function hasRow(file, id) {
  return new RegExp(`^\\s*-\\s*id:\\s*${id}\\s*$`, 'mu').test(read(file))
}

/** The file's text, or '' when it does not exist yet. */
function read(file) {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

// The plugin loads from this checkout's real path — DSH's HMR matches edited files
// against the paths Node used to load them, and --preserve-symlinks would keep the
// app/node_modules spelling instead. From the real path the plugin resolves its DSH
// peer packages from ds-bot/node_modules, which the app install supplies; link them in
// like an install would.
function linkPeerPackages() {
  const target = resolve(root, 'app', 'node_modules', '@deepseek-ai')
  const link = resolve(packageDir, 'node_modules', '@deepseek-ai')
  if (existsSync(link)) return
  if (!existsSync(target)) throw new Error(`the app install is missing ${target}`)
  mkdirSync(dirname(link), { recursive: true })
  symlinkSync(relative(dirname(link), target), link, 'dir')
  console.log(`Linked ${link} -> ${target}`)
}

const profileDir = resolve(home, 'profiles', 'ds-bot')
mkdirSync(profileDir, { recursive: true })
linkPeerPackages()
watchPackageSources(profileDir)

const env = {
  ...process.env,
  DSH_HOME: home,
  DS_BOT_HOME: home,
  DS_BOT_USER_DSH_HOME: userDsh,
  DS_BOT_PORT: port,
}
// Started from inside DSH/Electron this process inherits ELECTRON_RUN_AS_NODE; the
// Host must boot as a plain Node process, or its UI builtins are not there.
delete env.ELECTRON_RUN_AS_NODE

const child = fork(resolve(here, 'src', 'host.mjs'), [], {
  execArgv: ['--expose-internals'],
  env,
  stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
})

child.on('message', (message) => {
  if (message?.type === 'ready') {
    console.log(`URL: ${message.url}`)
    console.log(`PID: ${child.pid}`)
    console.log(`DATA: ${dataDir}`)
  } else if (message?.type === 'fatal') {
    console.error(`FATAL: ${message.message ?? 'the host failed to start'}`)
    if (message.diagnostic) console.error(String(message.diagnostic))
  }
})

child.on('error', (error) => {
  console.error(`FATAL: ${error.message}`)
  process.exitCode = 1
})

child.on('exit', (code, signal) => {
  if (signal) console.error(`The host was stopped by ${signal}`)
  process.exit(code ?? (signal ? 1 : 0))
})
