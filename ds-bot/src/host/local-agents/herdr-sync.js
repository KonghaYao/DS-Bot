// Turn every live herdr terminal into its own DS Bot. The sync only uses what the
// last `hc ls` scan reported: it never starts, stops or writes to a terminal. A Bot
// made here records where it came from in `bot.herdr` so a later sync can follow the
// same terminal when its address or route changes, and remove it once its terminal
// is confirmed gone on a connected machine.
import { ROLE_MAX } from '../constants.js'
import { herdrBotName, herdrLegacyBaseNames } from '../../shared/herdr-name.js'
import { splitRef } from '../text.js'
import { HERDR_ROUTE_PREFIX } from './engines.js'

const textOf = value => (typeof value === 'string' ? value.trim() : '')

/** The remote machine an address belongs to, or '' for this host. */
export function herdrMachineOfAddress(address) {
  const text = textOf(address)
  const slash = text.indexOf('/')
  return slash > 0 ? text.slice(0, slash).toLowerCase() : ''
}

/** Whether the machine an address belongs to is confirmed connected by the scan. */
export function herdrMachineConnected(address, machines) {
  const machine = herdrMachineOfAddress(address)
  // This host answered `hc ls`, so its own terminals are confirmed by a successful scan.
  if (machine === '') return true
  const list = Array.isArray(machines) ? machines : []
  const entry = list.find(item => textOf(item?.name).toLowerCase() === machine)
  return textOf(entry?.state).toLowerCase() === 'connected'
}

/** Normalized `bot.herdr` metadata, or undefined when the value is not one. */
export function cleanHerdrMeta(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const { agent, address, route, cwd, where } = value
  if (textOf(agent) === '' || textOf(address) === '' || textOf(route) === '') return undefined
  if (cwd !== undefined && typeof cwd !== 'string') return undefined
  if (where !== undefined && typeof where !== 'string') return undefined
  return {
    agent: textOf(agent),
    address: textOf(address),
    route: textOf(route),
    cwd: typeof cwd === 'string' ? cwd.trim() : '',
    where: typeof where === 'string' ? where.trim() : '',
  }
}

export function herdrMetaOf(spec) {
  return cleanHerdrMeta({
    agent: spec?.agent,
    address: spec?.address,
    route: spec?.route,
    cwd: spec?.cwd,
    where: spec?.where,
  })
}

export const herdrRoleOf = agent => `Herdr ${textOf(agent) || 'herdr'} agent`.slice(0, ROLE_MAX)

export function herdrInstructionsOf({ address, where, agent, cwd } = {}) {
  const place = textOf(where)
  const dir = textOf(cwd)
  const agentName = textOf(agent) || 'herdr'
  const terminalLabel = place === '' ? `${textOf(address)} ` : `${textOf(address)}（${place}）`
  return `你是运行在 herdr 终端 ${terminalLabel}里的 ${agentName} agent，通过 hc 桥接进 DS Bot。你的聊天消息会被粘贴到这个终端，回复来自终端屏幕。${dir === '' ? '' : `\n终端工作目录：${dir}。`}\n\n回答保持简短直接，先给结论再说细节；涉及命令或文件时给出路径。不要假装自己拥有 DS Bot 工具或文件权限，你的能力来自 ${agentName} 终端本身。`
}

/**
 * The herdr channel routes: `herdr-live` is a read-only refresh of live state;
 * `herdr-sync` is a write, so a read-only window refuses it.
 */
export function herdrSyncRoutes(rt) {
  return {
    'herdr-live': {
      readOnly: true,
      handler: async () => {
        await rt.load()
        return await rt.localAgentsEndpoint('herdr-live', {})
      },
    },
    'herdr-sync': {
      handler: async () => {
        await rt.load()
        return await rt.localAgentsEndpoint('herdr-sync', {})
      },
    },
  }
}

/**
 * Bind the live terminals to Bots and report what changed. `terminals` are the
 * specs the scan built for the live herdr routes, `machines` the connection
 * states from the same scan, and `scanOk` false guarantees no changes or removals.
 */
