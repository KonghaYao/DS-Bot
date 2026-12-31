// Modified for WeBots from DS Bot under Apache-2.0. See NOTICE.
// Edge scroll-fade measurement and React hook (`measureScrollFade`, `useScrollFade`).
// Kept independent from heavy popover/menu carriers so `select-menu.js` and settings
// strips can apply scroll-edge masks without pulling menu code into eager bundles.
import { useLayoutEffect } from 'react'

import { measureScrollFade } from '../../shared/scroll-fade.js'
export { measureScrollFade }

// Keeps `data-fade` (vertical) or `data-fade-x` (horizontal) synced on a scrollable element
// so CSS can apply edge fade masks only where clipped content exists. Re-measures on scroll,
// element/child resize, DOM child/text mutations, and `syncKey` changes (e.g. element tag swap).
export function useScrollFade(ref, { axis = 'y', active = true, threshold = 2, syncKey = null } = {}) {
  useLayoutEffect(() => {
    if (!active) return undefined
    const el = ref?.current
    if (!el) return undefined
    const attr = axis === 'x' ? 'data-fade-x' : 'data-fade'
    const sync = () => {
      const next = measureScrollFade(el, axis, threshold)
      if (next) el.setAttribute?.(attr, next)
      else el.removeAttribute?.(attr)
    }
    const observed = new WeakSet()
    let resizeObserver = null
    const observeChildren = () => {
      if (!resizeObserver) return
      for (const child of el.children ?? []) {
        if (!child || typeof child !== 'object' || observed.has(child)) continue
        observed.add(child)
        resizeObserver.observe(child)
      }
    }
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(sync)
      resizeObserver.observe(el)
      observeChildren()
    }
    let mutationObserver = null
    if (typeof MutationObserver === 'function') {
      mutationObserver = new MutationObserver(() => {
        observeChildren()
        sync()
      })
      mutationObserver.observe(el, { childList: true, subtree: true, characterData: true })
    }
    sync()
    el.addEventListener?.('scroll', sync, { passive: true })
    return () => {
      el.removeEventListener?.('scroll', sync)
      resizeObserver?.disconnect()
      mutationObserver?.disconnect()
    }
  }, [ref, axis, active, threshold, syncKey])
}
