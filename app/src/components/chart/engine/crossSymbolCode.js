// app/src/components/chart/engine/crossSymbolCode.js
//
// ⭐⭐ (2026-11-30, gap #1) THE OTHER-SYMBOL BOUNDS, ONE GUARD FOR EVERY BROWSER READER. Which other symbols one
// indicator may read, decided from the bounds file both languages read (`builder/authoring/crossContext.json`):
//   · a store-servable spelling (`tickerPattern`), else `other-symbol:unservable`;
//   · never one that also names an index or commodity (`ambiguousBare`), else `other-symbol:ambiguous`;
//   · at most `maxOtherSymbols` distinct store tickers (THE FETCH BUDGET of one indicator, 12), else
//     `other-symbol:fan-out`, and nothing is fetched for it.
// Twin of `api/services/alert_user_series.py::cross_symbol_refusal` (same codes, same order). Read by the alert gate
// (`evaluability.js::crossSymbolAlertCode`), the chart's formula-lane fetch (`otherSymbols.js`) and the JavaScript
// lane's declared reads (`jsLane/scriptReads.js`).
// ⛔ A leaf: it imports the bounds file only, so any module may import it without a cycle.
import CROSS from '../builder/authoring/crossContext.json'
import { symbolsRefusalCode } from './dataRegistry.js'

export const OTHER_SYMBOL_UNSERVABLE = 'other-symbol:unservable'
export const OTHER_SYMBOL_AMBIGUOUS = 'other-symbol:ambiguous'
export const OTHER_SYMBOL_FAN_OUT = 'other-symbol:fan-out'
/** The most distinct other symbols one indicator reads (and the chart fetches for it). */
export const OTHER_SYMBOL_BUDGET = CROSS.maxOtherSymbols

/** `BRK.B` -> `BRK-B`, the store's key (`otherSymbols.js::storeTickerOf`'s rule for a class share). */
export const crossStoreKey = (t) => { const m = /^([A-Z]{1,5})\.([A-Z])$/.exec(t); return m ? `${m[1]}-${m[2]}` : t }

/** How many distinct store tickers these spellings name. */
export function distinctStoreTickers(tickers) {
  return new Set((tickers || []).map(crossStoreKey)).size
}

/** Why these tickers cannot all be read by one indicator, or null (they can).
 *  ⭐⭐ D1 (2026-12-12) answered by THE DATA REGISTRY (`dataRegistry.js::symbolsRefusalCode`, twin of the server's
 *  `data_registry.symbols_refusal_code`): the same codes, the same order. */
export function crossSymbolCode(tickers) {
  return symbolsRefusalCode(tickers)
}

/** The sentence for an over-budget read, with the tickers it names. */
export function fanOutSentence(tickers) {
  const list = [...new Set(tickers || [])].sort()
  return `This indicator reads ${list.length} other symbols (${list.join(', ')}), and one indicator may read at most `
    + `${OTHER_SYMBOL_BUDGET}, so none of them is fetched and nothing that reads them is computed`
}
