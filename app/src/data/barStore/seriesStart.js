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
import { etMidnightEpoch } from '../historyLake/adjust'

const finite = (x) => typeof x === 'number' && Number.isFinite(x)

/** localStorage key of the page's table (`{ v: 1, m: { SYM: [own, from] } }`). */
export const SERIES_START_KEY = 'uct.bars.seriesStart'
/** Symbols the table keeps (the server's table holds under 1,000; the oldest noted goes first). */
export const SERIES_START_MAX = 1500

// "own:from" -> the one frozen object of that statement (a snapshot compares it with ===). Never cleared: an entry holds
// its statement by identity, and the pairs a page meets are the server table's days (hundreds at most).
const _interned = new Map()
/** The earliest day a statement may name (1980-01-01): no listing the store holds intraday rows for is older. */
export const SERIES_START_MIN = 315532800
/** (review of #5884, item 6) Is `t` a plausible day of a statement: whole epoch SECONDS (never milliseconds: those are
 *  after `nowSec`), at a whole hour (00:00 New York time is 04:00 or 05:00 UTC), not before SERIES_START_MIN and not
 *  after `nowSec` plus a day (a start in the future would delete every held row)? */
const _plausibleDay = (t, nowSec) => Number.isSafeInteger(t) && t % 3600 === 0 && t >= SERIES_START_MIN && t <= nowSec + 86400
/** THE statement `{ own, from }` for these two keys (the same frozen object for the same pair), or null when they are
 *  not one: both whole seconds at a plausible day (`_plausibleDay`: never in the future, never milliseconds),
 *  from <= own. `nowMs`: the clock it is judged against (default: now). */
