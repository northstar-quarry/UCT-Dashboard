// The canvas color a chart's own chrome samples, by height (extracted unchanged from StockChart's `canvasSample` memo,
// 2026-12-02). A GRADIENT canvas has no single color: the crosshair legend and toolbar ride the TOP, while the range
// bar, volume legend and the price/volume pane separator sit ~80% down (`low`), and the margin arrows sample anywhere
// between the two ENDS (`top`, `bottom`). On a solid canvas all three are the same color.
// `fallback` is the host's own page-matching canvas (StockChart's MB_BG): one authority, passed in.
// Railed: canvasSample.test.js.
import { sampleGradient } from '../../utils/dividerColor'

export function canvasSampleFor({ canvasTheme, userCanvas, boldCandles, cs, fallback }) {
  const isGradient = userCanvas && cs?.bgMode === 'gradient' && canvasTheme !== 'sunrise'
  const gTop = cs?.bgGradient?.top || fallback
  const gBottom = cs?.bgGradient?.bottom || fallback
  const top = canvasTheme === 'sunrise'
    ? '#eaf1fa'
    : isGradient
      ? gTop
      : ((userCanvas || !boldCandles) ? (cs?.background || fallback) : fallback)
  const low = isGradient ? (sampleGradient(gTop, gBottom, 0.8) || top) : top
  const bottom = isGradient ? gBottom : top
  return { top, low, bottom }
}
