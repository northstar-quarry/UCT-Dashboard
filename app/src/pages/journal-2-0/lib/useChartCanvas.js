// The colour a member's price charts are drawn on. It is their own chart's (Chart Settings), the same in every app theme,
// so on a light page it is usually a dark chart. Whatever the Journal draws on a price chart asks for its colours with it
// (planColors.js onChart, tradeInk.js).
import useChartSurfaceSettings from '../../../components/chart/pane/useChartSurfaceSettings'

export const canvasOf = cs => (cs?.bgMode === 'gradient' && cs.bgGradient?.top) || cs?.background || null

export default function useChartCanvas() {
  return canvasOf(useChartSurfaceSettings().canvasCs)
}
