// Escape belongs to the innermost thing that is open. A chart header's menus (timeframes, chart type, date, settings) close
// themselves on Escape from a listener that can run BEFORE the drill window's, and React may have removed the menu by then,
// so "is a menu open?" asked in the window's own handler answers no and the one key closed the whole window as well.
// This asks at the start of the key (capture phase, before any handler) and remembers the answer for that event.
export const HEADER_MENU_SELECTOR = [
  '[role="dialog"][aria-label="Go to date"]',
  '[role="dialog"][aria-label="Timeframes"]',
  '[role="menu"][aria-label="Chart type"]',
  '[role="dialog"][aria-label="Chart settings"]',
].join(',')

const owned = new WeakSet()

/** Start watching; returns the stop function. Call beside the Escape handler that asks `headerMenuOwnsEscape`. */
export function watchHeaderMenuEscape() {
  const onKey = (e) => { if (e.key === 'Escape' && document.querySelector(HEADER_MENU_SELECTOR)) owned.add(e) }
  window.addEventListener('keydown', onKey, true)
  return () => window.removeEventListener('keydown', onKey, true)
}

/** True when a chart header's menu was open as this Escape was pressed. */
export const headerMenuOwnsEscape = (e) => owned.has(e)
