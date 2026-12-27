// The row's pivot, titled for the pattern it belongs to ("Flat base pivot"), and hidden once the row's bars
// are stale (setupLine.pivotLine). Primitives into the memo, so a tick never rebuilds the lines.
import { useMemo } from 'react'
import { useThemeInk } from '../../../lib/theme'
import { pivotLine } from './setupLine'

// The chart draws on canvas, where CSS variables do not reach: the pivot line reads --ut-gold through the theme.
const PIVOT_INK = { pivot: ['--ut-gold', '#dcbb5e'] }
export default function usePivotLines(row, structures, now) {
  const ink = useThemeInk(PIVOT_INK)
  // eslint-disable-next-line react-hooks/purity -- whether the bars are stale is a question about now
  const line = row ? pivotLine(row, structures, now ?? Date.now()) : null
  const linePx = line?.price
  const lineTitle = line?.title
  return useMemo(() => (Number.isFinite(linePx)
    ? [{ price: linePx, color: ink.pivot, title: lineTitle }] : []), [linePx, lineTitle, ink.pivot])
}
