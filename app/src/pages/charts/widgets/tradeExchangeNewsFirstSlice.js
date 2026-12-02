// app/src/pages/charts/widgets/tradeExchangeNewsFirstSlice.js
//
// ⭐ THE FIRST SLICE OF A NEWS VIEW, KEPT IN MEMORY (2026-12-02, zero-network item 6).
// A News widget linked to its chart reads `POST /api/trade-exchange-news/day` (no-store) for every symbol the chart
// moves to, and showed nothing of the new symbol until that round trip answered: even for a symbol looked at seconds
// ago. This module keeps the FIRST slice of each view (what the hook's first read answers), so:
//
//   - a view seen before is shown at once from memory, marked as being refreshed, and the read still goes out and
//     replaces it (useTradeExchangeNewsDay).
//
// ⛔ NO READ-AHEAD OF THE CHART'S NEXT ROWS (review of #3726, F1). `POST /day` with `history: true` walks the archive
// day by day (one COUNT a day plus a filter) until 60 matches or its budget, and every build runs in two
// server-wide slots for all members: a read for a row the member has not opened would queue ahead of members'
// own reads. It comes back only with a server answer that is cheap per call (a per-symbol first-slice index, or a
// response cached at the edge) and measured. This module asks the server for nothing.
//
// ⛔ ONE KEY PER VIEW, AND THE SYMBOL IS IN IT. A slice is stored and read only under `sliceKey` = the whole request
// (its `symbol` included), the date or "all", the time jump and the feed's epoch. Nothing here can hand one symbol's
// headlines to another symbol's view. Memory only: gone with the page; a new epoch (database recreated) never matches.
/** Views kept (least recently used out first). */
export const FIRST_SLICE_KEEP = 32
/** A kept slice older than this is not shown (the view loads as before). */
export const FIRST_SLICE_MAX_AGE_MS = 10 * 60_000

const _kept = new Map()            // key -> { view, at }
let _now = () => Date.now()

/** The key of one view's first slice. `request`: tradeExchangeNewsModel.dayRequest(...) (it names the symbol). */
export function sliceKey(request, { allHistory = false, dateKey = null, at = null, epoch = null } = {}) {
  return `${JSON.stringify(request)}|${allHistory ? 'all' : dateKey}|${at || ''}|${epoch ?? ''}`
}

/** The view fields of a `/day` answer (the hook's own shape, without its `key`). */
export function viewOf(r) {
  return { rows: r.items || [], total: r.total, dayTotal: r.day_total, hidden: r.hidden_placeholders,
    top: r.top || 0, hasOlder: !!r.has_older, hasNewer: !!r.has_newer, olderCursor: r.older_cursor,
    newerCursor: r.newer_cursor, atMatch: r.at_match || null, searchedTo: r.searched_to || null }
}

/** Keep `view` as the first slice of `key`. */
export function putFirstSlice(key, view) {
  if (!key || !view) return
  _kept.delete(key)
  _kept.set(key, { view, at: _now() })
  while (_kept.size > FIRST_SLICE_KEEP) _kept.delete(_kept.keys().next().value)
}

/** The kept first slice of `key` (and only of `key`), or null when none is held or it is too old. */
export function getFirstSlice(key) {
  const e = key ? _kept.get(key) : null
  if (!e) return null
  if (_now() - e.at > FIRST_SLICE_MAX_AGE_MS) { _kept.delete(key); return null }
  _kept.delete(key)
  _kept.set(key, e)
  return e.view
}

export function __resetFirstSliceForTests({ now = null } = {}) {
  _kept.clear()
  _now = now || (() => Date.now())
}
