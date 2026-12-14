// Boots DS Bot's own web host from this checkout, for local development.
//
// `npm start` builds with Vite and starts Electron: it needs a GUI, a downloaded
// Electron binary, and the ELECTRON_RUN_AS_NODE / sandbox workarounds, and a restart
// costs a rebuild. This script forks the same Host (app/src/host.mjs) in plain Node,
// so a source edit under ds-bot/ is picked up by the next restart through the
// app/node_modules/ds-bot symlink.
//
// Data lives in .local-data/ (gitignored): home/ is DSH_HOME and DS_BOT_HOME,
// userdsh/ is DS_BOT_USER_DSH_HOME. Override with DS_BOT_DATA / DS_BOT_PORT.
//
//   node app/dev-web.mjs
import { fork } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const dataDir = resolve(process.env.DS_BOT_DATA || resolve(root, '.local-data'))
const home = resolve(dataDir, 'home')
const userDsh = resolve(dataDir, 'userdsh')
const port = process.env.DS_BOT_PORT || '56800'

mkdirSync(home, { recursive: true })
mkdirSync(userDsh, { recursive: true })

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
  execArgv: ['--expose-internals', '--preserve-symlinks'],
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