export function seriesStart(own, from = own, nowMs = Date.now()) {
  const o = Number(own), f = Number(from)
  const nowSec = Math.floor(Number(nowMs) / 1000)
  if (!_plausibleDay(o, nowSec) || !_plausibleDay(f, nowSec) || !(f <= o)) return null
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

/**
 * ⭐ (review of #5884, items 2 and 6) WHAT A SERVER ANSWER SAYS ABOUT WHERE THE SYMBOL'S SERIES STARTS: three answers, never
 * guessed from a missing field.
 *   a statement  `series_start: { own, from }` that is one (`seriesStart`) and that the answer's own rows obey (its first
 *                row is not keyed before `own`: an answer that holds such a row is not one the rule made, so its
 *                statement is not read);
 *   null         THE SERVER'S EXPLICIT NEGATIVE: `series_start: null` on a STORE-BACKED answer (`history_rev` stated). An
 *                armed server says it for every intraday symbol outside its table, and a rolled-back one (mode 0,
 *                api/services/bars_series_start.py) for every intraday symbol: the statement is cleared on it;
 *   undefined    NO WORD: the field absent (a dry server, an older build, the store-less yfinance answer of an armed
 *                one), or `series_start: null` on an answer with no `history_rev` (a store-less answer speaks for no
 *                store), or a statement its rows contradict. The entry keeps what it holds, and the page's table.
 */
export function seriesStartWord(p) {
  if (!p || typeof p !== 'object' || !('series_start' in p)) return undefined
  const raw = p.series_start
  if (raw === null) return p.history_rev != null ? null : undefined
  const ss = seriesStartOf(p)
  if (!ss) return undefined
  // (the rows an answer may hold before `own` are the lake's alone, from `from`: network `_beforeStartRows`' stitched landing)
  const first = Array.isArray(p.bars) && p.bars.length ? Number(p.bars[0]?.t ?? p.bars[0]?.time) : NaN
  if (Number.isFinite(first) && first < (p.source === 'lake' ? ss.from : ss.own)) return undefined
  return ss
}

/** Do two statements (or nulls) say the same? */
export const sameSeriesStart = (a, b) => a === b || (!!a && !!b && a.own === b.own && a.from === b.from)

function _storage() {
  try { return typeof localStorage !== 'undefined' ? localStorage : null } catch { return null }
}
function _events() {
  try { return typeof window !== 'undefined' && typeof window.addEventListener === 'function' ? window : null } catch { return null }
}

/**
 * The page's table: symbol -> statement. `get(sym)` (null: none), `note(sym, statement | null)` (true when it changed;
 * null forgets the symbol: the server stopped stating it), `size()`. Kept in `storage` (default localStorage; null: memory
 * only) so a reload knows a symbol's start before its first answer: the saved copy, the device copy and the lake's rows of
 * that page are judged by it from the first row. A storage that fails is a table that forgets on reload, nothing more.
 * ⛔ (review of #5884, item 5) SEVERAL TABS SHARE ONE STORED TABLE. A note writes ONLY ITS SYMBOL into the document as it
 * is stored NOW (read again before the write), never this tab's whole map over another tab's notes; and a note another
 * tab writes reaches this tab's table through the `storage` event (`events`: default window). ⛔ A write that throws
 * (QuotaExceededError, a locked-down host) keeps the table in memory and never throws into the reducer.
 */
export function createSeriesStarts({ storage = _storage(), max = SERIES_START_MAX, events = _events() } = {}) {
  // (the key is the constant itself at every storage call: the persistence census resolves it there, lib/persistence)
  const map = new Map()
  const _read = (text) => {
    const out = new Map()
    try {
      const doc = JSON.parse(text || 'null')
      if (doc && doc.v === 1 && doc.m && typeof doc.m === 'object') {
        for (const [sym, pair] of Object.entries(doc.m)) {
          const ss = Array.isArray(pair) ? seriesStart(pair[0], pair[1]) : null
          if (ss && typeof sym === 'string' && sym) out.set(sym.toUpperCase(), ss)
        }
      }
    } catch { /* an unreadable table is an empty one */ }
    return out
  }
  const _stored = () => { try { return storage ? storage.getItem(SERIES_START_KEY) : null } catch { return null } }
  for (const [s, ss] of _read(_stored())) map.set(s, ss)
  // write symbol `s` (statement `ss`, or null: forget it) into the document as stored now
  const save = (s, ss) => {
    if (!storage) return
    try {
      const doc = _read(_stored())
      doc.delete(s)
      if (ss) {
        doc.set(s, ss)
        while (doc.size > max) doc.delete(doc.keys().next().value)
      }
      if (!doc.size) { storage.removeItem(SERIES_START_KEY); return }
      const m = {}
      for (const [sym, v] of doc) m[sym] = [v.own, v.from]
      storage.setItem(SERIES_START_KEY, JSON.stringify({ v: 1, m }))
    } catch { /* quota, a locked-down host: the table still serves this page */ }
  }
  // another tab wrote the table: take its document (a cleared store: an empty table)
  const onStorage = (e) => {
    try {
      if (!e || (e.key !== SERIES_START_KEY && e.key !== null)) return
      const doc = _read(e.key === null ? null : e.newValue)
      map.clear()
      for (const [s, ss] of doc) map.set(s, ss)
    } catch { /* the table stays as it was */ }
  }
  try { events?.addEventListener?.('storage', onStorage) } catch { /* no events: this tab's notes only */ }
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
      save(s, ss)
      return true
    },
    size() { return map.size },
    /** (rails) stop listening to the other tabs */
    close() { try { events?.removeEventListener?.('storage', onStorage) } catch { /* nothing to stop */ } },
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
 * ⛔ (review of #5884, item 3b) THE LAKE'S ROWS BETWEEN `from` AND `own` ARE TAKEN ONLY FROM AN INDEX MADE UNDER THE PLAN
 * THE STATEMENT WAS MADE FROM. Those rows (a stitched predecessor's: META's FB bars) are the lake's to supply only because
 * its identity plan put them there (tools/history_lake/identity.py `apply`: the index document's `identity`, `since` the
 * current company's first day). A browser can hold an index published before that plan (the page keeps an index for its
 * life; the HTTP cache keeps it longer): its rows in [from, own) may be the earlier holder's. So the floor of a lake read
 * is `from` only when the feed shows the symbol's index carries the plan (`feed.identityOf(key)`: `identity.since` is
 * the statement's `own` day); otherwise it is `own`, the floor every other source has. A statement with from == own:
 * `own`, nothing asked.
 */
async function _provenFloor(feed, key, ss) {
  if (!ss || ss.from >= ss.own) return ss ? ss.own : null
  let id = null
  try { id = typeof feed.identityOf === 'function' ? await feed.identityOf(key) : null } catch { id = null }
  let since = null
  try { since = id && typeof id.since === 'string' ? etMidnightEpoch(id.since) : null } catch { since = null }
  return since === ss.own ? ss.from : ss.own
}
const _startOfKey = (key, startOf) => {
  const p = parseKey(key)
  if (!p || !isIntradayTf(p.tf)) return null
  try { return startOf ? startOf(p.sym) : null } catch { return null }
}

/**
 * THE LAKE DOOR'S FLOOR. The history feed (historyFeed.js: `olderBars`, `windowBars`, the only two reads that hand lake
 * rows to the store) wrapped so no row keyed before the symbol's stated `from` leaves it, and no row before `own` from an
 * index not made under the statement's plan (`_provenFloor`). The lake's own index applies the same identity plan once it
 * is published with it (historyLake/source `periodsFor`: `from` / `until`); until then, and for an index a browser still
 * holds from before, the lake would hand over the earlier company's bars.
 *   - `olderBars`: the rows before the floor go; where any went, the lake holds nothing older of this series, so the
 *     read is `complete`, and when nothing older than the asked bar is left it is the feed's own "nothing older"
 *     (`exhausted`, no rows). The scroll-back then ends on the ordinary proofs (network `lakeDone`, the server's
 *     `window_complete`), never a loop.
 *   - `windowBars`: a window whose cutoff is before `from` is the origin's to answer (null: it says where the series
 *     starts); else the rows before the floor go (none left: null).
 * ⛔ No statement for the symbol: the feed's own answer, the same object (nothing is copied, nothing changes).
 */
export function withSeriesFloor(feed, startOf) {
  if (!feed || typeof startOf !== 'function') return feed
  const out = Object.create(feed)   // (every other method and field is the feed's own)
  if (typeof feed.olderBars === 'function') {
    out.olderBars = (key, beforeT, opts) => {
      const res = feed.olderBars(key, beforeT, opts)
      if (lakeFloorOf(key, startOf) == null) return res
      return Promise.resolve(res).then(async (got) => {
        const ss = _startOfKey(key, startOf)
        if (!ss || !got || !Array.isArray(got.bars) || !got.bars.length || !(got.bars[0].t < ss.own)) return got
        const f = await _provenFloor(feed, key, ss)
        if (!(got.bars[0].t < f)) return got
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
      return Promise.resolve(feed.windowBars(key, opts)).then(async (got) => {
        const ss = _startOfKey(key, startOf)
        if (!ss || !got || !Array.isArray(got.bars) || !got.bars.length || !(got.bars[0].t < ss.own)) return got
        const f = await _provenFloor(feed, key, ss)
        if (!(got.bars[0].t < f)) return got
        const bars = _cut(got.bars, f)
        return bars.length ? { ...got, bars } : null
      })
    }
  }
  return out
}
