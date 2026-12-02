// app/src/pages/charts/widgets/tradeExchangeNewsFirstSlice.js
//
// ⭐ THE FIRST SLICE OF A NEWS VIEW, KEPT IN MEMORY (2026-12-02, zero-network item 6).
// A News widget linked to its chart reads `POST /api/trade-exchange-news/day` (no-store) for every symbol the chart
// moves to, and showed nothing of the new symbol until that round trip answered: even for a symbol looked at seconds
// ago. This module keeps the FIRST slice of each view (what the hook's first read answers), so:
//
//   - a view seen before is shown at once from memory, marked as being refreshed, and the read still goes out and
//     replaces it (useTradeExchangeNewsDay);
//   - the chart's next rows are read ahead (`prefetchFirstSlices`), a few at a time and under a per-minute cap.
//
// ⛔ ONE KEY PER VIEW, AND THE SYMBOL IS IN IT. A slice is stored and read only under `sliceKey` = the whole request
// (its `symbol` included), the date or "all", the time jump and the feed's epoch. Nothing here can hand one symbol's
// headlines to another symbol's view. Memory only: gone with the page; a new epoch (database recreated) never matches.
import { DAY_LIMIT } from './tradeExchangeNewsModel'

/** Views kept (least recently used out first). */
export const FIRST_SLICE_KEEP = 32
/** A kept slice older than this is not shown (the view loads as before). */
export const FIRST_SLICE_MAX_AGE_MS = 10 * 60_000
/** Read-ahead: requests in flight at once, and asks per rolling minute (per page: one member). */
export const PREFETCH_ACTIVE_MAX = 2
export const PREFETCH_PER_MINUTE = 24

const _kept = new Map()            // key -> { view, at }
let _queue = []                    // { key, body }
let _active = 0
const _inflight = new Set()
let _asked = []                    // times of the read-ahead asks of the last minute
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

function _pump(fetchDay) {
  while (_active < PREFETCH_ACTIVE_MAX && _queue.length) {
    const now = _now()
    _asked = _asked.filter((t) => now - t < 60_000)
    if (_asked.length >= PREFETCH_PER_MINUTE) { _queue = []; return }
    const { key, body } = _queue.shift()
    if (_inflight.has(key) || getFirstSlice(key)) continue
    _asked.push(now)
    _active += 1
    _inflight.add(key)
    let p
    try { p = Promise.resolve(fetchDay(body)) } catch (e) { p = Promise.reject(e) }
    p.then((r) => { if (r) putFirstSlice(key, viewOf(r)) }, () => {})
      .finally(() => { _active -= 1; _inflight.delete(key); _pump(fetchDay) })
  }
}

/**
 * Read ahead the first slice of the all-history view of each symbol in `syms` (the chart's next rows, nearest first),
 * with the widget's own filters. ⛔ A NEW CALL REPLACES THE QUEUE: the rows asked for before the chart moved and not
 * yet sent are dropped (a request already sent finishes and is kept under its own key).
 * @param {string[]} syms
 * @param {{requestOf: (sym: string) => object, epoch: any, fetchDay: (body: object) => Promise<object>}} o
 * @returns {string[]} the keys queued
 */
export function prefetchFirstSlices(syms, { requestOf, epoch = null, fetchDay } = {}) {
  _queue = []
  if (typeof requestOf !== 'function' || typeof fetchDay !== 'function') return []
  const keys = []
  for (const s of Array.isArray(syms) ? syms : []) {
    const sym = String(s || '').toUpperCase()
    if (!sym) continue
    let request = null
    try { request = requestOf(sym) } catch { request = null }
    if (!request || request.symbol !== sym) continue             // the request must name THIS symbol
    const key = sliceKey(request, { allHistory: true, epoch })
    if (keys.includes(key) || _inflight.has(key) || getFirstSlice(key)) continue
    keys.push(key)
    _queue.push({ key, body: { ...request, history: true, limit: DAY_LIMIT } })
  }
  _pump(fetchDay)
  return keys
}

/** Drop the read-ahead not yet sent (the widget left linked mode, or unmounted). */
export function cancelFirstSlicePrefetch() { _queue = [] }

export function __resetFirstSliceForTests({ now = null } = {}) {
  _kept.clear(); _queue = []; _active = 0; _inflight.clear(); _asked = []
  _now = now || (() => Date.now())
}
