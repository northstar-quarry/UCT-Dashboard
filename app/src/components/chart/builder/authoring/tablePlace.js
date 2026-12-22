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

// ─── the formula lane's reply: a corner the table was not given is not said ───
// ⭐⭐ (2026-12-22, set n capability-N086: 36 of its 49 graded builds, "Reply says the table is at the top right but the chart
// draws it at the bottom right") The assistant writes `position: top_right` and says so; the member named no place, so the table
// takes the corner that hides the fewest bars (above), and the reply was left naming the corner it did not get. The rule stands
// and the reply follows it: "a table at the top right showing ..." and "a top-right table" lose the corner, and a reply that
// still names it another way is set right in one sentence. ⛔ Only beside the word "table", only the corner the assistant asked for.
const SAID = { top: '(?:top|upper)', bottom: '(?:bottom|lower)', middle: 'middle', left: 'left', right: 'right', center: 'cent(?:er|re)' }
/** How a position is said ("top right", "upper-right", "top right-hand corner", "right top"), as regex source; null for none. */
const saidAs = (position) => {
  const [v, h, more] = String(position || '').split('_')
  if (more !== undefined || !SAID[v] || !SAID[h] || v === h) return null
  return `(?:${SAID[v]}[\\s-]*${SAID[h]}(?:[\\s-]*hand)?|${SAID[h]}[\\s-]*${SAID[v]})(?:[\\s-]+corner)?`
}
/** Said when the reply still names the corner after the plain forms are gone. */
// ⭐ (2026-12-22, 13 rig grades: "the corner that hides the fewest bars" read as jargon) said as what the member sees: the chart
// tries each corner and keeps the one where the table lies over the least of the candles in view (`engine/objectTableCorner.js`).
export const LEAST_COVERED = 'whichever corner covers the least of your chart'
export const MOVED_CORNER_LINE = `The table sits in ${LEAST_COVERED}, so it may not be the corner named here.`
export const KEPT_CORNER_LINE = 'The table stays where it already was.'

/** `reply` without the corner `asked` when the table was `drawn` somewhere else; unchanged when they agree. */
export function saidWithoutCorner(reply, asked, drawn) {
  const corner = asked && drawn && asked !== drawn ? saidAs(asked) : null
  if (typeof reply !== 'string' || !corner) return reply
  const before = new RegExp(`\\b(an?\\s+)?${corner}\\s+(?=tables?\\b)`, 'gi')
  const after = new RegExp(`(\\btables?)\\s+(?:(?:placed|pinned|drawn|shown|set|docked)\\s+)?(?:at|in|on|to)\\s+(?:the\\s+)?${corner}`
    + '(?:\\s+of\\s+(?:the|your)\\s+(?:price\\s+)?(?:chart|pane|screen))?(?=\\s+[a-z(]|\\s*[,;:])', 'gi')
  const out = reply.replace(before, (m, article) => (article ? `${article[0]} ` : '')).replace(after, '$1')
  const still = new RegExp(`\\b${corner}\\b`, 'i')
  const line = drawn === 'auto' ? MOVED_CORNER_LINE : KEPT_CORNER_LINE
  const named = out.split(/[.!?](?:\s+|$)|\n+/).some((part) => /\btables?\b/i.test(part) && still.test(part))
  return named && !out.includes(line) ? `${out.trimEnd()} ${line}` : out
}

/** The reply of a change, set right for each table the change gave another corner than the assistant asked for (`changes` are
 *  `applyPatch`'s: a `table-added` / `table-replaced` whose `asked` differs from its `position`). */
export function saidOfTables(reply, changes) {
  let out = reply
  for (const c of Array.isArray(changes) ? changes : []) {
    if (c && (c.kind === 'table-added' || c.kind === 'table-replaced') && c.asked) out = saidWithoutCorner(out, c.asked, c.position)
  }
  return out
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
export const FREE_CORNER_LINE = `The table sits in ${LEAST_COVERED}. "Table position" in its settings puts it where you want it.`
export const cornerLine = (meta, reply) => (meta && meta.tableCorner === FREE_CORNER && namesAPlace(reply) ? [FREE_CORNER_LINE] : [])
