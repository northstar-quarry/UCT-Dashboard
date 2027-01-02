// app/src/components/chart/keysToChart.js
//
// ⭐ (2027-01-02) A TIMEFRAME CHOSEN BY HAND GIVES THE KEYBOARD BACK TO ITS CHART, as a ticker chosen does (ChartPane handleSymbolChange,
// GridChartCell handleSymbolChange). The timeframe bar stands outside the region that hears a typed ticker. A press shown by a flip of the
// prepared chart carried the keyboard over (useDoubleBuffer `carry`), any other left it on the button: the ticker typed next reached
// nothing, and a letter a drawing tool is bound to armed that tool (N V D A: the arrow). Measured in a browser: 5 of 44 tickers typed after
// D and 5 were lost, each with the focus on the button. The "More timeframes" menu left it nowhere at all, its row goes away with it.
//   ⛔ After the paint (ChartTfBar): `focus()` forces a layout, and the frame the member waits on does not pay for it.
//   ⛔ Only from the control that was pressed, or from nowhere: what a flip carried, and a field or a dialog the member went to meanwhile, stay.
//   ⛔ A button pressed with the keyboard keeps it (ChartTfBar): whoever goes along the row with Tab stays in the row.
import { HIDDEN_LAYER_SELECTOR } from './boardLayer'

/**
 * @param {HTMLElement|null} region  the chart's region, which hears a typed ticker
 * @param {Element|null} from        what held the keyboard at the press
 * @param {(() => void)|null} front  the front layer's focus (chart/layerPaint.js), for a pane that the press itself has hidden
 * @returns {boolean} whether the keyboard was given back
 */
export function keysToChart(region, from, front = null) {
  const doc = region?.ownerDocument
  if (!doc) return false
  const at = doc.activeElement
  if (at && at !== doc.body && at !== from) return false
  if (front && region.closest(HIDDEN_LAYER_SELECTOR)) front()
  else region.focus({ preventScroll: true })
  return true
}
