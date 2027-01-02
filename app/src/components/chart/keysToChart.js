// app/src/components/chart/keysToChart.js
//
// ⭐ (2027-01-02) A TIMEFRAME CHOSEN BY HAND GIVES THE KEYBOARD BACK TO ITS CHART, as a ticker chosen does (ChartPane handleSymbolChange,
// GridChartCell handleSymbolChange). The timeframe bar stands outside the region that hears a typed ticker. A press shown by a flip of the
// prepared chart carried the keyboard over (useDoubleBuffer `carry`), any other left it on the button: the ticker typed next reached
// nothing, and a letter a drawing tool is bound to armed that tool (N V D A: the arrow). Measured in a browser: 5 of 44 tickers typed after
// D and 5 were lost, each with the focus on the button. The "More timeframes" menu left it nowhere at all, its row goes away with it.
// ⭐ (2027-01-02, the same day) AND SO DOES EVERY OTHER PRESS OF THE MOUSE ABOVE THE CHART (`keysAfterPress`): RTH / EXT / 24H, the chart type, the
// date's steps and its calendar, a ratio's flip, a chart tab, whatever a host puts there. None of those flips, so each one lost the ticker typed next.
// One rule at the root of the pane and of the grid cell instead of a handler a button. (A menu drawn in a portal is a child of its button's component:
// React brings its presses to the root too.)
//   ⛔ After the paint: `focus()` forces a layout, and the frame the member waits on does not pay for it.
//   ⛔ Only from the control that was pressed, or from nowhere: what a flip carried, and a field or a dialog the member went to meanwhile, stay. And from
//      the button a closed menu or window gave the keyboard back to (the gear): it was the mouse that closed it.
//   ⛔ Never from an editor: a chart in a note is a part of its text, and Del, Backspace and Esc on the selected chart are the note's.
//   ⛔ A control pressed with the keyboard keeps it: whoever goes along the row with Tab stays in the row.
//   ⛔ What is open keeps it: a button that says `aria-expanded`; the menu the press stood in, the whole of it, not the row (a row may go and the
//      menu stay; the ticker's own menu is never taken out of the page, only `hidden`); and any window (modalOpen). One that was there before a press
//      on the page let that press through: the report card leaves the page live, and the chart beside it keeps its keys.
//   ⛔ Beside and below the chart (the indicator studio, the notices) nothing changes, and a window the docked studio opened gives the keyboard back to it.
import { HIDDEN_LAYER_SELECTOR } from './boardLayer'
import { afterPaint } from '../../utils/afterPaint'
import { openDialogs } from '../../utils/modalOpen'

/**
 * @param {HTMLElement|null} region  the chart's region, which hears a typed ticker
 * @param {(el: Element) => boolean} leaves  whether what holds the keyboard now may lose it (nothing and the page's body always may)
 * @param {(() => void)|null} front  the front layer's focus (chart/layerPaint.js), for a pane that the press itself has hidden
 * @returns {boolean} whether the keyboard was given back
 */
export function keysToChart(region, leaves, front = null) {
  const doc = region?.ownerDocument
  if (!doc) return false
  const at = doc.activeElement
  if (at && at !== doc.body && !leaves(at)) return false
  if (front && region.closest(HIDDEN_LAYER_SELECTOR)) front()
  else region.focus({ preventScroll: true })
  return true
}

/**
 * The root's `onClick` (ChartPane, GridChartCell).
 * @param {import('react').MouseEvent} e  the press, at the root that holds the chart's head and the chart
 * @param {HTMLElement|null} region       as above
 * @param {(() => void)|null} front       as above
 */
export function keysAfterPress(e, region, front = null) {
  if (!region || !(e.detail > 0)) return   // (`detail`: 0 is the keyboard's click)
  const at = e.target, head = e.currentTarget
  const own = head.contains(at)   // (no: in a portal, a menu's row or a dialog's button)
  if (own && (region.contains(at) || !(region.compareDocumentPosition(at) & Node.DOCUMENT_POSITION_PRECEDING))) return
  const from = at.closest('button, a, [tabindex]')
  let menu = at
  while (!own && menu.parentElement && !menu.parentElement.contains(region)) menu = menu.parentElement
  const open = () => (own ? from?.getAttribute('aria-expanded') === 'true' : menu.isConnected && !menu.hidden)
  const before = openDialogs().filter((d) => own || (d.getAttribute('aria-modal') === 'false' && !head.contains(d)))   // (not the docked studio: it stands in the pane)
  const leaves = (el) => (el === from ? el.getAttribute('contenteditable') !== 'true' : !own && head.contains(el) && !region.contains(el) && el.matches('button, a'))
  const give = () => { if (!open() && openDialogs().every((d) => before.includes(d))) keysToChart(region, leaves, front) }
  // ⛔ The timer: of a hidden page `afterPaint` runs at once, in the press, and a chart popped out of it would be asked before its menu is there.
  afterPaint(() => setTimeout(() => { if (!own && open()) afterPaint(give); else give() }))   // (the timeframes' menu closes one frame after its pick)
}
