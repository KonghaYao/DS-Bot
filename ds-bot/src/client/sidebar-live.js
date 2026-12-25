// One subscription for the sidebar's two silent pollers: open Board tasks for the
// worker rows, and live herdr terminal status for the Servers rows. Loaded lazily by
// the sidebar bridge so neither poller nor its mapping reaches the eager bundle.
import { watchSidebarTasks } from './sidebar-tasks.js'
import { watchHerdrLive } from './sidebar-herdr-live.js'
export { renderSectionTasks } from './sidebar-tasks.js'

export function watchSidebarLive(listener, options = {}) {
  let tasks = {}
  let herdr = {}
  let last = ''
  const emit = () => {
    const snapshot = [tasks, herdr]
    const key = JSON.stringify(snapshot)
    if (key === last) return
    last = key
    listener(snapshot)
  }
  const stopTasks = watchSidebarTasks((next) => { tasks = next; emit() }, options.tasks ?? options)
  const stopHerdr = watchHerdrLive((next) => { herdr = next; emit() }, options.herdr ?? options)
  return () => {
    stopTasks()
    stopHerdr()
  }
}