export async function syncHerdrBots({ rt, state, terminals, machines, scanOk = true }) {
  const live = [...(Array.isArray(terminals) ? terminals : [])]
    .sort((a, b) => String(a.address ?? '').localeCompare(String(b.address ?? '')))
  const result = { ok: true, live: live.length, created: [], updated: [], rebound: [], removed: [], unchanged: 0, failed: [] }
  if (scanOk !== true) return { ...result, ok: false, error: 'Herdr scan failed; no changes were made' }
  const bots = () => Object.values(state.bots ?? {}).filter(bot => bot !== null && typeof bot === 'object')
  const routeOfBot = (bot) => {
    const ref = bot?.model ?? bot?.appliedModel
    if (typeof ref !== 'string' || ref === '') return undefined
    return splitRef(ref)?.provider ?? ref
  }
  const liveRoutes = new Set(live.map(spec => spec?.route).filter(route => typeof route === 'string'))
  const liveAddresses = new Set(live.map(spec => textOf(spec?.address)).filter(address => address !== ''))
  const claimed = new Set()
  const handled = new Set()

  // An orphan is a Bot this sync made (it carries herdr metadata and still runs on
  // that recorded route) whose terminal is gone from the live set. Bots without that
  // metadata, such as ones created by hand before the sync existed, are left alone.
  const orphanMetaOf = (bot) => {
    if (claimed.has(bot.id)) return undefined
    const meta = cleanHerdrMeta(bot.herdr)
    if (meta === undefined) return undefined
    const route = routeOfBot(bot)
    if (route === undefined || liveRoutes.has(route) || route !== meta.route) return undefined
    return meta
  }
  const samePlace = (meta, spec) => meta.agent === textOf(spec.agent) && meta.cwd === textOf(spec.cwd)
  // Older syncs named Bots with the harness first and the address or terminal after
  // it (`peri · pclab2/t1n`, `peri · t1n`, `herdr · t4`). Only a Bot still carrying
  // one of those automatic names (or its freshBotName suffix) is renamed; a name the
  // user chose stays.
  const legacyAutoName = (name, meta) => {
    const text = String(name ?? '')
    const descriptor = { name: `Herdr · ${meta.address} · ${meta.agent}`, address: meta.address }
    return herdrLegacyBaseNames(descriptor).some((base) => {
      const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      return new RegExp(`^${escaped}(?: \\d+)?$`).test(text)
    })
  }
  const migratedNameOf = (bot, meta, spec) => {
    if (!legacyAutoName(bot.name, meta)) return undefined
    return herdrBotName(
      { bots: bots().filter(other => other.id !== bot.id) },
      { name: `Herdr · ${spec.address} · ${spec.agent}`, address: spec.address, where: spec.where },
    )
  }

  for (const spec of live) {
    try {
      const meta = herdrMetaOf(spec)
      if (meta === undefined) throw new Error('terminal is missing its address, agent, or route')
      const bound = bots().find(bot => routeOfBot(bot) === spec.route)
      if (bound !== undefined) {
        handled.add(bound.id)
        const current = cleanHerdrMeta(bound.herdr)
        const patch = {}
        if (current !== undefined && JSON.stringify(current) !== JSON.stringify(meta)) patch.herdr = meta
        if (current !== undefined) {
          const nextName = migratedNameOf(bound, current, spec)
          if (nextName !== undefined && nextName !== bound.name) patch.name = nextName
        }
        if (Object.keys(patch).length > 0) {
          await rt.updateBot(bound.id, patch)
          result.updated.push(patch.name ?? bound.name)
        } else {
          result.unchanged += 1
        }
        continue
      }
      const orphans = bots()
        .map(bot => ({ bot, meta: orphanMetaOf(bot) }))
        .filter(entry => entry.meta !== undefined && samePlace(entry.meta, spec))
      const twins = live.filter(other => textOf(other.agent) === meta.agent && textOf(other.cwd) === meta.cwd)
      const orphan = orphans.length === 1 && twins.length === 1 ? orphans[0].bot : undefined
      if (orphan !== undefined) {
        const current = cleanHerdrMeta(orphan.herdr)
        const nextName = migratedNameOf(orphan, current, spec)
        const patch = {
          model: `${spec.route}/default`,
          effort: null,
          changeEngine: true,
          herdr: meta,
        }
        if (nextName !== undefined && nextName !== orphan.name) patch.name = nextName
        await rt.updateBot(orphan.id, patch)
        claimed.add(orphan.id)
        handled.add(orphan.id)
        result.rebound.push(nextName ?? orphan.name)
        continue
      }
      const bot = await rt.createBot({
        name: herdrBotName({ bots: bots() }, { name: `Herdr · ${spec.address} · ${spec.agent}`, address: spec.address, where: spec.where }),
        role: herdrRoleOf(spec.agent),
        instructions: herdrInstructionsOf(spec),
        model: `${spec.route}/default`,
        effort: null,
        agentPreset: null,
        silent: true,
        herdr: meta,
      })
      handled.add(bot.id)
      result.created.push(bot.name)
    } catch (error) {
      result.failed.push({ address: String(spec?.address ?? ''), error: String(error?.message ?? error) })
    }
  }

  // Mirrored Bots whose terminal is gone on a connected machine are removed. Main
  // Bots, non-herdr Bots and Bots on a disconnected/unconfirmed machine stay.
  const isMainBot = bot => (Array.isArray(state.mainBotIds) && state.mainBotIds.includes(bot.id))
    || (typeof rt.isMain === 'function' && rt.isMain(bot.id) === true)
  const removalCandidates = []
  for (const bot of bots()) {
    if (handled.has(bot.id) || claimed.has(bot.id) || isMainBot(bot)) continue
    const meta = cleanHerdrMeta(bot.herdr)
    if (meta === undefined) continue
    const route = routeOfBot(bot)
    if (typeof route !== 'string' || !route.startsWith(HERDR_ROUTE_PREFIX)) continue
    if (liveRoutes.has(route) || liveAddresses.has(meta.address)) continue
    if (!herdrMachineConnected(meta.address, machines)) continue
    removalCandidates.push({ bot, meta })
  }
  removalCandidates.sort((a, b) => `${a.meta.address}\u0000${a.meta.agent}\u0000${String(a.bot.id)}`
    .localeCompare(`${b.meta.address}\u0000${b.meta.agent}\u0000${String(b.bot.id)}`))
  const removedIds = new Set()
  for (const { bot, meta } of removalCandidates) {
    try {
      await rt.deleteBot(bot.id)
      removedIds.add(bot.id)
      result.removed.push(bot.name)
    } catch (error) {
      result.failed.push({ address: meta.address, error: String(error?.message ?? error) })
    }
  }

  // Bots whose terminal is offline still carry the old automatic name; rename them
  // too, in a stable order, unless the user chose the name or the Bot is not hers.
  const offline = bots()
    .filter((bot) => {
      if (handled.has(bot.id) || removedIds.has(bot.id)) return false
      const meta = cleanHerdrMeta(bot.herdr)
      if (meta === undefined) return false
      const route = routeOfBot(bot)
      if (route === undefined || liveRoutes.has(route) || route !== meta.route) return false
      return legacyAutoName(bot.name, meta)
    })
    .sort((a, b) => {
      const metaA = cleanHerdrMeta(a.herdr)
      const metaB = cleanHerdrMeta(b.herdr)
      return `${metaA.address}\u0000${metaA.agent}\u0000${String(a.id)}`
        .localeCompare(`${metaB.address}\u0000${metaB.agent}\u0000${String(b.id)}`)
    })
  for (const bot of offline) {
    const meta = cleanHerdrMeta(bot.herdr)
    try {
      const nextName = migratedNameOf(bot, meta, { address: meta.address, agent: meta.agent, where: meta.where })
      if (nextName === undefined || nextName === bot.name) continue
      await rt.updateBot(bot.id, { name: nextName })
      result.updated.push(nextName)
    } catch (error) {
      result.failed.push({ address: meta.address, error: String(error?.message ?? error) })
    }
  }
  return result
}
