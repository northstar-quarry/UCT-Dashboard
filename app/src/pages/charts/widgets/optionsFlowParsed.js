// app/src/pages/charts/widgets/optionsFlowParsed.js
//
// ⭐ THE OPTIONS FLOW WIDGET PARSES AND NORMALISES AN ANSWER ONCE (2026-12-02, zero-network item 6).
// In symbol scope the widget reads one ticker's prints as CSV text, parses it on the main thread (a character loop per
// line) and normalises every row (a date parse and an id per row). Both ran again for work already done:
//
//   - `rowsOf`: coming back to a symbol seen before hands the widget the SAME answer object from the SWR cache, and its
//     memo (which holds one object at a time) normalised all of it again. The normalised rows are kept per answer
//     object, weakly: they go when the cache lets the answer go.
//   - `parsedOnce`: every 12 s poll parsed the whole text again even when not a byte had changed. The last text of each
//     URL is kept with what it parsed to; the same text answers the same object (so SWR sees no change and nothing
//     re-renders).
//
// ⛔ Keyed by the answer object and by the URL (the symbol is in it): nothing here can hand one symbol's rows to another.

const _rows = new WeakMap()        // answer object -> normalised rows
const _texts = new Map()           // url -> { text, out }
/** URLs whose last text is kept (least recently used out first). ⛔ TWO, AND ONLY WHILE A WIDGET SHOWS THE URL (review
 *  of #3734, N1): a head name's text is about 20 MB, and four of them kept for the page's life was 80 MB held for a
 *  saving that only matters on the symbol being polled. The widget calls `forgetText` when it leaves a URL. */
export const TEXT_KEEP = 2

/** The normalised rows of `data` (an answer object), computed by `normalise(data)` the first time only. */
export function rowsOf(data, normalise) {
  if (!data || typeof data !== 'object') return []
  let rows = _rows.get(data)
  if (!rows) { rows = normalise(data) || []; _rows.set(data, rows) }
  return rows
}

/** `parse(text)` for `url`, or what the SAME text of that URL parsed to last time (the same object). */
export function parsedOnce(url, text, parse) {
  const e = _texts.get(url)
  if (e && e.text === text) { _texts.delete(url); _texts.set(url, e); return e.out }
  const out = parse(text)
  _texts.delete(url)
  _texts.set(url, { text, out })
  while (_texts.size > TEXT_KEEP) _texts.delete(_texts.keys().next().value)
  return out
}

/**
 * ⭐ THE COLUMNS THE SYMBOL-SCOPE WIDGET READS (2026-12-02): 13 of the flow table's 22. The per-ticker route sends every
 * column unless asked (`?cols=`, api/flow_router.get_flow_ticker); the widget's rows (normCsv) read only these.
 * ⛔ THE NAMES ARE THE SERVER'S (api/flow_db.COLUMNS), EXACTLY: an unknown name is a 400 there, never a narrower body.
 * A rail reads that Python list and fails on a name it does not hold; and `fetchFlow` falls back to the full read on a
 * 400, so a server whose list moved still answers the widget.
 */
export const SYMBOL_COLS = Object.freeze(['CreatedDate', 'CreatedTime', 'Symbol', 'Type', 'Side', 'CallPut', 'Strike',
  'Spot', 'Premium', 'ExpirationDate', 'Dte', 'ER', 'Sector'])
/** The `&cols=` query part for the symbol-scope read. */
export const SYMBOL_COLS_QUERY = `&cols=${SYMBOL_COLS.join(',')}`
const _withoutCols = (url) => String(url).replace(/([?&])cols=[^&]*&?/, '$1').replace(/[?&]$/, '')

// ⛔ THE REFUSAL IS REMEMBERED (review of #3734, N2): a server that answered 400 to the column list will answer it
// again on every 12 s poll, and each poll was then two requests. After the first 400 the page asks the full read
// directly (one request), until it is reloaded.
let _colsRefused = false

/** `fetch(url)`; a 400 to a URL that asked for columns is asked again WITHOUT them (the full read, as before), and
 *  from then on such a URL is asked without them at once. */
export async function fetchFlow(url, doFetch = (u) => fetch(u)) {
  const projected = /[?&]cols=/.test(url)
  if (projected && _colsRefused) return doFetch(_withoutCols(url))
  const r = await doFetch(url)
  if (r.status !== 400 || !projected) return r
  _colsRefused = true
  return doFetch(_withoutCols(url))
}

/** Drop the text kept for `url` (the widget left that symbol, or unmounted). Its next read parses once more. */
export function forgetText(url) { if (url) _texts.delete(url) }

export function __resetOptionsFlowParsedForTests() { _texts.clear(); _colsRefused = false }
