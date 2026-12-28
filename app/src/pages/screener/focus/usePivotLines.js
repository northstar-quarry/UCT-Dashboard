// The row's pivot, titled for the pattern it belongs to ("Flat base pivot"), and hidden once the row's bars
// are stale (setupLine.pivotLine). Primitives into the memo, so a tick never rebuilds the lines.
import { useMemo } from 'react'
import { useThemeInk } from '../../../lib/theme'
import { pivotLine } from './setupLine'

// The chart draws on canvas, where CSS variables do not reach: the pivot line reads --ut-gold through the theme.
const PIVOT_INK = { pivot: ['--ut-gold', '#dcbb5e'] }
/** The same line for ANY row of a list, for a board's charts: `(ticker) => lines | null`, one function while the list stands. A
 *  chart draws the next stock out of sight before it is picked, so it is handed that stock's line then, not at the pick; and a
 *  step down the list hands no chart anything new. The same line is always the same array. */
export function usePivotLinesOf(rows, structures) {
  const ink = useThemeInk(PIVOT_INK)
  return useMemo(() => {
    const byTicker = new Map((rows || []).map(r => [r.ticker, r]))
    const made = new Map()
    return ticker => {
      const row = byTicker.get(ticker), line = row ? pivotLine(row, structures || undefined, Date.now()) : null
      if (!line) return null
      const key = `${ticker}|${line.price}|${line.title}`
      if (!made.has(key)) made.set(key, [{ price: line.price, color: ink.pivot, title: line.title }])
      return made.get(key)
    }
  }, [rows, structures, ink.pivot])
}

export default function usePivotLines(row, structures, now) {
  const ink = useThemeInk(PIVOT_INK)
  // eslint-disable-next-line react-hooks/purity -- whether the bars are stale is a question about now
  const line = row ? pivotLine(row, structures, now ?? Date.now()) : null
  const linePx = line?.price
  const lineTitle = line?.title
  return useMemo(() => (Number.isFinite(linePx)
    ? [{ price: linePx, color: ink.pivot, title: lineTitle }] : []), [linePx, lineTitle, ink.pivot])
}
