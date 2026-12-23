// Turn every live herdr terminal into its own DS Bot. The sync only uses what the
// last `hc ls` scan reported: it never starts, stops or writes to a terminal, and it
// never deletes a Bot. A Bot made here records where it came from in `bot.herdr` so
// a later sync can follow the same terminal when its address or route changes.
import { ROLE_MAX } from '../constants.js'
import { herdrBotName } from '../../shared/herdr-name.js'
import { splitRef } from '../text.js'

const textOf = value => (typeof value === 'string' ? value.trim() : '')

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

/** The `herdr-sync` channel route: a write, so a read-only window refuses it. */
export function herdrSyncRoutes(rt) {
  return {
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
 * specs the scan built for the live herdr routes.
 */
export async function syncHerdrBots({ rt, state, terminals }) {
  const live = [...(Array.isArray(terminals) ? terminals : [])]
    .sort((a, b) => String(a.address ?? '').localeCompare(String(b.address ?? '')))
  const result = { ok: true, live: live.length, created: [], updated: [], rebound: [], unchanged: 0, failed: [] }
  const bots = () => Object.values(state.bots ?? {}).filter(bot => bot !== null && typeof bot === 'object')
  const routeOfBot = (bot) => {
    const ref = bot?.model ?? bot?.appliedModel
    if (typeof ref !== 'string' || ref === '') return undefined
    return splitRef(ref)?.provider ?? ref
  }
  const liveRoutes = new Set(live.map(spec => spec?.route).filter(route => typeof route === 'string'))
  const claimed = new Set()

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

  for (const spec of live) {
    try {
      const meta = herdrMetaOf(spec)
      if (meta === undefined) throw new Error('terminal is missing its address, agent, or route')
      const bound = bots().find(bot => routeOfBot(bot) === spec.route)
      if (bound !== undefined) {
        const current = cleanHerdrMeta(bound.herdr)
        if (current !== undefined && JSON.stringify(current) !== JSON.stringify(meta)) {
          await rt.updateBot(bound.id, { herdr: meta })
          result.updated.push(bound.name)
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
        await rt.updateBot(orphan.id, {
          model: `${spec.route}/default`,
          effort: null,
          changeEngine: true,
          herdr: meta,
        })
        claimed.add(orphan.id)
        result.rebound.push(orphan.name)
        continue
      }
      const bot = await rt.createBot({
        name: herdrBotName({ bots: bots() }, { name: `Herdr · ${spec.address} · ${spec.agent}`, address: spec.address }),
        role: herdrRoleOf(spec.agent),
        instructions: herdrInstructionsOf(spec),
        model: `${spec.route}/default`,
        effort: null,
        agentPreset: null,
        silent: true,
        herdr: meta,
      })
      result.created.push(bot.name)
    } catch (error) {
      result.failed.push({ address: String(spec?.address ?? ''), error: String(error?.message ?? error) })
    }
  }
  return result
}
