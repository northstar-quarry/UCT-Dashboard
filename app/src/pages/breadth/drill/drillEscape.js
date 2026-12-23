import { registerShortcuts } from '../../command/shortcutRegistry'

// Escape belongs to the innermost thing that is open. A chart header's menus (timeframes, chart type, date, settings) close
// themselves on Escape from a listener that can run BEFORE the drill window's, and React may have removed the menu by then,
// so "is a menu open?" asked in the window's own handler answers no and the one key closed the whole window as well.
// This asks at the start of every key (a registry observer: window capture, before any handler) and keeps the answer until
// the next one.
export const HEADER_MENU_SELECTOR = [
  '[role="dialog"][aria-label="Go to date"]',
  '[role="dialog"][aria-label="Timeframes"]',
  '[role="menu"][aria-label="Chart type"]',
  '[role="dialog"][aria-label="Chart settings"]',
].join(',')

let openAtPress = false
let watchers = 0
let unregister = null

/** Start watching; returns the stop function. The drill window and its enlarged chart both call it and share ONE binding. */
export function watchHeaderMenuEscape() {
  if (watchers++ === 0) {
    unregister = registerShortcuts({
      'breadth.drillEscapeGate': () => { openAtPress = !!document.querySelector(HEADER_MENU_SELECTOR) },
    })
  }
  let stopped = false
  return () => {
    if (stopped) return
    stopped = true
    if (--watchers === 0) { unregister(); unregister = null; openAtPress = false }
  }
}

/** True when a chart header's menu was open as the key being handled was pressed. */
export const headerMenuOwnsEscape = () => openAtPress
