// Only the authenticated Bot channel can start a job. The read-only summary
// carries its progress across tab switches, reconnects and browser reloads.
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { chmod, link, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { lightflowAsset } from '../../shared/lightflow-release.js'
import { readSummary, resetSummary } from './summary.js'

const run = promisify(execFile)
const host = process.platform + '-' + process.arch
const maxBytes = 48 * 1024 * 1024
const clients = new Map()
const jobs = new WeakMap()

export function bindLightflow(client) {
  const setupId = randomUUID()
  clients.set(client, setupId)
  return () => {
    if (clients.get(client) === setupId) clients.delete(client)
  }
}

export function setupSummary(client) {
  // Only the machine running DSH determines support, regardless of the browser.
  if (client.platform === 'win32') return { running: false, reason: 'unsupported-windows', canInstall: false }
  const setupId = clients.get(client)
  const job = jobs.get(client)
  if (job?.busy) return { running: false, reason: job.reason, host, setupId, setup: job }
  const summary = readSummary(client)
  if (summary.running) return summary
  const supported = summary.reason === 'missing' && client.binary === 'lightflow' && lightflowAsset(host) !== null
  return { ...summary, canInstall: supported, setupId, setup: job }
}

async function download(asset, report, fetchArchive) {
  const response = await fetchArchive(asset.url, { signal: AbortSignal.timeout(120000), referrerPolicy: 'no-referrer' })
  if (!response.ok || !response.body) throw new Error('GitHub HTTP ' + response.status)
  const total = Number(response.headers.get('content-length'))
  const hash = createHash('sha256')
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > maxBytes) throw new Error('Archive exceeds 48 MiB')
    hash.update(chunk)
    chunks.push(chunk)
    report('download', total > 0 ? Math.min(100, Math.floor(size / total * 100)) : null)
  }
  report('verify')
  if (hash.digest('hex') !== asset.sha) throw new Error('SHA-256 mismatch')
  return Buffer.concat(chunks, size)
}

export async function installRelease(asset, report, { home = homedir(), fetchArchive = fetch } = {}) {
  report('download')
  const archive = await download(asset, report, fetchArchive)
  report('install')
  const directory = join(home, '.local', 'bin')
  await mkdir(directory, { recursive: true })
  const temp = await mkdtemp(join(directory, '.lightflow-'))
  try {
    const file = join(temp, 'lightflow')
    await writeFile(join(temp, 'release.tar.gz'), archive)
    await run('tar', ['-xzf', 'release.tar.gz', 'lightflow'], {
      cwd: temp, timeout: 30000, env: { PATH: '/usr/bin:/bin' },
    })
    await chmod(file, 0o755)
    // Publish atomically and fail if an existing file or symlink owns the name.
    await link(file, join(directory, 'lightflow'))
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

async function activate(client) {
  const args = ['--json', ...(client.dataDir ? ['--data-dir', client.dataDir] : [])]
  const opts = { timeout: 30000, maxBuffer: 10 * 1024 * 1024 }
  await run(client.binary, [...args, 'workflow', 'list'], opts)
  const { stdout } = await run(client.binary, [...args, 'status'], opts)
  if (JSON.parse(stdout)?.status !== 'ok') throw new Error('Lightflow did not report a healthy service')
}

function diagnostic(error) {
  // Avoid dumping subprocess arguments, host directories or signed download URLs.
  const detail = error?.stderr || error?.cause?.code || error?.message || 'Unknown error'
  const message = String(detail).replaceAll(homedir(), '~').replace(/https?:\/\/\S+/g, '[URL]').slice(0, 1500).trim()
  return error?.code && !message.startsWith(error.code) ? `${error.code} ${message}` : message
}

export function startSetup(client, { install = installRelease, start = activate } = {}) {
  const current = jobs.get(client)
  if (current?.busy) return current
  resetSummary(client)
  const state = setupSummary(client)
  if (!state.canInstall && state.reason !== 'stopped') {
    throw Object.assign(new Error('Refresh Lightflow before installing.'), { code: 'bot/refused' })
  }
  const job = { busy: true, reason: state.reason, log: [] }
  jobs.set(client, job)
  const report = (step, percent = null) => {
    if (job.step !== step) job.log.push(step)
    job.step = step
    job.percent = percent
  }
  const execute = async () => {
    try {
      if (state.canInstall) await install(lightflowAsset(host), report)
      report('start')
      await start(client)
      jobs.delete(client)
    } catch (error) {
      job.error = diagnostic(error)
    } finally {
      job.busy = false
      resetSummary(client)
    }
  }
  void execute()
  return job
}

export function lightflowRoutes() {
  return {
    'lightflow-install': {
      handler: ({ remote, meta, body }) => {
        // Mothership forwards Content-Type but strips Origin and Fetch Metadata.
        // Require the active panel's no-store summary proof even on direct connections.
        const headers = meta?.lightflowHeaders
        const site = headers?.get('sec-fetch-site')
        const origin = headers?.get('origin')
        // DSH may use an internal request URL while preserving the browser's Host.
        const authority = headers?.get('host')
        const direct = site === 'same-origin' && authority
          && (origin === 'https://' + authority || origin === 'http://' + authority)
        const type = headers?.get('content-type')?.split(';')[0].trim().toLowerCase()
        if (remote || type !== 'application/json' || (site !== null && site !== 'same-origin')
          || (origin !== null && origin !== meta.requestOrigin && !direct)
          || !body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => key !== 'setupId')) {
          throw Object.assign(new Error('Lightflow setup requires a local workspace request.'), { code: 'bot/forbidden' })
        }
        const [client, setupId] = clients.entries().next().value ?? []
        if (clients.size !== 1 || body.setupId !== setupId) {
          throw Object.assign(new Error('Refresh the Lightflow panel and try again.'), { code: 'bot/stale' })
        }
        return startSetup(client)
      },
    },
  }
}
