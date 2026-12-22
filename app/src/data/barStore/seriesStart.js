// app/src/data/barStore/seriesStart.js — WHERE A REUSED TICKER'S INTRADAY SERIES STARTS, as the server states it
// (2026-12-22; the client half of #5858, api/services/bars_series_start.py).
//
// WHY. A ticker passes from one company to another (S: Sprint to 2020, SentinelOne from 2021; MMA, B, DOW, DELL...). The
// vendor keys intraday bars by the symbol of the day, so everything ever fetched under the symbol sits under it, on the
// server and on every device: the saved copy in IndexedDB, the device packs, the lake's pieces, the rows in memory. The
// server now starts such a series at its current company and SAYS SO on the bar contract of every intraday answer of a
// table symbol while its rule is on:
//
//     series_start: { own, from }      (unix s; 00:00 New York time of a day)
//       own   the first day of the symbol's current company: no row the SERVER serves is keyed before it
//       from  the day the series begins. Equal to `own`, except where the history lake's identity plan stitches the
//             company's bars under its EARLIER symbol in front (META: FB's bars from 2012-05-18): then `from` < `own`,
//             and the rows between the two are the LAKE'S to supply, nobody else's.
//
// THE CLIENT RULE (reducer `reduce`, the one place rows are judged):
//   * a row keyed before `from` is never held, whoever brings it;
//   * a row keyed before `own` enters only from the lake (it is the stitched predecessor's, by the lake's plan);
//   * the first time an entry meets a statement (or another one), every row it holds keyed before `own` goes: nothing
//     says where those rows came from, and the lake brings the stitched ones back.
// ⛔ INERT WITHOUT THE FIELD. A server whose rule is dry sends no `series_start`: no entry carries a statement, this
// table stays empty, and not one line of the rule runs (rail: reducer.seriesStart.test.js "no statement, no change").
//
// THIS FILE: reading the field (`seriesStartOf`), the page's table of statements by symbol (`createSeriesStarts`: a
// statement is the SYMBOL'S, so the 5m key, the 60m key and a window at a date obey the 15m answer that carried it, and a
// reload obeys it before any answer: the table is kept in localStorage), and the lake door's floor (`withSeriesFloor`).

import { parseKey, isIntradayTf } from './types'

const finite = (x) => typeof x === 'number' && Number.isFinite(x)

/** localStorage key of the page's table (`{ v: 1, m: { SYM: [own, from] } }`). */
export const SERIES_START_KEY = 'uct.bars.seriesStart'
/** Symbols the table keeps (the server's table holds under 1,000; the oldest noted goes first). */
export const SERIES_START_MAX = 1500

// "own:from" -> the one frozen object of that statement (a snapshot compares it with ===). Never cleared: an entry holds
// its statement by identity, and the pairs a page meets are the server table's days (hundreds at most).
const _interned = new Map()
/** THE statement `{ own, from }` for these two keys (the same frozen object for the same pair), or null when they are
 *  not one: both whole seconds, 0 < from <= own. */
export function seriesStart(own, from = own) {
  const o = Number(own), f = Number(from)
  if (!Number.isSafeInteger(o) || !Number.isSafeInteger(f) || !(f > 0) || !(f <= o)) return null
  const k = `${o}:${f}`
  let s = _interned.get(k)
  if (!s) {
    s = Object.freeze({ own: o, from: f })
    _interned.set(k, s)
  }
  return s
}

/** The statement an answer (or a saved copy's meta) carries: `series_start` / `seriesStart` `{ own, from }`, or null (the
 *  field absent, or not a statement: read as absent, never guessed). */
export function seriesStartOf(p) {
  const ss = p ? (p.series_start ?? p.seriesStart) : null
  if (!ss || typeof ss !== 'object') return null
  return seriesStart(ss.own, ss.from ?? ss.own)
}

/** Do two statements (or nulls) say the same? */
export const sameSeriesStart = (a, b) => a === b || (!!a && !!b && a.own === b.own && a.from === b.from)

function _storage() {
  try { return typeof localStorage !== 'undefined' ? localStorage : null } catch { return null }
}

/**
 * The page's table: symbol -> statement. `get(sym)` (null: none), `note(sym, statement | null)` (true when it changed;
 * null forgets the symbol: the server stopped stating it), `size()`. Kept in `storage` (default localStorage; null: memory
 * only) so a reload knows a symbol's start before its first answer: the saved copy, the device copy and the lake's rows of
 * that page are judged by it from the first row. A storage that fails is a table that forgets on reload, nothing more.
 */
