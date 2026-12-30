// tradeInk.js for a piece on the page: the colours of a trade's marks, asked again when the theme or the member's chart
// changes. Only for what draws a chart: it brings the chart's settings along.
import { useMemo } from 'react'
import { useThemeVersion } from '../../../lib/theme'
import { tradeInk } from './tradeInk'
import useChartCanvas from './useChartCanvas'

/** `own`: a chart with a canvas of its own (a board's); without it, the member's chart as it is everywhere. */
export default function useTradeInk(own = null) {
  const theme = useThemeVersion(), main = useChartCanvas()
  const canvas = own || main
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `theme`: the colours are read off the page
  return useMemo(() => tradeInk(canvas), [theme, canvas])
}
