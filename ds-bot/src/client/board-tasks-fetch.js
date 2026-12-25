// Read Board tasks from the Board plugin's same-origin read route. Shared by the
// Task chain panel and the Thread map todo-to-task linker.

export const BOARD_TASKS_ROUTE = 'api/rs-board.read'
export const BOARD_TASKS_LIMIT = 200
export const BOARD_TASKS_MAX_PAGES = 10
export const BOARD_TASKS_MAX_ROWS = 2000

/** Read every page of Board tasks (up to 10 pages / 2000 rows) from the Board plugin. */
export async function fetchBoardTasks(signal) {
  if (typeof fetch !== 'function') throw new Error('fetch is unavailable')
  const rows = []
  const seen = new Set()
  let cursor = null
  for (let page = 0; page < BOARD_TASKS_MAX_PAGES; page += 1) {
    const params = new URLSearchParams({ view: 'tasks', state: 'all', limit: String(BOARD_TASKS_LIMIT) })
    if (cursor !== null) params.set('cursor', cursor)
    const response = await fetch(`${BOARD_TASKS_ROUTE}?${params}`, {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { accept: 'application/json' },
      signal,
    })
    if (!response || response.ok !== true) throw new Error(`HTTP ${response?.status ?? 0}`)
    let data
    try {
      data = await response.json()
    } catch {
      throw new Error('Invalid JSON')
    }
    const tasks = Array.isArray(data?.tasks) ? data.tasks : []
    for (const row of tasks) {
      const rawId = row?.message?.id
      if (rawId === null || rawId === undefined) continue
      const id = String(rawId)
      if (seen.has(id)) continue
      seen.add(id)
      rows.push(row)
      if (rows.length >= BOARD_TASKS_MAX_ROWS) break
    }
    if (rows.length >= BOARD_TASKS_MAX_ROWS) break
    const rawCursor = data?.cursor
    const next = rawCursor === null || rawCursor === undefined || rawCursor === '' ? null : String(rawCursor)
    if (tasks.length !== BOARD_TASKS_LIMIT || next === null || next === cursor) break
    cursor = next
  }
  return rows
}

export const BOARD_TASK_ARCHIVE_ROUTE = 'api/rs-board.archive'

/** Acknowledge a completed Board task by archiving it through the same-origin route. */
export async function archiveBoardTask(id) {
  if (typeof fetch !== 'function') throw new Error('fetch is unavailable')
  const taskId = typeof id === 'string' ? id.trim() : ''
  if (taskId === '') throw new Error('Missing task id')
  const response = await fetch(BOARD_TASK_ARCHIVE_ROUTE, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ id: taskId }),
  })
  let data = null
  try { data = await response?.json?.() } catch { data = null }
  if (!response || response.ok !== true || data === null || typeof data !== 'object' || data.ok !== true) {
    const message = typeof data?.error === 'string' && data.error.trim() !== '' ? data.error.trim() : `HTTP ${response?.status ?? 0}`
    throw new Error(message)
  }
  return data
}
