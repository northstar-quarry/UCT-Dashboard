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
/** URLs whose last text is kept (least recently used out first). */
export const TEXT_KEEP = 4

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

export function __resetOptionsFlowParsedForTests() { _texts.clear() }
