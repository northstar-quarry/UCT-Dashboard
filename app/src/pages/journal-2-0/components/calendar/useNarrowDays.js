import { useLayoutEffect, useState } from 'react'

/** The widths (px) under which a day has no room for "+$11,280.01", and none for "+$111,280" either (a tablet, a small card). */
const DAY_FULL = 126
const DAY_WHOLE = 88

/**
 * How narrow a weekday of this grid of days is (its `nth` child): '', 'narrow' (its amount is whole dollars) or 'tight' (a short
 * one, a phone). `columns` is what the columns go by while the grid keeps its width (a weekend with trades takes its full share):
 * when it changes they are measured again.
 */
export default function useNarrowDays(ref, nth, columns) {
  const [narrow, setNarrow] = useState('')
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver !== 'function') return undefined
    const read = () => { const w = el.children[nth]?.offsetWidth || DAY_FULL; setNarrow(w >= DAY_FULL ? '' : w >= DAY_WHOLE ? 'narrow' : 'tight') }
    const ro = new ResizeObserver(read)
    ro.observe(el)
    read()
    return () => ro.disconnect()
  }, [ref, nth, columns])
  return narrow
}
