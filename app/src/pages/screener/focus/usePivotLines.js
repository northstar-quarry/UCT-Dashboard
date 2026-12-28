// The row's pivot, titled for the pattern it belongs to ("Flat base pivot"), and hidden once the row's bars
// are stale (setupLine.pivotLine). Primitives into the memo, so a tick never rebuilds the lines.
import { useMemo, useState } from 'react'
import { useThemeInk } from '../../../lib/theme'
import { pivotLine } from './setupLine'

// The chart draws on canvas, where CSS variables do not reach: the pivot line reads --ut-gold through the theme.
const PIVOT_INK = { pivot: ['--ut-gold', '#dcbb5e'] }
/** The same line for ANY row of a list, for a board's charts: `(ticker) => lines | null`. A chart draws the next stock out of sight
 *  before it is picked, so it is handed that stock's line then, not at the pick; and a step down the list hands no chart
 *  anything new.
 *  ⛔ A REFRESH OF THE LIST CHANGES NOTHING HERE UNLESS A PIVOT DID. In a session the list is a new array every 15 s; a new function
 *  renders every chart widget on the colour, and a new array of lines is a chart's whole update wherever nothing above it compares
 *  them by what they say (the pane does: chart/pane/samePaneProps.js). So a line is one array for as long as it says the same
 *  (`made`, for the hook's life), and the function is one function while no row's pivot moved. */
const pivotFields = r => [r.ticker, r.base_pivot_px, r.base_pivot_of, r.base_render, r.bars_asof].join('|') // all that pivotLine reads off a row
export function usePivotLinesOf(rows, structures) {
  const ink = useThemeInk(PIVOT_INK).pivot
  const pivots = useMemo(() => (rows || []).filter(r => Number.isFinite(r.base_pivot_px)).map(pivotFields).join('\n'), [rows])
  const [made] = useState(() => new Map()) // ticker -> { says, lines }: the line it was last handed
  return useMemo(() => {
    const byTicker = new Map((rows || []).map(r => [r.ticker, r]))
    return ticker => {
      const row = byTicker.get(ticker), line = row ? pivotLine(row, structures || undefined, Date.now()) : null
      if (!line) return null
      const says = `${line.price}|${line.title}|${ink}`
      if (made.get(ticker)?.says !== says) made.set(ticker, { says, lines: [{ price: line.price, color: ink, title: line.title }] })
      return made.get(ticker).lines
    }
  }, [pivots, structures, ink, made]) // eslint-disable-line react-hooks/exhaustive-deps -- `pivots` is `rows`, as far as a line goes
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
