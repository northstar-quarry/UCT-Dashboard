// app/src/pages/charts/grid/refocusAfterPaint.js
//
// ⚡ (2026-12-30, GOAL1230R) A TICKER CHOSEN IN A CELL GIVES THE KEYBOARD BACK TO ITS CHART AFTER THE PAINT. The cell did it in the next
// animation frame, which is the frame that shows the new chart: 12 to 22 ms of it (30 to 74 on a slow PC), so a chart drawn 9 to 18 ms after
// Enter was on screen after 64 to 72. Nobody holds the keyboard in between (the search let it go at Enter), so what the member does then
// goes first:
//   a letter the chart takes the keyboard now and hears that key itself: the first letter of the next ticker opens the search as it
//            always did, and never reaches a drawing tool's shortcut
//   a press  the member went somewhere: the keyboard is theirs, nothing is given back
import { afterPaint } from '../../../utils/afterPaint'
import { registerShortcuts } from '../../command/shortcutRegistry'

let waiting = null   // one at a time: a ticker chosen meanwhile in another cell takes the keyboard there

/**
 * @param {() => HTMLElement|null} chart  the cell's chart region, as it is when it takes the keyboard
 * @param {(e: KeyboardEvent) => void} onKey  what that region does with a key
 * @returns {() => void} calls it off
 */
export function refocusAfterPaint(chart, onKey) {
  const doc = chart()?.ownerDocument
  const win = doc?.defaultView
  if (!win) return () => {}
  const from = doc.activeElement   // (a button that chose the ticker, or nothing)
  const free = () => { const at = doc.activeElement; return !at || at === doc.body }
  waiting?.()
  let stop = null
  let deaf = null
  const end = () => {
    if (waiting === end) waiting = null
    deaf?.()
    deaf = null
    win.removeEventListener('pointerdown', end, true)
    stop?.()
    stop = null
  }
  const back = () => {
    end()
    if (free() || doc.activeElement === from) chart()?.focus({ preventScroll: true })
  }
  waiting = end
  deaf = registerShortcuts({ 'multichart.nextTicker': (e) => { if (free() && chart()) { back(); onKey(e) } } })
  win.addEventListener('pointerdown', end, true)
  stop = afterPaint(back)
  return end
}
