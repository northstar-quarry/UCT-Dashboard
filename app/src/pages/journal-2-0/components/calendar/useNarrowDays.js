import { useLayoutEffect, useState } from 'react'

/** A day narrower than this (px) has no room for "+$11,280.01": its amount is whole dollars (a tablet, a small card). */
export const DAY_FULL = 126

/** Is a weekday of this grid of days (its `nth` child) too narrow for an amount with cents? */
export default function useNarrowDays(ref, nth) {
  const [narrow, setNarrow] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver !== 'function') return undefined
    const read = () => { const w = el.children[nth]?.offsetWidth || 0; setNarrow(w > 0 && w < DAY_FULL) }
    const ro = new ResizeObserver(read)
    ro.observe(el)
    read()
    return () => ro.disconnect()
  }, [ref, nth])
  return narrow
}
