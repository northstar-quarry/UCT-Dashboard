// ⭐⭐ (2026-12-17, dev asks K006, K015, K016, K017, K018, K032: "the member asks what the hit rate is, but the reply never
// gives the number and only points to the table") WHAT AN INDICATOR'S RESULTS TABLE READS ON THIS CHART, for the reply.
//
// A backtest or a study is asked for its numbers. The assistant writes its reply before the chart has run the script, and
// UCT's own check runs fewer bars than the chart holds, so neither can say them: the reply pointed at the table. The
// chart is the one place the numbers are true, so the layer that draws an indicator's tables says here what the first
// one reads, and the dock puts those numbers into UCT's own line about the table (`builder/studio/dockText.js`).
// Keyed by DEFINITION: the dock knows the build it is talking about, never which instance of it a chart holds.

const reads = new Map()
const subs = new Set()
const text = (c) => (c && typeof c.text === 'string' ? c.text.replace(/\s+/g, ' ').trim() : '')

/** The label and value rows of the first table that has at least two: `[[label, value], ...]`, else []. A row is one
 *  with exactly two written cells (a title row, a blank row and a three-column grid row are not results). */
export function tableRowsOf(tables) {
  for (const tb of tables || []) {
    const rows = []
    for (const row of (tb && tb.grid) || []) {
      const said = (row || []).map(text).filter(Boolean)
      if (said.length === 2) rows.push([said[0].replace(/[\s:]+$/, ''), said[1]])
    }
    if (rows.length >= 2) return rows
  }
  return []
}

/** The layer's tables for one definition, as it draws them; none takes the read away. */
export function publishTableRead(defId, tables) {
  if (typeof defId !== 'string' || !defId) return
  const rows = tableRowsOf(tables)
  const had = reads.get(defId)
  if (JSON.stringify(had || []) === JSON.stringify(rows)) return
  if (rows.length) reads.set(defId, rows)
  else reads.delete(defId)
  for (const fn of [...subs]) { try { fn() } catch { /* a reader's own fault */ } }
}

/** The rows last published for a definition (the same array until they change), or null. */
export function tableReadOf(defId) { return reads.get(defId) || null }

export function subscribeTableReads(fn) { subs.add(fn); return () => { subs.delete(fn) } }

/** Tests only. */
export function clearTableReads() { reads.clear() }
