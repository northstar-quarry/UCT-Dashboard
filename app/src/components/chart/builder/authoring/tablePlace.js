// app/src/components/chart/builder/authoring/tablePlace.js
//
// ⭐⭐ (2026-12-12, lane V; the 300 round: stats_table-002, -018, -027, impossible_refuse-007) A CORNER THE MEMBER DID NOT NAME IS
// THE CHART'S TO CHOOSE. The assistant names one anyway, nearly always the top right, and there the table lay over the newest
// candles. So in a new build the member's own words decide: a place they named is kept, and any other table takes the corner that
// hides the fewest bars (`engine/objectTableCorner.js`). A table already placed stays put through later edits.
const SIDE = '(?:left|right|cent(?:er|re))'
const PLACE = new RegExp(`\\b(?:top|upper|bottom|lower|middle)[\\s-]*(?:hand[\\s-]*)?${SIDE}\\b|\\b${SIDE}[\\s-]*(?:top|bottom)\\b|\\bcorners?\\b`
  + `|\\b(?:left|right)[\\s-]*(?:hand[\\s-]*)?side\\b|\\b(?:at|on|in|to|along|near)\\s+the\\s+(?:very\\s+)?(?:top|bottom|left|right|middle|cent(?:er|re))\\b(?!\\s+(?:third|half|quarter|band|\\d|of\\s+(?:the|its|each|a)\\s+(?:range|bar|day|candle|session|band|week)))`, 'i')
/** Do these words say where on the chart something goes? */
export const namesAPlace = (words) => PLACE.test((Array.isArray(words) ? words : [words]).filter((w) => typeof w === 'string').join('\n'))

/** The corner a `set_table` gets: the one given where the member named a place (or nobody knows what they said); the one it has
 *  where they did not; else `auto`. */
export function cornerOfTable(given, had, words) {
  if (given && (words === undefined || words === null || namesAPlace(words))) return given
  return had || 'auto'
}

// ─── the JavaScript lane: the corner is written in the program, so "nobody named it" is kept beside it ───
/** On a stored definition's `meta`: the corner its program names was nobody's wish. */
export const FREE_CORNER = 'free'
// ⭐⭐ (2026-12-21, rig asks strategy-D005, capability N535: "the backtest table floats over the top of the price pane") ... AND
// A TABLE WRITTEN AS ROWS. A program draws a table with `bar.table(...)` or with `bar.rows(...)` (label, value, format: every
// results table of a model-trade build). Only the first was seen here, so a rows table kept the top right whatever stood
// there: 27 of the 166 table builds in the rig's arms of 19-21 Dec.
const drawsTable = (source) => typeof source === 'string' && /\bbar\s*\.\s*(?:table|rows)\s*\(/.test(source)
const free = new Set()
/** Remember a program whose corner is free, so the next turn's rewrite of it knows (the program itself goes to the server as it is). */
export const rememberCorner = (source, meta) => { if (meta && meta.tableCorner === FREE_CORNER && typeof source === 'string') free.add(source) }

/** The `meta` a program's definition carries about its table's corner: `{tableCorner: 'free'}` or `{}`. `prior` is the program it rewrites. */
export function cornerMetaOf(source, { words, prior = null } = {}) {
  if (words === undefined || !drawsTable(source) || namesAPlace(words)) return {}
  if (drawsTable(prior) && !free.has(prior)) return {}
  return { tableCorner: FREE_CORNER }
}
/** Said beside a reply that names a corner the chart may not use. */
export const FREE_CORNER_LINE = 'The table takes the corner that hides the fewest bars. "Table position" in its settings puts it where you want it.'
export const cornerLine = (meta, reply) => (meta && meta.tableCorner === FREE_CORNER && namesAPlace(reply) ? [FREE_CORNER_LINE] : [])