export function createSeriesStarts({ storage = _storage(), key = SERIES_START_KEY, max = SERIES_START_MAX } = {}) {
  const map = new Map()
  try {
    const doc = storage ? JSON.parse(storage.getItem(key) || 'null') : null
    if (doc && doc.v === 1 && doc.m && typeof doc.m === 'object') {
      for (const [sym, pair] of Object.entries(doc.m)) {
        const ss = Array.isArray(pair) ? seriesStart(pair[0], pair[1]) : null
        if (ss && typeof sym === 'string' && sym) map.set(sym.toUpperCase(), ss)
      }
    }
  } catch { /* an unreadable table is an empty one */ }
  const save = () => {
    if (!storage) return
    try {
      if (!map.size) { storage.removeItem(key); return }
      const m = {}
      for (const [sym, ss] of map) m[sym] = [ss.own, ss.from]
      storage.setItem(key, JSON.stringify({ v: 1, m }))
    } catch { /* quota, a locked-down host: the table still serves this page */ }
  }
  return {
    get(sym) { return (sym && map.get(String(sym).toUpperCase())) || null },
    note(sym, statement) {
      const s = String(sym || '').toUpperCase()
      if (!s) return false
      const ss = statement ? seriesStart(statement.own, statement.from) : null
      const held = map.get(s) || null
      if (sameSeriesStart(held, ss)) return false
      map.delete(s)
      if (ss) {
        map.set(s, ss)
        while (map.size > max) map.delete(map.keys().next().value)
      }
      save()
      return true
    },
    size() { return map.size },
  }
}

/** The key below which a LAKE row of `key`'s symbol is refused (the statement's `from`), or null: no statement, or not an
 *  intraday key. `startOf(sym)` is the table's `get`. */
export function lakeFloorOf(key, startOf) {
  const p = parseKey(key)
  if (!p || !isIntradayTf(p.tf)) return null
  let ss = null
  try { ss = startOf ? startOf(p.sym) : null } catch { ss = null }
  return ss ? ss.from : null
}

const _cut = (rows, floor) => {
  if (!Array.isArray(rows) || !rows.length || !(rows[0].t < floor)) return rows
  let i = 0
  while (i < rows.length && rows[i].t < floor) i++
  return rows.slice(i)
}

/**
 * THE LAKE DOOR'S FLOOR. The history feed (historyFeed.js: `olderBars`, `windowBars`, the only two reads that hand lake
 * rows to the store) wrapped so no row keyed before the symbol's stated `from` leaves it. The lake's own index applies
 * the same identity plan once it is published with it (historyLake/source `periodsFor`: `from` / `until`); until then,
 * and for an index a browser still holds from before, the lake would hand over the earlier company's bars.
 *   - `olderBars`: the rows before the floor go; where any went, the lake holds nothing older of this series, so the
 *     read is `complete`, and when nothing older than the asked bar is left it is the feed's own "nothing older"
 *     (`exhausted`, no rows). The scroll-back then ends on the ordinary proofs (network `lakeDone`, the server's
 *     `window_complete`), never a loop.
 *   - `windowBars`: a window whose cutoff is before the floor is the origin's to answer (null: it says where the series
 *     starts); else the rows before the floor go (none left: null).
 * ⛔ No statement for the symbol: the feed's own answer, the same object (nothing is copied, nothing changes).
 */
export function withSeriesFloor(feed, startOf) {
  if (!feed || typeof startOf !== 'function') return feed
  const out = Object.create(feed)   // (every other method and field is the feed's own)
  if (typeof feed.olderBars === 'function') {
    out.olderBars = (key, beforeT, opts) => {
      const res = feed.olderBars(key, beforeT, opts)
      const floor = lakeFloorOf(key, startOf)
      if (floor == null) return res
      return Promise.resolve(res).then((got) => {
        const f = lakeFloorOf(key, startOf)
        if (f == null || !got || !Array.isArray(got.bars) || !got.bars.length || !(got.bars[0].t < f)) return got
        const bars = _cut(got.bars, f)
        // (nothing older than the asked bar is left: the feed's own "nothing older" answer, no seam bar to join)
        if (!bars.some((b) => b.t < beforeT)) return { ...got, bars: [], exhausted: true, complete: true }
        return { ...got, bars, exhausted: false, complete: true }
      })
    }
  }
  if (typeof feed.windowBars === 'function') {
    out.windowBars = (key, opts) => {
      const floor = lakeFloorOf(key, startOf)
      if (floor == null) return feed.windowBars(key, opts)
      const to = parseKey(key)?.window?.to
      // (the window's cutoff is the end of its ET day, never more than a day and a half after `to`: a window that ends
      // before the floor's day holds no row of this series)
      if (finite(to) && to + 129600 < floor) return Promise.resolve(null)
      return Promise.resolve(feed.windowBars(key, opts)).then((got) => {
        const f = lakeFloorOf(key, startOf)
        if (f == null || !got || !Array.isArray(got.bars) || !got.bars.length || !(got.bars[0].t < f)) return got
        const bars = _cut(got.bars, f)
        return bars.length ? { ...got, bars } : null
      })
    }
  }
  return out
}
