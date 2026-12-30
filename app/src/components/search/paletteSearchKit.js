// The palette's search extras (lane SR, 2026-12-23): instant local matches, the Popular list, the "Go to" pages, the
// empty state and the star / bell row actions. The palette is on every page (its chunk loads once the page is idle) and
// that chunk is counted in the phone's always-mounted bytes budget (docs/test-data/phone-perf-budgets.json), so these
// load when the palette first OPENS instead: one small chunk, then cached. Until it lands the palette works as before
// (server answers only), so nothing waits on it.
import { createElement, useEffect } from 'react'
import useHeldSymbols from './useHeldSymbols'
import useRowQuotes from '../../pages/charts/mobile/useRowQuotes'
import { POPULAR_RESULTS } from '../chart/symbolSearchModel'
import { knownName, localMatches, mergeResults, rememberNames } from '../../pages/charts/mobile/searchLocal'
import { SearchRecentsSync } from '../../lib/searchRecentsSync'

export { POPULAR_RESULTS, knownName, localMatches, mergeResults }
export { pageCommandRows } from './pageCommands'
export { emptyStateRows, EMPTY_GROUPS } from './searchEmpty'
export { AlertForm, BellButton, StarButton } from './SearchRowActions'
export { inputToRowActions, paletteTab } from './paletteRowKeys'
// (2026-12-30) CoinGecko's credit for the result rows' prices: here, with the quotes, so it costs the palette's own
// chunk (on every page) one line.
export { default as CoinGeckoCredit, listCreditSource } from '../attribution/CoinGeckoCredit'

// The Popular list's names, so a local row (Recent, the member's lists, Popular) carries one before the server answers.
rememberNames(POPULAR_RESULTS)

/** The kit's two hooks, run inside the kit's own chunk: the member's symbols (Flagged and their lists) and the rows'
 *  quotes. It renders nothing and hands both up whenever they change. Lane RC: it also keeps the Recent list in step
 *  with the member's other devices (lib/searchRecentsSync.js): `recents` is the list on screen, `onRecents` takes the
 *  synced one. */
export function PaletteSearchData({ open, tickers, onHeld, onQuoteOf, recents, onRecents }) {
  const held = useHeldSymbols(open)
  const quoteOf = useRowQuotes(tickers)
  useEffect(() => { onHeld(held) }, [held, onHeld])
  useEffect(() => { onQuoteOf(() => quoteOf) }, [quoteOf, onQuoteOf])
  return onRecents ? createElement(SearchRecentsSync, { recents, onRecents }) : null
}
