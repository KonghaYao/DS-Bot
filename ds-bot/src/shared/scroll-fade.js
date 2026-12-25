// Edge scroll-fade measurement shared by the eager scroll boxes and the lazy scroll-fade hook.
export function measureScrollFade(el, axis = 'y', threshold = 2) {
  if (!el) return ''
  if (axis === 'x') {
    const max = (el.scrollWidth ?? 0) - (el.clientWidth ?? 0)
    if (max <= threshold) return ''
    const pos = Math.abs(el.scrollLeft ?? 0)
    const start = pos > threshold
    const end = pos < max - threshold
    return start && end ? 'both' : start ? 'start' : end ? 'end' : ''
  }
  const max = (el.scrollHeight ?? 0) - (el.clientHeight ?? 0)
  if (max <= threshold) return ''
  const top = (el.scrollTop ?? 0) > threshold
  const bottom = (el.scrollTop ?? 0) < max - threshold
  return top && bottom ? 'both' : top ? 'top' : bottom ? 'bottom' : ''
}
