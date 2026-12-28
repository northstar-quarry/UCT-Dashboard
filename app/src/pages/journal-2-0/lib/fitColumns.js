// A table on a card shows the columns the card has room for. Without this the last ones were cut off at the card's edge,
// halfway through a figure, and had to be scrolled to sideways.
// Measured, not guessed: the columns are drawn, and while the table is wider than its box the least needed one is left
// out, before anything is painted. They come back as the card gets wider. In jsdom every width is 0, so nothing is left out.
import { useLayoutEffect, useRef, useState } from 'react'

/** The columns to draw when the first `n` of `spare` (the least needed first) are left out. */
export function withoutSpare(columns, spare, n) {
  const have = spare.filter(k => columns.some(c => c.key === k))
  const out = new Set(have.slice(0, n))
  return { shown: columns.filter(c => !out.has(c.key)), out: have.slice(0, n), most: have.length }
}

/** `box`: a ref to the box the table stands in. `spare`: column keys, the least needed first. `on`: false draws them all. */
export default function useFitColumns(box, columns, spare, on = true) {
  const [n, setN] = useState(0)
  const [width, setWidth] = useState(0)
  const need = useRef([])                  // the width it took with this many left out
  const known = useRef('')
  const { shown, out, most } = withoutSpare(columns, on ? spare : [], n)
  const drawn = on && shown.length > 0
  useLayoutEffect(() => {
    const el = box.current
    if (!drawn || !el || typeof ResizeObserver === 'undefined') return undefined
    const seen = new ResizeObserver(() => setWidth(el.clientWidth))
    seen.observe(el)
    return () => seen.disconnect()
  }, [box, drawn])
  // Every time it is drawn: a longer figure can arrive with any price. (It draws again before the first paint, by design:
  // how many columns fit is only known once they are drawn.)
  // ⛔ The table's own width, never the box's `scrollWidth`: on touch the room a finger has round a row's menu button reaches past
  // the edge, so the box always had something sticking out, and a tablet's open book was left with two columns (2026-12-28).
  /* eslint-disable react-hooks/set-state-in-effect */
  useLayoutEffect(() => {
    const el = box.current
    if (!on || !el) return
    const key = columns.map(c => c.key).join()
    if (known.current !== key) { known.current = key; need.current = [] }
    const room = el.clientWidth
    const takes = el.querySelector('table')?.offsetWidth
    if (!room || !takes) return
    if (takes > room + 1) {
      need.current[n] = takes
      if (n < most) setN(n + 1)
    } else if (n > 0 && need.current[n - 1] !== undefined && room >= need.current[n - 1] + 8) setN(n - 1)
    else if (n > most) setN(most)
  })
  /* eslint-enable react-hooks/set-state-in-effect */
  return { shown, out, width }
}
