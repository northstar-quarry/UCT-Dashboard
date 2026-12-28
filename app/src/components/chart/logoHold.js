// The result rows' logo throttle, shared by the chart's symbol search (SymbolSearch.jsx) and the watchlist widget's
// compact add menu (components/watchlist/TickerCombobox.jsx). Its own module so the add menu does not import the
// search (many test files mock SymbolSearch); SymbolSearch re-exports both names, which its tests and callers use.

/** (2026-12-11, typed-switch requests on live production: ~71 of a typed ticker's ~186 requests were the dropdown's logos,
 *  every result row of every text typed through) The result rows' logos are asked only once the text has held this long,
 *  and only for the rows on screen (`logoRowsOnScreen`); a scroll releases the rows it brings in. */
export const LOGO_HOLD_MS = 150

/** How many leading rows of `list` are on screen or above it (the list's box plus `pad` px below it). Read in a timer or a
 *  scroll, never in a keystroke's commit. */
export function logoRowsOnScreen(list, pad = 60) {
  if (!list) return 0
  let bottom
  try { bottom = list.getBoundingClientRect().bottom + pad } catch { return 0 }
  let n = 0
  for (const el of list.children) {
    let top = 0
    try { top = el.getBoundingClientRect().top } catch { top = 0 }
    if (top >= bottom) break
    n++
  }
  return n
}
