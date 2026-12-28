// The rows of a book in their order, and how many of them are drawn. All of them are sorted; the first hundred stand there, and more
// come as the end of the list comes into sight. So a heading sorts the whole book, not the page that happens to be open, and there
// are no pages to turn.
import { useCallback, useMemo, useRef, useState } from 'react'
import { useGridSort } from '../../../lib/presentation/dataGrid'

export const STEP = 100

/** useGridSort's answer (`rule`: its options, written once outside a component), with `drawn`: the rows to draw now, and `more`:
 *  what <MoreRows> under them needs, or null when they are all there. */
export default function useBookRows(rows, rule) {
  const grid = useGridSort(rows, rule)
  const [upTo, setUpTo] = useState(STEP)
  const watch = useRef(null)
  const add = useCallback(() => setUpTo((n) => n + STEP), [])
  const end = useCallback((el) => {
    watch.current?.disconnect()
    watch.current = null
    if (!el || typeof IntersectionObserver === 'undefined') return
    watch.current = new IntersectionObserver((seen) => { if (seen.some((x) => x.isIntersecting)) add() })
    watch.current.observe(el)
  }, [add])
  const { sorted } = grid
  const drawn = useMemo(() => (sorted.length > upTo ? sorted.slice(0, upTo) : sorted), [sorted, upTo])
  return { ...grid, drawn, more: sorted.length > upTo ? { upTo, end, add } : null }
}
