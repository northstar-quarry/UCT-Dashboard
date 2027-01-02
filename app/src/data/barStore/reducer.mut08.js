// app/src/data/barStore/reducer.js — THE merge path of a BarStore entry (P2a).
//
// `reduce(state, action, ctx) -> state` is PURE: no clock, no IDB, no network. Everything
// time-dependent comes in on `ctx` ({ nowMs, streamLive, session, depthCap }). The state IS
// the Snapshot (types.js): frozen, and returned BY IDENTITY when an action changes nothing,
// so a subscriber can compare snapshots with `===`.
//
// ⭐ ONE OWNER PER RULE — every bar rule is IMPORTED, never re-encoded here:
//   bucket math        chart/barTime.bucketStartUnix, chart/liveBuckets.bucketEndUnix,
//                      barTime.computeBarTime (D/W/M period of a tick)
//   off-grid rows      chart/offGridBars.foldOffGridBars (once, at ingest)
//   developing bar     lib/liveBarMerge: mergePushBar (I1–I4 + I6 provisional opens +
//                      I7 auth provenance + final), reconcileWithServerTail (legacy server
//                      tail vs live, Writer D's rule), foldPrice + provisionalOpen (ticks)
//   tick sanity        chart/liveTickBaseline.isSaneLivePriceFor (baselines of THIS key's
//                      symbol only — a store never sees another symbol's closes)
//   liveBarMerge works on chart-shaped bars ({time, open…}); it only ORDERS times (the
//   bucket checks that need chart time are done here in unix and never passed to it), and
//   unix → chart time is order-preserving, so the store hands it unix `time` unchanged.
//
// ⭐ AUTHORITY MODEL (what makes any ordering of server answers / frames converge, S5)
//   • SEALED: each server answer seals the span it CARRIES — [its first row (delta: since),
//     its claim] — where the claim is P1 `complete_through`, or on a legacy answer (no
//     contract fields) liveBarMerge I8: "the response holds a LATER bucket". The union of
//     those spans is `sealedSpans`; a server row inside it is final and immutable until
//     history_rev changes (P1 I2), and an ABSENT row inside it is also the server's (no
//     trades): non-server rows are never inserted there and are removed when a span covers
//     them. `completeThrough` = the greatest claim. Only REST seals: a push FINAL is the
//     feed's close, not a seal (bar-contract.md §5); it ranks above live frames, below a seal.
//   • Closed but unsealed rows: the observation with the greater `rev` (P1 HLC ms — REST
//     rows carry the answer's series_rev, frames their own rev) wins; ties by source rank
//     rest > final > push > tick > local.
//   • Developing: one bar, `t` > every closed row. Frames merge into it with mergePushBar,
//     gated by rev (a frame with rev ≤ the held one is ignored, P1 §2 "greater rev wins").
//     Ticks fold in only while the stream is NOT delivering (ctx.streamLive false) and never
//     move an authoritative open (foldPrice) — S6.
//   • Identity: a payload/frame whose sym / cache_key ticker+tf name another series is
//     ignored (S7); a changed cache_key (grid), a changed adj_basis (P4: the price basis) or a
//     risen history_rev on a FULL answer resets the entry before applying it; on a DELTA it
//     invalidates + sets needsFull.
//   • BASIS (P4, bar-contract.md §2 adj_basis): every LOCAL row carries the adj_basis stamp of
//     the copy it came from (`ab`; absent = an unstamped legacy copy). A server answer keeps a
//     local row only when its basis is PROVEN — by its stamp, or (unstamped) by `basisVerdict`
//     over the rows the answer also carries — never by a single close compared to a tolerance.

import { bucketStartUnix, computeBarTime, isRthBar, etDateOf, etMinuteOfDay, rthCloseMinuteOf, RTH_CLOSE_MIN } from '../../components/chart/barTime'
import { isHolidayISO, TAIL_LAG_WINDOW_MS, TAIL_STATUS_UNPROVEN } from '../../utils/marketSession'
import { bucketEndUnix } from '../../components/chart/liveBuckets'
import { foldOffGridBars, offGrid } from '../../components/chart/offGridBars'
import { isSaneLivePriceFor } from '../../components/chart/liveTickBaseline'
import {
  mergePushBar, reconcileWithServerTail, foldPrice, provisionalOpen, isCompleteOhlc,
} from '../../lib/liveBarMerge'
import { seriesIsSigned } from './seriesDomain'
import {
  ACTION, DEV_SRC, isDateTf, isIntradayTf, parseKey, dateLabelToUnix,
} from './types'
import { deriveStatus } from './status'
import { clampToExtendedSession, sessionClampApplies, inExtendedSession } from './extendedSession'
import { historyReachesTail, prependOlder } from '../../utils/historyPrepend'
import { serverPrice } from '../deviceStore/price'
import { pairCandidate } from '../../lib/cryptoPairs'
import { extBandEnd, sharedSessionKey } from './extBand'
import { seriesStart, seriesStartWord, sameSeriesStart } from './seriesStart'
import { dayLiveOn, shortProofOn } from './liveSoonSwitch'

// ── source ranks (tie-break among equal revs) ────────────────────────────────
const RANK = Object.freeze({ local: 0, tick: 1, push: 2, final: 3, rest: 4 })

const finite = (x) => typeof x === 'number' && Number.isFinite(x)
const numOrNull = (x) => (x == null || x === '' ? null : (Number.isFinite(Number(x)) ? Number(x) : null))
const revOf = (x) => (finite(x) ? x : -Infinity)

// ── state ────────────────────────────────────────────────────────────────────

const EMPTY_BARS = Object.freeze([])
const EMPTY_SPANS = Object.freeze([])

/** A fresh, empty entry for `key`. */
export function initialState(key, ctx = {}) {
  const p = parseKey(key)
  if (!p) throw new Error(`barStore: bad key ${key}`)
  const s = {
    key, sym: p.sym, tf: p.tf,
    bars: EMPTY_BARS, developing: null,
    completeThrough: null, verifiedThrough: null, verifiedAt: null, refreshedAt: null, seriesRev: null, historyRev: null, historyEpoch: null, stagedRise: null,
    cacheKey: null, adjBasis: null, grid: null, tailStatus: null, restFrom: null, serverFrom: null, sealedSpans: EMPTY_SPANS, deltaFrom: null,
    // ⭐ (2026-12-09) THE OLDEST ROW OF THE NAME'S WHOLE SERIES (unix s), or null: the server's newest full intraday answer
    // STATED it (`series_from`: every row an ask that deep can bring starts there). The series is whole while the
    // held rows reach back to it (prefetch holdsWholeSeries: an entry rebuilt or saved shorter proves nothing). Deltas keep
    // it; persist saves it with the copy (decodeEntry restores it)
    wholeFrom: null,
    // (2026-12-31) the first row of the last FULL answer (`unaskedFrom`: is there a stretch between it and an older copy?)
    fullFrom: null,
    // ⭐ (2026-12-22) WHERE THE SYMBOL'S INTRADAY SERIES STARTS, as the server stated it (`series_start`: `{ own, from }`,
    // seriesStart.js), or null: no statement (every symbol that never changed hands, every server whose rule is dry).
    // While set, no row keyed before it is held (`reduce`, below `_reduce`)
    seriesStart: null,
    status: 'empty', baseRev: 0, devRev: 0, depth: 0,
    source: null, restSeen: false, needsFull: true, error: null, invalidatedFor: null,
    gen: 0, pendingHistoryRev: null, depthFloor: 0, localHoleFrom: null, liveGapFrom: null, extGapFrom: null,
    lakeOnly: false,
    // ⭐ (review of #2721) the closed bucket (unix s) the switch painted this copy without: UPDATING until held (ACTION.AWAIT_CLOSED)
    awaitingClosed: null,
    // ⛔⛔ (2026-12-10) the first (unix s) of the proved local bars kept above a full answer that lacks them
    // (`_keepNewerProved`), or null: UPDATING while any is held (status.js), and never saved (persist)
    keptFrom: null,
    // ⭐⭐ (2026-11-18) the route's `newest_bar_is_forming` WITH the bar it describes ({t, forming}), or null
    newestForming: null,
    // ⛔⛔ (2026-12-26, extBand.js) ON A KEY BOTH SESSIONS SHARE (1/5/15/30): `extAnswered`, a server answer IN the extended
    // session landed on this entry; `extWhole`, the entry is known to hold no regular-hours band (true), known it may
    // (false: a regular-hours copy's rows stand below the extended ones), or not judged yet (null). persist saves the
    // `true` with the copy (meta `extWhole`), so a restored copy is not looked at again.
    extAnswered: false, extWhole: null,
    // (diagnostics) the rows the first extended answer's band cut took (applyRest rule 1), or 0
    extCut: 0,
  }
  s.status = deriveStatus(s, { ...ctx, session: ctx.session ?? p.session ?? 'rth' })
  return Object.freeze(s)
}

// ── time helpers (unix seconds only) ─────────────────────────────────────────

const _keyGrid = new Map()
function _gridFor(state) {
  // 60m: the bucket grid of the key ('60e' → clock); the server's `grid` overrides it
  // when it says otherwise (the server owns the row identity).
  if (state.grid === 'eth-clock') return 'clock'
  if (state.grid === 'rth-tv') return 'session'
  let g = _keyGrid.get(state.key)
  if (g === undefined) {
    g = parseKey(state.key)?.grid || 'session'
    if (_keyGrid.size > 5000) _keyGrid.clear()
    _keyGrid.set(state.key, g)
  }
  return g
}

/** Normalize a wire `t` (unix s | unix ms | 'YYYY-MM-DD') to the store's unix seconds. */
export function normT(t, tf) {
  if (typeof t === 'string') {
    // A string whose first 10 characters are a date label is that date (dateLabelToUnix answers NaN for anything else,
    // from its cache once seen: no regex or slice per daily row of a local copy).
    const u = dateLabelToUnix(t.length > 10 ? t.slice(0, 10) : t)
    if (u === u) return u
    t = Number(t)
  }
  if (!finite(t)) return NaN
  let s = t > 1e11 ? Math.floor(t / 1000) : Math.floor(t)
  if (isDateTf(tf) && s % 86400 !== 0) s = dateLabelToUnix(computeBarTime(tf, s))
  return s
}

/** The bucket (store `t`) a trade at unix second `sec` belongs to — THE tick bucket rule: the
 *  tick merge below and liveFeed's tick-source arbitration both read it. */
export function bucketOf(sec, state) {
  const tf = state.tf
  if (isDateTf(tf)) return dateLabelToUnix(computeBarTime(tf, sec))
  return bucketStartUnix(sec, Number(tf), { grid: _gridFor(state) })
}

/** Exclusive END (unix s) of the bucket starting at `t`. */
export function bucketEnd(t, state) {
  const tf = state.tf
  if (tf === 'D' || tf === 'W') return t + 86400
  if (tf === 'M') {
    const d = new Date(t * 1000)
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000
  }
  return bucketEndUnix(t, Number(tf), { grid: _gridFor(state) })
}

/** The frame an answer's rows are read in (applyRest `working`): the entry, on the server's grid when the answer names
 *  one (the server owns row identity), else on its own. persist reads a waiting device copy against an answer in the
 *  same frame (persist.flushJoins, review of #2615). */
export function answerFrame(state, p) {
  return { ...state, grid: p.grid ?? state.grid }
}

// ── bar shapes ───────────────────────────────────────────────────────────────

function _vol(v) { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : 0 }

/** Wire / cache row → store bar (unfrozen), or null when malformed. */
function toBar(r, tf, extra) {
  if (!r || typeof r !== 'object') return null
  const t = normT(r.t ?? r.time, tf)
  const o = Number(r.o ?? r.open), h = Number(r.h ?? r.high), l = Number(r.l ?? r.low), c = Number(r.c ?? r.close)
  // ⛔⛔ (2026-12-07, owner: NYAD never below zero) ANY FINITE SERVER ROW IS A BAR. Price sanity (a non-positive price
  // dropped) is the server's (`bars_fetch._fmt_sqlite_bars`); a breadth count is signed, and the positive-only rule here
  // dropped 3,307 of NYAD's 4,399 days. Not by registry: a row must not depend on whether the registry has landed.
  if (!finite(t) || !isCompleteOhlc({ open: o, high: h, low: l, close: c }, { signed: true })) return null
  const v = r.v ?? r.volume
  // (`vu`: the copy does not know this bar's volume, which is not the same as none: `_noTradeDay`)
  // (`dv`, extBand.js: a saved row only a regular-hours device copy vouched for, persist `_cacheRowOf` `d: 1`)
  if (r.d === 1) return v == null ? { t, o, h, l, c, v: 0, vu: true, dv: true, ...extra } : { t, o, h, l, c, v: _vol(v), dv: true, ...extra }
  return v == null ? { t, o, h, l, c, v: 0, vu: true, ...extra } : { t, o, h, l, c, v: _vol(v), ...extra }
}

// ⛔ ROWS ARE NEVER MUTATED (2026-12-12, the incremental W/M aggregation and every memo filed by a row's identity rely on it):
// a changed bar is a NEW frozen object, in every build
const freezeBar = (b) => (Object.isFrozen(b) ? b : Object.freeze(b))

/** store bar → liveBarMerge chart shape (time stays UNIX — see header). */
function toChartBar(b, sym) {
  if (!b) return null
  const out = { time: b.t, open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v, sym }
  if (b.provisional) out.provisional = true
  if (b.final || b.fin) out.final = true
  if (finite(b.authHigh)) out.authHigh = b.authHigh
  if (finite(b.authLow)) out.authLow = b.authLow
  if (finite(b.tradeTs)) out.tradeTs = b.tradeTs
  return out
}

function fromChartDev(cb, rev, src, ticked = false) {
  const d = { t: cb.time, o: cb.open, h: cb.high, l: cb.low, c: cb.close, v: _vol(cb.volume), rev: finite(rev) ? rev : null, src }
  if (ticked) d.ticked = true
  if (cb.provisional) d.provisional = true
  if (finite(cb.authHigh)) d.authHigh = cb.authHigh
  if (finite(cb.authLow)) d.authLow = cb.authLow
  if (finite(cb.tradeTs)) d.tradeTs = cb.tradeTs
  return Object.freeze(d)
}

/** The developing bar as a CLOSED row (its bucket ended without a seal/final). */
function devToRow(d) {
  // A bar a tick has touched (or opened) ranks as a tick: its values are not the server's.
  // A forming row restored from the caches (LOCAL) closes as a local row: it never ranks 'rest'.
  const rank = d.src === DEV_SRC.TICK || d.provisional || d.ticked ? 'tick'
    : (d.src === DEV_SRC.SERVER ? 'rest' : (d.src === DEV_SRC.LOCAL ? 'local' : 'push'))
  // a bar ticks made or touched TRADED: no volume on it means unknown (`vu`), never none
  const vu = rank === 'tick' && !(d.v > 0) ? { vu: true } : null
  return freezeBar({ t: d.t, o: d.o, h: d.h, l: d.l, c: d.c, v: d.v, rev: d.rev ?? null, fin: false, src: rank, ...vu })
}

// ── closed-row merge (the one rule for `bars`) ───────────────────────────────

function _idx(bars, t) {  // first index with bars[i].t >= t
  let lo = 0, hi = bars.length
  while (lo < hi) { const m = (lo + hi) >> 1; if (bars[m].t < t) lo = m + 1; else hi = m }
  return lo
}

/** The longest a bucket of `tf` can run past any second inside it: `bucketEnd(t, state) - t` never exceeds it for a finite
 *  `t` (a D/W bucket ends 86400 s after its start, a month at most 31 days after any second of it; an intraday bucket
 *  starts at or before `t` and lasts at most one period, `bucketEndUnix`'s own `(tf > 0 ? tf : 5) * 60`, or an hour on
 *  60m, whose session-grid stubs are SHORTER). */
function _bucketRoom(tf) {
  if (tf === 'D' || tf === 'W') return 86400
  if (tf === 'M') return 31 * 86400
  const n = Number(tf)
  return n === 60 ? 3600 : (n > 0 ? n : 5) * 60
}

/** A `t` whose bucket end is always computable (a finite second well inside Date's range): only for such a `t` may the
 *  end be skipped. Any other `t` computes it first, as before (on the 60m session grid that end throws past Date's range,
 *  and the caller sees the same throw). */
const _lazyEnd = (t) => typeof t === 'number' && t > -8.6e12 && t < 8.6e12

/** Does the bucket at `t` end by `c`: `bucketEnd(t, state) <= c`, its end computed only when it decides (a bucket at
 *  `t` ends by `t + room`, `_bucketRoom`). Same answer as computing it first, for every `t` and `c`. */
function _endsBy(t, c, state, room) {
  return (_lazyEnd(t) && t + room <= c) || bucketEnd(t, state) <= c
}

/** Is the bucket starting at `t` inside a sealed span?
 *  ⭐ PERF (smoothness trace 2026-11-26, 5m+60m board: 6.6 ms of the 18 a flip spends in `_applyLocal`; on the 60m session
 *  grid each `bucketEnd` is an ET minute-of-day and a session close, asked for every row a copy brings): the bucket's end
 *  is computed only when it decides. Never for a span that starts after `t`, and not for a span ending at least one whole
 *  bucket (`_bucketRoom`) after `t`: that bucket ends inside it whatever its grid. Same answer as computing it first, for
 *  every `t` (one outside `_lazyEnd` computes it first, as before). */
function _inSpans(state, t) {
  const sp = state.sealedSpans
  if (!sp || !sp.length) return false
  const lazy = _lazyEnd(t)
  const near = lazy ? t + _bucketRoom(state.tf) : NaN   // the bucket at `t` ends by `near`
  let e = lazy ? undefined : bucketEnd(t, state)
  for (const [a, c] of sp) {
    if (!(t >= a)) continue
    if (near <= c) return true
    if (e === undefined) e = bucketEnd(t, state)
    if (e <= c) return true
  }
  return false
}
/** A held row is sealed when the server sent it and a sealed span covers it. */
const _isSealed = (state, row) => row.src === 'rest' && _inSpans(state, row.t)
/** Public: is this closed row of `state` sealed (final)? */
export const isSealedRow = (state, row) => !!row && _isSealed(state, row)
/** Public: is the bucket at `t` inside a sealed span (server-final, incl. absences)? */
export const inSealedSpan = (state, t) => _inSpans(state, t)

/** Where the next `since=` delta must start: the first closed row after the newest sealed
 *  one (a delta from later would leave it un-re-read), else the developing / last bar. */
function computeDeltaFrom(st) {
  const d = _deltaFromHeld(st)
  // A live gap (below) must be re-read: the delta starts no later than its first missing bucket.
  const g = finite(st.extGapFrom) ? Math.min(st.extGapFrom, st.liveGapFrom ?? Infinity) : st.liveGapFrom
  const from = Math.min(finite(g) ? g : Infinity, _notVouchedFrom(st, d) ?? Infinity)
  return (finite(from) && (d == null || from < d)) ? from : d
}
/**
 * ⛔ (2026-12-30) A CANDLE NO ANSWER HAS VOUCHED FOR IS ASKED FOR AGAIN. The server has a closed candle some seconds after it ends, so an
 * answer from just before that comes without it. That answer settles the live gap (applyRest: one read a gap), and the next delta started
 * at the running candle, the first thing behind the sealed rows. The closed one was never asked for again: the next answer's proof was
 * read as "nothing traded there", and the chart kept the hole as long as it was open, unless the stream brought that candle itself.
 * So the next delta starts no later than the first bucket behind the newest sealed row that no answer has vouched for (the bucket the
 * proof ends inside is not). Only its START moves, over buckets this entry holds nothing of: no request is added, each row it brings is
 * one that was missing, and it is over as soon as the proof reaches `d`. (A saved copy under a live candle starts there already:
 * `_gapsUnder`.)
 */
function _notVouchedFrom(st, d) {
  const i = _firstUnsealedAfterSealed(st), vt = numOrNull(st.verifiedThrough)
  if (!i || d == null || vt == null || vt >= d) return null
  // (a copy of 1m - 30m has the rows, and the proof, of both sessions)
  return liveGapStart({ ...st, verifiedThrough: bucketOf(vt, st) }, st.bars[i - 1].t, d, Number(st.tf) < 60 ? 'eth' : undefined)
}
// ⭐ PERF (2026-11-30, noon profiles of run 46466791058, one live chart: this walk 0.9 s of CPU a minute) the walk back
// to the newest sealed row runs on EVERY action (finalize), live ticks included, and on a copy whose newest rows are live
// (unsealed) it walked every one of them, `_inSpans` per row. Its answer depends only on the rows (a frozen array: same
// identity, same rows), the sealed spans and the bucket grid (key, tf, grid), so it is kept per rows array: a tick that
// moves only the developing bar reads it back in O(1).
const _heldWalk = new WeakMap()   // frozen bars array -> { spans, key, tf, grid, i }
/** (tests) rows the walk has visited, a counter the O(1) rail reads (reducer.deltaWalk.test.js) */
export const _deltaWalkStats = { rows: 0 }
function _firstUnsealedAfterSealed(st) {
  const bars = st.bars
  const c = _heldWalk.get(bars)
  if (c && c.spans === st.sealedSpans && c.key === st.key && c.tf === st.tf && c.grid === st.grid) return c.i
  let i = bars.length
  while (i > 0 && !_isSealed(st, bars[i - 1])) { i--; _deltaWalkStats.rows++ }
  if (Object.isFrozen(bars)) _heldWalk.set(bars, { spans: st.sealedSpans, key: st.key, tf: st.tf, grid: st.grid, i })
  return i
}
function _deltaFromHeld(st) {
  const bars = st.bars
  const i = _firstUnsealedAfterSealed(st)
  if (i < bars.length) return bars[i].t
  if (st.developing) return st.developing.t
  return bars.length ? bars[bars.length - 1].t : null
}

// ── the live gap (P3-S2b) ────────────────────────────────────────────────────
// A LIVE source (push frame / tick) can open a developing bucket while buckets the SERVER NEVER
// VOUCHED FOR lie between the newest closed row and it (the closed-bar read stalled, a cold or
// switched key, a dropped stream). A bucket is missing only if it starts at or after
// max(verifiedThrough, end of the newest row): a thin name's quiet buckets that the server's
// verified_through covers are proven EMPTY, not missing. The entry records the first missing
// bucket (`liveGapFrom`); the delta starts at it (computeDeltaFrom) and the store kicks ONE read
// (index.js). Nothing else: status is untouched and the forming candle still paints (the chart
// draws no slot for an absent bucket). ANY server answer clears it. Only a live action that OPENS
// a new bucket sets it.

/** Is `sec` a minute of the key's session on an exchange trading day? */
function _sessionMinute(state, sec, session) {
  const iso = etDateOf(sec)
  const dow = new Date(iso + 'T12:00:00Z').getUTCDay()
  if (dow === 0 || dow === 6 || isHolidayISO(iso)) return false
  if ((session ?? _sessionOf(state)) === 'eth') { const m = etMinuteOfDay(sec); return m >= 240 && m < 1200 }
  return isRthBar(sec)
}
function _sessionOf(state) {
  const p = parseKey(state.key)
  return p?.session === 'eth' ? 'eth' : 'rth'
}
/** The next time to look at after the out-of-session minute at `sec`: a closed day, and the hours before and after a
 *  session, are stepped over whole (a clock change lands an hour off and is looked at again). */
function _nextLook(sec, eth) {
  const iso = etDateOf(sec)
  const dow = new Date(iso + 'T12:00:00Z').getUTCDay()
  const m = etMinuteOfDay(sec)
  const open = eth ? 240 : 570
  const closed = dow === 0 || dow === 6 || isHolidayISO(iso)
  return sec - (sec % 60) + (!closed && m < open ? open - m : 1440 - m) * 60
}
/** First EXPECTED bucket start strictly between closed row `lastT` and bucket `devT`, or null. */
export function liveGapStart(state, lastT, devT, session = _sessionOf(state)) {
  if (isDateTf(state.tf) || !finite(lastT) || !finite(devT) || devT <= lastT) return null
  // ⭐ SERVER PROOF FIRST (bar-contract.md §verified_through). A bucket the server VOUCHED for is
  // not missing when it holds no row — it is a proven-empty bucket (a thin name's quiet minute).
  // So a bucket is missing only if it starts at or after max(verifiedThrough, end of the newest row).
  const vt = numOrNull(state.verifiedThrough)
  const floor = Math.max(bucketEnd(lastT, state), vt != null ? vt : -Infinity)
  let cur = floor
  // Bounded walk: closed days and the hours outside a session are stepped over (`_nextLook`).
  for (let n = 0; cur < devT && n < 8000; n++) {
    if (_sessionMinute(state, cur, session)) {
      const b = bucketOf(cur, state)
      if (b < floor) { cur = bucketEnd(b, state); continue }   // vouched for by the server
      return b >= devT ? null : b
    }
    cur = _nextLook(cur, session === 'eth')
  }
  return null
}

/**
 * ⛔ (2026-12-10) THE SAME GAP, BEFORE AND AFTER THE REGULAR SESSION, of a key both sessions share (1m - 30m): a copy not yet
 * answered that ends at the close, under a live candle at 17:05. Only an extended view draws those hours (prefetch and the
 * chart ask it there). ⛔ A QUIET NAME IS NOT A GAP: 48 of 50 list names have an empty 5m bucket in the ten minutes before any
 * moment of the pre-market, so what the server VOUCHED for (`verified_through`, kept with the copy: liveGapStart) is empty,
 * not missing. (An answer's rows are of both sessions, whichever was asked for, and so is its proof.)
 */
function _extGapStart(state, bars, devT) {
  if (state.restSeen || _sessionOf(state) === 'eth' || !EXT_GAP_TFS.has(state.tf) || !bars.length || !sessionClampApplies(state.sym)) return null
  return liveGapStart(state, bars[bars.length - 1].t, devT, 'eth')
}
/**
 * How far a copy's proof is SURE to reach (unix s; null: it has none), as the paint reads it (prefetch `_bucketsBehind`): never that of
 * a tail marked `unverified`, and only TAIL_LAG_WINDOW_MS short of its end, for the server can stamp it just past a roll, before the
 * bucket that closed is stored. The bucket it then ends inside may have traded after it: it counts as not proven.
 */
export const provenTo = (s) => (s.tailStatus !== TAIL_STATUS_UNPROVEN && finite(s.verifiedThrough) ? bucketOf(s.verifiedThrough - TAIL_LAG_WINDOW_MS / 1000, s) : null)

/**
 * Both gaps under a live candle at `devT`. ⛔ (2026-12-30) UNTIL THE SERVER HAS ANSWERED FOR THE COPY, ITS PROOF SAYS NO MORE THAN
 * `provenTo`, the live feed's own reading (liveFeed `_place`). A copy saved at 10:03 is proven to 10:03 and holds no 10:00 candle (a
 * forming one is not saved). Taken up again at 10:06, the stream's 10:05 candle landed on it once its answer was over a second late;
 * the 10:00 candle read as vouched for, so nothing was marked, and the chart was drawn without it until the answer came.
 * ⛔ An ANSWERED copy is read as ever (liveGapStart): the stream carries it on from there, and of a thin name every quiet bucket would
 * be a gap, and a request. (`uct.shortProof` = '0', liveSoonSwitch: every copy is read so.)
 */
const _gapsUnder = (state, bars, devT) => {
  const s = state.restSeen || !shortProofOn() ? state : { ...state, verifiedThrough: provenTo(state) }
  return { liveGapFrom: liveGapStart(s, bars[bars.length - 1].t, devT), extGapFrom: _extGapStart(s, bars, devT) }
}
const EXT_GAP_TFS = new Set(['1', '5', '15', '30'])

const MAX_SPANS = 16
/** Union `[a, c]` into a sorted, disjoint span list (frozen). */
function addSpan(spans, a, c) {
  if (!finite(a) || !finite(c) || c <= a) return spans
  const all = [...spans, [a, c]].sort((x, y) => x[0] - y[0])
  const out = []
  for (const [x, y] of all) {
    const last = out[out.length - 1]
    if (last && x <= last[1]) last[1] = Math.max(last[1], y)
    else out.push([x, y])
  }
  const kept = out.length > MAX_SPANS ? out.slice(out.length - MAX_SPANS) : out
  const same = kept.length === spans.length && kept.every((s2, i) => s2[0] === spans[i][0] && s2[1] === spans[i][1])
  return same ? spans : Object.freeze(kept.map((x) => Object.freeze(x)))
}

const _STREAM_SRC = Object.freeze({ tick: true, push: true, final: true })
const _streamed = (r) => r.src === 'final' || r.src === 'push'
/** Should `inc` replace `held` at the same t? */
function _wins(inc, held, state) {
  // A server row always replaces a LOCAL copy (persisted rows are re-read, never trusted
  // over the server — S8); otherwise a sealed row is immutable.
  if (inc.src === 'rest' && held.src === 'local') return true
  if (_isSealed(state, held)) return false
  // ⛔ (2026-12-22, the c-arw A/B: 25 of 114 big 60m changes) BETWEEN A LAKE ROW AND ANOTHER LOCAL COPY'S ROW OF ONE BUCKET,
  // THE SHAPE DECIDES, whichever landed first (`_partOfLake`): the lake's wins only over a part of its bucket (a frozen
  // partial hour); otherwise the other copy's row (bars-api's, review of #6072 F1 / F2) is kept. Before this, an UNSTAMPED
  // copy (a pack record, a device copy: no `rev`) tied with the lake's rows and lost to a lake landing after it, so a
  // spike-repaired row became the lake's wick and was written back under the next answer (persist.savedFrozenHeal H3).
  if (inc.src === 'local' && held.src === 'local' && !inc.lk !== !held.lk) return inc.lk ? _partOfLake(held, inc) : !_partOfLake(inc, held)
  // ⭐ (2026-12-11) A FRAME MARKED `rest_post_close` NEVER REPLACES A FINAL WE HOLD. The stream marks an ENDED post-market
  // bucket it built from the vendor's REST minute bars, which carry late closing-price prints for a while (META 60m 16:00:
  // 286,780 on the stream, 119,202 in the store and, by 22:15 ET, in the vendor's own bars). Where the chart already holds
  // that bucket closed (a server row that was not forming, a saved copy, a final), the store and the settle are the judges
  // and the frame changes nothing; where it holds none, or a forming one (a reconnect's gap fill), it is taken as ever.
  if (inc._rpc && _holdsFinal(held, state)) return false
  // ⛔ (2026-12-04, production, the wire: the stream sent IWM's closed 11:30 ET hour as `final` with open 277.48 and volume
  // 475,381; the server's /api/bars row of that hour, already held, said open 276.88 and volume 1,666,081. The frame
  // carried a `rev`, the server row none, so the frame won and the chart drew a candle built from part of its hour for
  // the rest of the day; a later /api/bars answer lost to it the same way) BETWEEN A STREAM ROW AND A SERVER ROW OF THE
  // SAME CLOSED BUCKET, THE ONE HOLDING LESS VOLUME NEVER REPLACES THE OTHER: a bucket's volume only grows as its trades
  // are counted, so the smaller one was built from part of it. Equal volumes, and two rows of the same kind, are
  // decided below as before.
  if (_STREAM_SRC[inc.src] && held.src === 'rest' && inc.v < held.v) return false
  if (inc.src === 'rest' && _STREAM_SRC[held.src] && inc.v > held.v) return true
  if (inc._sealed) return true
  // ⛔ (2026-12-30) ...AND UNTIL AN ANSWER IS PROVEN TO THE END OF THE BUCKET, THE ONE COUNTING MORE STANDS, whatever the revs. The
  // store has a bucket's last minute 1.4-4.2 s after it closed: a server row read before that is the candle without it, under a
  // `rev` newer than the stream's. (`answerThrough`: the proof of the answer being merged, applyRest; else the newest one held.
  // What it is sure to hold: `_sureTo`.)
  if (inc.v !== held.v && isIntradayTf(state.tf) && (inc.src === 'rest' ? _streamed(held) : held.src === 'rest' && _streamed(inc))) {
    const through = state.answerThrough ?? state.verifiedThrough
    if (through != null && _sureTo(state, through) < bucketEnd(held.t, state)) return inc.v > held.v
  }
  // ⛔ (2026-12-30) ...AND THE CLOSED CANDLE A NEW CONNECTION STARTS WITH CARRIES NO `rev` (remote_broadcaster `subscribe`). Over the
  // stream's own half-formed one, closed as it stood by an answer or a later candle, it is the newer word unless it counts less.
  if (inc.src === 'final' && inc.rev == null && held.src === 'push' && inc.v >= held.v) return true
  const ri = revOf(inc.rev), rh = Math.max(revOf(held.rev), revOf(_restatedRev.get(held)))
  if (ri !== rh) return ri > rh
  return RANK[inc.src] >= RANK[held.src]
}

/** `held` is a CLOSED bucket's final row: a server row that was not the answer's forming bar, a saved copy of one, or a
 *  stream final (see `_wins`, `rest_post_close`). */
function _holdsFinal(held, state) {
  if (held.src === 'final' || held.src === 'local') return true
  if (held.src !== 'rest') return false
  const nf = state.newestForming
  return !(nf && nf.forming === true && nf.t === held.t)
}

/**
 * ⛔ (2026-12-22, builders/volume-flip-1222.md) IS THE LOCAL ROW `part` A PART OF THE LAKE ROW `lake`'S BUCKET: THE BUCKET AS
 * IT STOOD PART-WAY THROUGH? Devices hold closed 60m / 30m rows the intraday pack froze part-way through their hour (UBER
 * 12-21 09:30 60m: volume 1,734,257, low 60.215, against the full hour's 3,466,871 and 59.83), and nothing re-reads an
 * interior row of a held copy but the server's answer. Where the lake (the vendor's minute files, resampled) held the full
 * hour, a saved copy landing after it took the bucket (its rows carry a `rev`, the lake's none: `_wins`), and the chart
 * repainted an old candle wrong; in the other order the frozen candle stayed over the full one the lake had just brought.
 * Such a row loses to the lake's, whichever landed first. ONLY THAT SHAPE (review of #6072, F1): the lake is proven equal
 * to the VENDOR (lake-parity-pr0), not to bars-api, whose rows a saved copy holds. bars-api's spike repairs (a narrower
 * range, the same volume: spike_repairs.py, GEV 12-14 low 713.82 against the lake's 684.656) and the days the lake is the
 * thinner copy (e3) are bars-api's right answers, and they never lose. All of:
 *   open    the same, within LAKE_PRICE_TOL (the 4-decimal grain; half-up against Python's `round`, lake-parity R5)
 *   volume  SMALLER than the lake's by more than max(LAKE_VOL_FLOOR shares, LAKE_VOL_FRAC) (pack_reconcile's noise floor;
 *           the 30m / 60m roll-up grain, R6, is a few shares). A bucket's volume only grows as its trades are counted,
 *           the doctrine the stream-vs-server rule above keeps; an unknown volume (`vu`) proves nothing
 *   range   inside the lake's (high no higher, low no lower, within LAKE_PRICE_TOL); the close is free
 * Anything else keeps the other copy's row (`_wins`) until the server's answer judges it. Never on an early-close
 * day (R2: the files hold no minute from 13:01 to 15:59). (Only a lake load marks a row, and the lake is intraday only,
 * historyLake/piece SERIES_IDS: R4, a day bar is not its minutes, cannot arise.) Pure.
 */
export const LAKE_PRICE_TOL = 1.5e-4
export const LAKE_VOL_FLOOR = 100
export const LAKE_VOL_FRAC = 0.001
function _partOfLake(part, lake) {
  if (rthCloseMinuteOf(lake.t) !== RTH_CLOSE_MIN) return false
  if (part.vu || lake.vu) return false
  if (!(Math.abs(part.o - lake.o) <= LAKE_PRICE_TOL)) return false
  if (!(lake.v - part.v > Math.max(LAKE_VOL_FLOOR, LAKE_VOL_FRAC * lake.v))) return false
  return part.h <= lake.h + LAKE_PRICE_TOL && part.l >= lake.l - LAKE_PRICE_TOL
}

/**
 * Merge sorted, unique `rows` (store bars, each with `src`, optional `_sealed`) into
 * `state.bars`. `span` = [from, C] of a server answer: inside it, held non-server rows the
 * answer does not contain are removed (absence in the sealed region is the server's).
 * Returns the new bars array (the SAME array when nothing changed).
 */
function mergeRows(state, rows, span = null) { return _mergeRows(state, rows, span, true) }
/** (rails) the same merge with the walk over every held row (`skip` false): the two must agree on every input */
export const __mergeRowsForTests = (state, rows, span = null, skip = true) => _mergeRows(state, rows, span, skip)
// ⚡ (2026-12-04, a 0.7 s list walk on the owner's board layout, CPU profile of production: a LIVE bar frame spent
// 13-43 ms here, a lake piece 50) THE WALK COVERS ONLY THE ROWS AN ANSWER CAN TOUCH. One live bar merged into 20,000-50,000
// held rows walked every one of them, row by row. A held row older than both the first incoming row and the span's
// start is kept as it is (nothing below compares it), and so is every held row after the last incoming row once it is
// past the span's end: those two runs are copied whole, and the loop walks what lies between.
function _mergeRows(state, rows, span, skip) {
  const held = state.bars
  if (!rows.length && !span) return held
  let out = []
  let changed = false
  let i = 0, j = 0
  const room = _bucketRoom(state.tf)
  const grain = !pairCandidate(state.sym)      // (a currency pair is served to every digit the vendor gave: 4 decimals show)
  const inSpan = (t) => span && t >= span[0] && finite(span[1]) && _endsBy(t, span[1], state, room)
  const strip = (r) => { if (!('_sealed' in r) && !('_rpc' in r)) return freezeBar(r); const { _sealed, _rpc, ...b } = r; return freezeBar(b) }
  if (skip) {
    const firstT = rows.length ? rows[0].t : Infinity
    const from = span ? Math.min(firstT, span[0]) : firstT
    if (finite(from)) { const k = _idx(held, from); if (k > 0) { out = held.slice(0, k); i = k } }
  }
  while (i < held.length || j < rows.length) {
    // every incoming row is placed, and the held rows left start after the span's end: none of them can change
    if (skip && j >= rows.length && (!span || !finite(span[1]) || held[i].t > span[1])) {
      if (!changed) return held
      for (; i < held.length; i++) out.push(held[i])
      break
    }
    const h = held[i], r = rows[j]
    if (r === undefined || (h !== undefined && h.t < r.t)) {
      if (inSpan(h.t) && h.src !== 'rest') { changed = true } else out.push(h)
      i++
    } else if (h === undefined || r.t < h.t) {
      // A new bucket. Inside the sealed region only the server may add one.
      if (r.src !== 'rest' && _inSpans(state, r.t)) { j++; continue }
      out.push(strip(r)); changed = true; j++
    } else {
      if (_wins(r, h, state) && !_sameBar(r, h)) {
        const d = grain ? _asDrawn(r, h) : r
        if (_sameBar(d, h)) out.push(h)            // (the same answer again, the drawn prices put back: nothing changed)
        else if (_restates(d, h)) { _restatedRev.set(h, Math.max(revOf(_restatedRev.get(h)), revOf(d.rev))); out.push(h) }
        else { out.push(strip(d)); changed = true }
      } else out.push(h)
      i++; j++
    }
  }
  return changed ? out : held
}

/**
 * ⛔ A CANDLE IS NOT REDRAWN FOR A DIFFERENCE BELOW THE SERVER'S OWN GRAIN (2026-12-10). The grain is 4 decimals
 * (bars_fetch PRICE_DP) and the device packs hold it, but bars-api's store kept the live feed's longer prices until #4497
 * and still holds those rows: AEIS 222.9513 from the device, 222.951321 in the answer 0.2 s later (60 of one sweep's 89
 * redraws). The row `inc` takes the place of `held` with the prices already drawn, where all four are the same price at
 * that grain. A price under 1 has none to spare, nor has a currency pair (`_mergeRows`): they are compared as they are.
 */
function _asDrawn(inc, held) {
  const same = (a, b) => a === b || (a >= 1 && b >= 1 && serverPrice(a) === serverPrice(b))
  if (inc.o === held.o && inc.h === held.h && inc.l === held.l && inc.c === held.c) return inc
  return same(inc.o, held.o) && same(inc.h, held.h) && same(inc.l, held.l) && same(inc.c, held.c)
    ? { ...inc, o: held.o, h: held.h, l: held.l, c: held.c } : inc
}

/**
 * ⚡ A LIVE ROW THAT ONLY RESTATES A CLOSED ROW WE HOLD CHANGES NOTHING (owner 2026-11-20: typing
 * SPY / QQQ / IWM on 1m reached the live candle 1-4 s after the chart painted). On connect the
 * stream sends the last ~15 closed minutes (`final`, each with a `rev`) before the forming one;
 * the /api/bars answer already holds those rows with the SAME values but no `rev`, so every frame
 * "won" on rev, re-sourced its row and bumped baseRev: ~15 full chart rebuilds (~30 ms each,
 * measured on production) queued in front of the live candle. A server or final row with the
 * same t/o/h/l/c/v is kept as it is; a correction (any value differs) still replaces it.
 *
 * The restating frame's rev is still OWED to the row (review of #2241): an older frame for the same
 * minute (rev between the two) must keep losing, as it did when the row carried the newer rev. It is
 * remembered beside the frozen row in `_restatedRev` (keyed by the row object, so it lives exactly as
 * long as the row) and `_wins` reads the larger of the two — the row and baseRev stay untouched.
 */
const _restatedRev = new WeakMap()
function _restates(inc, held) {
  return inc.src !== 'rest' && (held.src === 'rest' || held.src === 'final') &&
    inc.o === held.o && inc.h === held.h && inc.l === held.l && inc.c === held.c && inc.v === held.v
}

function _sameBar(a, b) {
  return a.t === b.t && a.o === b.o && a.h === b.h && a.l === b.l && a.c === b.c && a.v === b.v &&
    (a.rev ?? null) === (b.rev ?? null) && !!a.fin === !!b.fin && a.src === b.src
}

/** Sort + dedupe (last wins) + fold off-grid strays (intraday) — ONCE, at ingest. */
function ingestRows(raw, state, extra) {
  if (!Array.isArray(raw) || raw.length === 0) return []
  // (preIngestLocal) the same rows, built ahead of this dispatch in tasks of their own: used once, only for the very
  // series, grid and stamps they were built for
  const pre = _preIngested.get(raw)
  if (pre) {
    _preIngested.delete(raw)
    if (pre.sig === _ingestSig(state, extra)) { _ingestCount.aheadUsed += pre.rows.length; return pre.rows }
    _ingestCount.aheadMissed += 1
  }
  // ...or still being built (preIngestLocal, between two of its tasks): this dispatch takes the build over, keeps the rows
  // built so far and builds only the rest (a chart's own hydrate landing on a background one's build, review of #4777)
  const job = _building.get(raw)
  let from = 0
  let rows = []
  if (job && job.sig === _ingestSig(state, extra)) {
    job.taken = true
    _building.delete(raw)
    from = job.next
    rows = job.rows
    _ingestCount.aheadTaken = (_ingestCount.aheadTaken || 0) + 1
  }
  const n = raw.length - from
  if (extra?.src === 'local') {
    _ingestCount.dispatchLocal += n
    // (2026-12-11) by source, with the biggest single build and the builds over one chunk: "no big copy in a press"
    const src = _ingestSource || 'other'
    _ingestCount[`local:${src}`] = (_ingestCount[`local:${src}`] || 0) + n
    if (n > (_ingestCount[`localMax:${src}`] || 0)) _ingestCount[`localMax:${src}`] = n
    if (n > PRE_INGEST_CHUNK) _ingestCount[`localBig:${src}`] = (_ingestCount[`localBig:${src}`] || 0) + 1
  } else _ingestCount.dispatchOther += n
  _toBars(raw, from, raw.length, state.tf, extra, rows)
  return _finishRows(rows, state)
}
function _toBars(raw, from, to, tf, extra, rows) {
  for (let i = from; i < to; i++) { const b = toBar(raw[i], tf, extra); if (b) rows.push(b) }
}
function _finishRows(rows, state) {
  const tf = state.tf
  if (!isDateTf(tf)) {
    const p = parseKey(state.key)
    rows = foldOffGridBars(rows, tf, { showExtended: _gridFor(state) === 'clock' || p?.session === 'eth' })
    // ⭐ A bar outside its ET day's extended session (a 20:00 bar, a held IndexedDB row from before the server
    // refused them) never enters the store: a delta answer would never delete it (`extendedSession.js`).
    rows = clampToExtendedSession(rows, p?.sym)
  }
  rows.sort((a, b) => a.t - b.t)
  const out = []
  for (const r of rows) {
    if (out.length && out[out.length - 1].t === r.t) out[out.length - 1] = r
    else out.push(r)
  }
  return out
}

// ⚡ (2026-12-08, production: a walk's key pressed while a background lake join ran waited 26-37 ms for it; CPU profile
// of 30 presses: 662 ms inside the joins' dispatches, 703 ms of all dispatches in `ingestRows`) A BACKGROUND JOIN'S ROWS
// ARE BUILT BEFORE ITS DISPATCH, IN SHORT TASKS. `ingestRows` is a pure function of the raw rows, the entry's series
// (key, timeframe, grid) and the stamps a local copy carries, and it was about 70% of a join's one task. A caller with a
// copy nothing waits on (network.lakeSeed) builds it here first, PRE_INGEST_CHUNK rows a task (`yieldTask`: the lake
// load's own, which stops yielding the moment a press waits on the load), then the fold, the clamp and the sort in one
// more task; the dispatch that follows finds the rows made (`_preIngested`, keyed by the raw array itself, used once)
// and only merges them. A copy whose entry changed series, grid or stamp meanwhile is built again in the dispatch,
// exactly as before: the signature decides, never the caller.
export const PRE_INGEST_CHUNK = 2000
const _preIngested = new WeakMap()   // raw rows -> { sig, rows }
const _ingestSig = (state, extra) =>
  `${state.key}|${state.tf}|${_gridFor(state)}|${extra?.rev ?? ''}|${extra?.fin ? 1 : 0}|${extra?.src ?? ''}|${extra?.ab ?? ''}|${extra?.lk ? 1 : 0}|${extra?.dv ? 1 : 0}`
/**
 * The entry a LOCAL copy's rows are ingested on, and the stamps they carry: ONE place, read by `_applyLocal` (the dispatch)
 * and by `preIngestLocal` (ahead of it), so a payload's series rev, price-basis stamp and grid can never be read two ways.
 */
function _localIngest(state, p, source = null) {
  const rev = numOrNull(p?.series_rev ?? p?.seriesRev)
  const ab = _stampOf(p)
  // (`lk`: the row is the LAKE'S, `_partOfLake`. It goes with the row; a row that replaces it carries none)
  const lk = source === 'lake' ? { lk: true } : null
  // ⛔⛔ (2026-12-26, extBand.js) `dv`: the row is a REGULAR-HOURS DEVICE copy's (the main pack, no `eth`) on a key both
  // sessions share. A band day is a day of such rows ONLY (`extBandEnd`), so a thin name's real day with no pre- or
  // post-market trade, held from the lake, a saved copy or the server, is never read as one. A row that replaces it carries none.
  const dv = source === 'device' && p?.eth !== true && sharedSessionKey(state.key) ? { dv: true } : null
  return { working: { ...state, grid: p?.grid ?? state.grid }, extra: { rev, fin: false, src: 'local', ...(ab != null ? { ab } : {}), ...lk, ...dv } }
}
/**
 * Build a LOCAL copy's rows (a lake load, a saved copy, a device copy) ahead of its dispatch. Resolves true when they were
 * built. `source`: 'lake' for a lake load (its rows are marked the lake's, `_partOfLake`; the dispatch marks them the
 * same way, so a build without it is not used). `payload`: the action payload the rows will ride in (its `series_rev`, `adj_basis`, `grid`: what the dispatch
 * ingests them with); none is a lake load's `{ sym, bars }`.
 * ⚡ (2026-12-11) ...and the saved and device copies a PRESS applies (persist.hydrate): the heap profile of 78 typed presses
 * on production put 17.5 MB of every press's allocations in `_toBars` inside a local copy's dispatch (a 30k-row saved
 * history built in the one task that also merges it). Built here, PRE_INGEST_CHUNK rows a task, the dispatch only merges.
 */
export async function preIngestLocal(raw, state, yieldTask = null, payload = null, source = null) {
  if (!Array.isArray(raw) || raw.length === 0 || !state) return false
  const { working, extra } = _localIngest(state, payload, source)
  const sig = _ingestSig(working, extra)
  // (2026-12-11, review of #4777) the build in progress, where a dispatch of the same rows can TAKE IT OVER (ingestRows):
  // the rows built so far are kept, only the rest is built there, and this loop stops
  const job = { sig, rows: [], next: 0, taken: false }
  _building.set(raw, job)
  try {
    for (let i = 0; i < raw.length; i += PRE_INGEST_CHUNK) {
      if (i > 0 && yieldTask) await yieldTask()
      if (job.taken) return false
      const to = Math.min(raw.length, i + PRE_INGEST_CHUNK)
      _toBars(raw, i, to, working.tf, extra, job.rows)
      job.next = to
      _ingestCount.ahead += to - i
    }
    if (yieldTask) await yieldTask()
    if (job.taken) return false
    _preIngested.set(raw, { sig, rows: _finishRows(job.rows, working) })
    return true
  } finally { if (_building.get(raw) === job) _building.delete(raw) }
}
/** raw rows -> the build of them in progress ({ sig, rows, next, taken }): preIngestLocal's, taken over by a dispatch */
const _building = new WeakMap()
/** Forget rows built ahead for `raw` (a copy whose dispatch was refused before it ingested: nothing holds them then). */
export function dropPreIngested(raw) { if (raw && typeof raw === 'object') _preIngested.delete(raw) }
/**
 * ...and BY SOURCE (2026-12-11): `local:<source>` the rows a local copy of that source built inside its dispatch
 * (pack, idb, lake, device, mem), `localMax:<source>` the biggest single such build, `localBig:<source>` how many of them
 * were more than one chunk (PRE_INGEST_CHUNK). `__uctIngest(true)` returns the counters and then zeroes the maxima: a
 * harness asks it before a press and reads the maxima of that press after it.
 *
 * Numbers only, for a measurement harness (`window.__uctIngest()`): raw rows built INSIDE a dispatch (`dispatchLocal`: a
 * local copy's, the number a press should keep at zero; `dispatchOther`: a server answer's), rows built AHEAD
 * (`ahead`) and used (`aheadUsed`), and built-ahead rows a dispatch could not use (`aheadMissed`: the entry changed series,
 * grid or stamp meanwhile). Cumulative for the page: a harness reads it before and after a press.
 */
let _ingestSource = null
const _ingestCount = { dispatchLocal: 0, dispatchOther: 0, ahead: 0, aheadUsed: 0, aheadMissed: 0 }
export function ingestCounts(resetMax = false) {
  const out = { ..._ingestCount }
  if (resetMax === true) for (const k of Object.keys(_ingestCount)) if (k.startsWith('localMax:')) _ingestCount[k] = 0
  return out
}
try { if (typeof window !== 'undefined') window.__uctIngest = ingestCounts } catch { /* locked-down host */ }
/** Tests: whether a raw array has rows built and waiting. */
export function __preIngestedFor(raw) { return _preIngested.has(raw) }

// ── identity (S7) ────────────────────────────────────────────────────────────

// ⛔⛔ (2026-12-06, owner: NSAD daily blank while the server sent 600 bars) THE TICKER IS THE MIDDLE, READ FROM BOTH
// ENDS. The server's key is `<version>:<TICKER>:<tf>:<grid>` (`bar_contract.cache_key`), and a breadth or market-indicator
// id carries its own colon (`NASDAQ:NA`, `US:MCO`). Reading `parts[1]` / `parts[2]` turned `b1:NASDAQ:NA:D:plain` into
// ticker `NASDAQ`, tf `NA`, so every answer for a colon id was judged foreign and dropped. Version, tf and grid never
// hold a colon, so they are the first part and the last two; everything between is the ticker.
export function _cacheKeyParts(ck) {
  if (typeof ck !== 'string') return null
  const parts = ck.split(':')
  if (parts.length < 4) return null
  return { ticker: parts.slice(1, -2).join(':').toUpperCase(), tf: parts[parts.length - 2], grid: parts[parts.length - 1] }
}

/** True when `obj` (payload/frame) names a different series than `state.key`. */
function isForeign(state, obj) {
  const sym = obj?.sym ?? obj?.ticker ?? obj?.symbol
  if (sym != null && String(sym).toUpperCase() !== state.sym) return true
  if (obj?.tf != null && String(obj.tf).replace(/^60e$/, '60').toUpperCase() !== String(state.tf).toUpperCase()) return true
  const ck = _cacheKeyParts(obj?.cache_key ?? obj?.cacheKey)
  if (ck && (ck.ticker !== state.sym || ck.tf.toUpperCase() !== String(state.tf).toUpperCase())) return true
  return false
}

// ── snapshot finalize (identity-stable, frozen, status) ──────────────────────

const BASE_FIELDS = ['completeThrough', 'verifiedThrough', 'seriesRev', 'historyRev', 'historyEpoch', 'cacheKey', 'adjBasis', 'grid', 'restFrom', 'sealedSpans']
// ⛔ (2026-12-10) `deviceThrough`: a newer device copy of a QUIET name holds the same rows and says they are complete further
// on. Left out, that answer was "nothing changed", so persist put the old stamp back (_deviceHit) and the copy stayed
// 'stale' until the stock traded again: every press of it waited for the server with a fresh copy in the browser.
const META_FIELDS = ['deviceThrough', 'deviceFrom', 'deviceUntil', 'deviceRth', 'deviceDayOk', 'priceDispute', 'verifiedAt', 'refreshedAt', 'tailStatus', 'source', 'restSeen', 'needsFull', 'error', 'invalidatedFor', 'deltaFrom', 'gen', 'pendingHistoryRev', 'depthFloor', 'extGapFrom', 'localHoleFrom', 'liveGapFrom', 'lakeOnly', 'newestForming', 'awaitingClosed', 'stagedRise', 'serverFrom', 'absentProvisional', 'wholeFrom', 'fullFrom', 'keptFrom', 'seriesStart', 'extAnswered', 'extWhole', 'extCut']

function _sameFields(a, b) {
  if (!a || !b) return false
  const ka = Object.keys(a)
  if (ka.length !== Object.keys(b).length) return false
  return ka.every((k) => a[k] === b[k] || (Number.isNaN(a[k]) && Number.isNaN(b[k])))
}

/**
 * ⛔ (2026-12-10, the ticker sweep: RDACU and BTCK drew 2-3 days their stock did not trade) A DAY WITH NO TRADE IS NO
 * CANDLE, HERE AS ON THE SERVER. The server drops a daily bar of volume 0 whose four prices are equal from every answer,
 * except the NEWEST (api/services/bars_fillers.py: a session not traded yet is the chart's present). So each evening the
 * device's pack and the saved copy rightly end with one, and the next day it stayed behind, a flat candle for a day
 * that never traded. Once a later day is held (a row, or the forming bar) it goes. Read over the newest rows only: an
 * older one can only come from an answer, which the server has cleaned. ⛔ A series that shows no volume at all there (an
 * index, a breadth line) is never read for it. ⛔ UNKNOWN IS NOT ZERO (review of #4504): only a row a copy or an answer
 * STATES as volume 0 counts. A day ticks opened while the stream was down carries no volume and did trade (`vu`, which
 * the saved copy keeps as a null volume); a live feed's row (push, final, tick) is never one.
 */
const NO_TRADE_LOOK = 32
function dropNoTradeDays(bars, dev) {
  const lo = Math.max(0, bars.length - NO_TRADE_LOOK)
  const end = dev ? bars.length : bars.length - 1        // (exclusive: the newest bar stays)
  let traded = false, found = false
  for (let i = lo; i < bars.length; i++) {
    const b = bars[i]
    if (b.v > 0) traded = true
    else if (i < end && _noTradeDay(b)) found = true
  }
  return found && traded ? bars.filter((b, i) => i < lo || i >= end || !_noTradeDay(b)) : bars
}
const _noTradeDay = (b) => b.v === 0 && !b.vu && (b.src === 'rest' || b.src === 'local') && b.o === b.c && b.h === b.c && b.l === b.c

function finalize(prev, next, ctx) {
  const n = { ...prev, ...next }
  if (n.tf === 'D' && n.bars.length > 1 && (n.bars !== prev.bars || n.developing?.t !== prev.developing?.t)) n.bars = dropNoTradeDays(n.bars, n.developing)
  // the closed bucket the switch painted this copy without: settled once the copy holds it (a row at or after it, or a
  // developing bar of a later bucket)
  if (n.awaitingClosed != null) {
    const last = n.bars && n.bars.length ? n.bars[n.bars.length - 1].t : null
    if ((last != null && last >= n.awaitingClosed) || (n.developing && n.developing.t > n.awaitingClosed)) n.awaitingClosed = null
  }
  // (2026-12-06) THE PROVISIONAL NO-DATA STATE (applyAbsent) ENDS WITH THE FIRST THING THAT KNOWS BETTER, whatever route it
  // came by: rows or a developing bar (a server answer, a local copy, a push frame, a tick) take the claim's error and its
  // reason with them, and any server answer ends the claim (an empty one too: then the entry says what the server said).
  if (n.absentProvisional && (n.restSeen || n.bars.length || n.developing)) {
    n.absentProvisional = false
    if ((n.bars.length || n.developing) && n.error === 'no_data') n.error = null
    if (n.error !== 'no_data') n.noDataReason = null   // (a confirming no_data keeps the server's own reason: applyError)
  }
  if (n.keptFrom != null && !_holdsKept(n)) n.keptFrom = null   // (the last kept bar is replaced, or gone)
  if (n.priceDispute && n.restSeen) n.priceDispute = false        // (`_disputed`: the server has answered)
  let { bars } = n
  // Depth cap: trims the OLDEST rows on tail growth, but never below the depth the user
  // scrolled back to (`depthFloor`, raised by scroll-back) — deep history a scroll just
  // fetched is not thrown away again. Memory is bounded by the registry's bar budget.
  const cap = ctx?.depthCap
  if (finite(cap) && cap > 0) {
    const limit = Math.max(cap, n.depthFloor || 0)
    if (bars.length > limit) {
      bars = bars.slice(bars.length - limit)
      if (n.restFrom != null && bars.length && n.restFrom < bars[0].t) n.restFrom = bars[0].t
      if (n.serverFrom != null && bars.length && n.serverFrom < bars[0].t) n.serverFrom = bars[0].t
      n.bars = bars
    }
  }
  // Same rows (by identity) => same array: a no-op trim / merge never bumps baseRev.
  if (n.bars !== prev.bars && n.bars.length === prev.bars.length && n.bars.every((b, i) => b === prev.bars[i])) n.bars = prev.bars
  // ...and the same developing VALUES => the same developing object (S10: a re-applied answer
  // that rebuilds an identical bar is a no-op, never a devRev bump).
  if (n.developing !== prev.developing && _sameFields(n.developing, prev.developing)) n.developing = prev.developing
  const baseChanged = n.bars !== prev.bars || BASE_FIELDS.some((f) => n[f] !== prev[f])
  const devChanged = n.developing !== prev.developing
  if (baseChanged && n.bars !== prev.bars && !Object.isFrozen(n.bars)) Object.freeze(n.bars)
  if (n.bars !== prev.bars) markStoreBars(n.bars)   // (its rows are store rows: mergeRows / freezeBar)
  n.baseRev = prev.baseRev + (baseChanged ? 1 : 0)
  n.devRev = prev.devRev + (devChanged ? 1 : 0)
  n.depth = n.bars.length
  // Live gap: checked only when a LIVE action opens a new developing bucket (a server answer
  // passes `liveGapFrom` explicitly — null — and so clears it; see liveGapStart).
  if (!('liveGapFrom' in next) && devChanged && n.developing
      && n.developing.src !== DEV_SRC.SERVER && n.developing.src !== DEV_SRC.LOCAL
      && (!prev.developing || prev.developing.t !== n.developing.t) && n.bars.length) {
    const g = _gapsUnder(n, n.bars, n.developing.t)
    n.liveGapFrom ??= g.liveGapFrom
    n.extGapFrom ??= g.extGapFrom
  }
  n.deltaFrom = computeDeltaFrom(n)
  // ⛔ A LOCAL HOLE OLDER THAN THE DELTA START IS NEVER RE-READ by a since= delta (it asks only
  // from deltaFrom): the next request must be a FULL read — a status rule on what is held, not
  // a timer. Cleared by the full answer (applyRest), which re-proves the region it carries.
  if (finite(n.localHoleFrom) && finite(n.deltaFrom) && n.localHoleFrom < n.deltaFrom) n.needsFull = true
  const p = parseKey(n.key)
  n.status = deriveStatus(n, { ...ctx, session: p?.session === 'eth' ? 'eth' : (ctx?.session ?? 'rth') })
  if (!baseChanged && !devChanged && n.status === prev.status && META_FIELDS.every((f) => n[f] === prev[f])) {
    return prev
  }
  return Object.freeze(n)
}

// ── developing helpers ───────────────────────────────────────────────────────

/**
 * ⛔ (2026-12-30) IS AN ANSWER'S FORMING CANDLE `ans` BEHIND THE STREAM'S `live` OF THE SAME BUCKET? By `rev` alone it was not:
 * /api/bars builds it from the minutes that have CLOSED, so its close is up to a minute old, while its `rev` is when the row was
 * written, and a name nobody asked for lately is written at that very moment. So an answer landing behind the stream's first
 * frame took the current price back until the next trade (rig 52631971173, AVGO 60m: 397.80 over the live 397.3171 for 4.5 s;
 * 52598632953, META 5m and 60m, in session: 0.3 s), and a frame that had waited for the answer (liveFeed `_answerFirst`) was
 * refused as the older one. Both of:
 *   volume  it counts less: a candle's volume only grows as its trades are counted (`_wins` reads closed rows so)
 *   proof   `live` is of a moment at or after the one the answer is sure to hold (`through`, its verified_through, `_sureTo`): a stream
 *           that fell silent never holds the answers off. Its moment is when it was written (`rev`), or, for the first frame of a
 *           connection, which carries no rev (bar-contract.md section 5, the subscribe snapshot), its newest trade's
 * Intraday only (a day, week or month is folded here from minutes, on another count); without a proof `rev` decides, as before.
 */
function _answerBehind(state, ans, live, through) {
  return through != null && isIntradayTf(state.tf) && ans.v < live.v && Math.max(revOf(live.rev), revOf(live.tradeTs)) >= _sureTo(state, through) * 1000
}
/**
 * ⛔ (2027-01-01, `uct.dayLive`) AND A DAY, WEEK OR MONTH? An answer's running candle `ans` there is the vendor's own count of the period a few
 * seconds ago, the stream's `live` a base and the minutes since, written milliseconds ago: by `rev` every later answer was the older one,
 * and refused. The volume stayed as short as it was after the first answer for as long as the chart stood. (A daily chart opened a minute after
 * the open, worked out on the minutes of eight busy names, 2026-12-31: 9 to 20 % too low a quarter of an hour later, 4 to 9 % after an hour.)
 * Such an answer widens the range and brings the larger volume; the price, the rev and the word of the stream stand. The fold goes on from there
 * (liveFeed).
 */
function _olderDay(state, ans, live) {
  return isDateTf(state.tf) && live.src === DEV_SRC.PUSH && !live.ticked && !live.provisional && revOf(ans.rev) <= revOf(live.rev) && dayLiveOn()
}
/**
 * ⛔ (2027-01-02) AND THE RUNNING CANDLE OF AN INDEX WITH A LIVE PRICE (`live_as_of`: in its answers, and in a coin's)? No stream feeds it: the
 * server makes it anew for every answer, of that price and of Yahoo's candles as they come, up to a minute after they began (RUT and VIX a
 * quarter of an hour; api/services/index_live.py `fold`). Merged, the first live price stood as its open, and a wick the server had taken back
 * stood too, until the candle was over: an hour on 60m. So the newer answer's is taken as it is (what a trade painted on this page stays in it:
 * S4, applyRest). One without a live price (another server's, or the prices stopped) merges as before: it may be the older candle.
 */
function _madeAnew(state, p, ans, live) {
  return p.live_as_of != null && !pairCandidate(state.sym) && revOf(ans.rev) > revOf(live.rev)
}
/** The moment (unix s) an answer proven to `through` is sure to hold every trade of. A 1m row is its own proof. A longer timeframe's
 *  takes the newest minute written for the WHOLE MARKET (server bars_live_store.proven_through_s), and for 1-4 s after a minute's
 *  end that is a minute this name's own candle may still lack. */
const _sureTo = (state, through) => (state.tf === '1' ? through : through - 60)

/** Close the developing bar into `bars` when a later bucket proves it ended. */
function closeDeveloping(state, bars) {
  const d = state.developing
  if (!d) return { bars, developing: null }
  return { bars: _closedInto(state, bars, d), developing: null }
}

/** ⛔ (2026-12-26) A COIN'S CANDLE THAT CLOSED IS STILL ONLY WHAT THE LAST POLL SAW OF IT. Its answers carry no `series_rev`,
 *  so their rows have no rev, while their forming candle has one (the time of the answer): closed with it, the candle
 *  outranked every later answer's row, and the vendor's finished candle never landed until the page was loaded again. It
 *  closes with no rev, and never over the row the same answer brought for it (`bars` holds none older: S3).
 *  (2026-12-30) The same for every series answered without a `series_rev`: index names, breadth, indicators and seeds. */
function _closedInto(state, bars, d) {
  let row = devToRow(d)
  if (row.src === 'rest' && (pairCandidate(state.sym) || state.seriesRev == null)) {
    const k = _idx(bars, d.t)
    if (k < bars.length && bars[k].t === d.t && bars[k].src === 'rest') return bars
    row = freezeBar({ ...row, rev: null })
  }
  return mergeRows({ ...state, bars }, [row])
}

/** Keep `developing` strictly after the newest closed row (S3). */
function settleDeveloping(state, bars, dev) {
  const last = bars.length ? bars[bars.length - 1] : null
  if (dev && last && dev.t <= last.t) {
    return { bars: _closedInto(state, bars, dev), developing: null }
  }
  return { bars, developing: dev }
}

// ── price basis (P4) ─────────────────────────────────────────────────────────

/** Relative tolerance of the basis test: a row pair's four price ratios must agree to it
 *  (one uniform rescale), and |r - 1| must exceed it for a rescale to count. Wide enough for
 *  4-decimal rounding on a cheap name, far below any split / re-adjustment. */
// ⛔ (review of #3170) `adj_basis` is a SPLIT basis only: the server adjusts for splits, never for dividends, so two copies
// of one series differ by a split ratio (far above BASIS_EPS) or not at all. If dividend-adjusted series are ever
// introduced (re-adjustments of well under 1%), BASIS_EPS must tighten, or basis stamps become mandatory on every copy,
// FIRST: an unstamped copy's proof (`_basisProven`) and basisVerdict both read a 0.5% re-basing as the same basis.
export const BASIS_EPS = 0.005
/** Volume tolerance of a rescaled pair: server v / local v ≈ 1/r (a split moves volume) or
 *  ≈ 1 (a price-only re-adjustment). */
export const BASIS_VOL_TOL = 0.05
const BASIS_MAX_PAIRS = 64

// ⭐ PERF (smoothness trace 2026-11-26, 5m+60m board: ~3.3 ms a flip in `heldBasisProof`): the sortedness of one of the
// STORE'S OWN bars arrays (`finalize` marks each, `markStoreBars`: a frozen array of frozen store rows, so neither the order
// nor a row's `t` can change) is read once, not on every copy that lands. Any other array, frozen or not, is read every
// time (review of #2782: a frozen array of rows whose `t` could still change is never trusted). And a `t` outside the
// sorted array's first..last `t` is answered without a search (no row of it can hold that `t`): a lake copy whose rows are
// mostly OLDER than the held rows searched once per row for nothing. Same row for every `t`.
const _storeBars = new WeakSet()
/** Mark `bars` as one of the store's own bars arrays: frozen, and every row in it a frozen store row (`finalize` calls it
 *  for each entry's `bars`). Exported for its rail. */
export function markStoreBars(bars) {
  if (Array.isArray(bars) && Object.isFrozen(bars)) _storeBars.add(bars)
  return bars
}
/** Is `bars` one of the store's own bars arrays (`markStoreBars`)? */
export const isStoreBars = (bars) => _storeBars.has(bars)
const _sortedByRef = new WeakMap()
function _isSortedRows(rows) {
  // (and its first row frozen too: a store row always is, so an array marked by mistake is read every time, review of #2786)
  const frozen = _storeBars.has(rows) && (rows.length === 0 || Object.isFrozen(rows[0]))
  if (frozen) { const k = _sortedByRef.get(rows); if (k !== undefined) return k }
  let sorted = true
  for (let i = 0; i < rows.length; i++) {
    const t = rows[i]?.t
    if (typeof t !== 'number' || t !== t || (i > 0 && !(rows[i - 1].t < t))) { sorted = false; break }
  }
  if (frozen) _sortedByRef.set(rows, sorted)
  return sorted
}
/** `ref`'s row at time `t`, as a lookup. ⭐ (2026-11-20, switch profile) Every array the store holds is strictly
 *  ascending in a numeric `t` (its bars), and `basisVerdict` pairs at most 64 rows of it: so such an array is
 *  SEARCHED (binary search, nothing allocated) instead of copied whole into a Map of every row, which on a list
 *  flip was ~4 ms of a two-chart switch (`applyLocal` → `heldBasisProof`, thousands of held rows, a Map entry
 *  and an array per row for 64 lookups). Any other array (unsorted, a duplicate or a non-numeric `t`) keeps
 *  the Map, so the answer is the Map's in every case: the same row for every `t`. */
function _rowAtOf(ref) {
  if (ref instanceof Map) return (t) => ref.get(t)
  const rows = ref || []
  if (!_isSortedRows(rows)) {
    const byT = new Map(rows.map((r) => [r.t, r]))
    return (t) => byT.get(t)
  }
  if (!rows.length) return () => undefined
  const first = rows[0].t, last = rows[rows.length - 1].t
  return (t) => {
    if (!(t >= first && t <= last)) return undefined
    let lo = 0, hi = rows.length - 1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const x = rows[mid].t
      if (x === t) return rows[mid]
      if (x < t) lo = mid + 1
      else hi = mid - 1
    }
    return undefined
  }
}

/**
 * THE client basis test for rows WITHOUT a usable stamp (legacy copies). `local` = held
 * rows, `ref` = the server's rows (array or Map t → row). Pairs rows by `t`, oldest first
 * (at most 64):
 *   • 'changed' — at least TWO pairs whose o/h/l/c ALL share one ratio r (to BASIS_EPS) with
 *     |r − 1| > BASIS_EPS, the same r on both, and volume ≈ 1/r (or unchanged): the copy is on
 *     another price basis (a split / re-adjustment since it was written);
 *   • 'same'    — no such rescale and at least one pair whose four prices agree (r ≈ 1);
 *   • 'unknown' — no evidence either way (no overlap, or only rows that differ non-uniformly:
 *     a bucket the copy caught while forming, a corrected print).
 * Why not the old "oldest overlap close differs > 2%" rule: a closed row the copy caught
 * while it was still forming differs on its close alone (a volatile name easily > 2%) — a
 * false positive that threw away the whole cache; and a uniform rescale is the ONLY shape a
 * basis change has. Pure.
 */
export function basisVerdict(local, ref) {
  const rowAt = _rowAtOf(ref)
  let same = 0, n = 0
  const scaled = []
  for (const a of local || []) {
    const b = rowAt(a.t)
    if (!b) continue
    if (++n > BASIS_MAX_PAIRS) break
    const rs = [b.o / a.o, b.h / a.h, b.l / a.l, b.c / a.c]
    if (!rs.every((x) => finite(x) && x > 0)) continue
    const lo = Math.min(...rs), hi = Math.max(...rs)
    if (hi / lo - 1 > BASIS_EPS) continue                // not ONE rescale of the row
    const r = Math.sqrt(lo * hi)
    if (Math.abs(r - 1) <= BASIS_EPS) { same++; continue }
    const va = Number(a.v), vb = Number(b.v)
    if (va > 0 && vb > 0) {
      const q = vb / va
      if (!(Math.abs(q * r - 1) <= BASIS_VOL_TOL || Math.abs(q - 1) <= BASIS_VOL_TOL)) continue
    }
    scaled.push(r)
  }
  scaled.sort((x, y) => x - y)
  for (let i = 1; i < scaled.length; i++) if (scaled[i] / scaled[i - 1] - 1 <= BASIS_EPS) return 'changed'
  return same > 0 ? 'same' : 'unknown'
}

/**
 * (2026-12-30, `_disputes`) DO TWO COPIES OF ONE SERIES DISAGREE ON ITS PRICES? `raw`: the rows of the copy that lands, as it carries
 * them; `held`: the entry's closed rows. Asked of the oldest rows the two share AND of the newest (a series mended halfway is right
 * at one end alone): true when at either end they share two rows or more and `basisVerdict` does not call them the same (a rescale,
 * or not one row alike). A single shared row that differs is no evidence (the bucket a copy caught while it formed), nor are two
 * copies with no row in common. A live feed's row (push, final, tick) belongs to neither copy, and a row with a price of zero or
 * below compares with nothing. Pure, at most 2 x BASIS_MAX_PAIRS rows compared.
 */
export function copiesDisagree(raw, held, tf) {
  if (!Array.isArray(raw) || !raw.length || !held?.length) return false
  const rowAt = _rowAtOf(held)
  const tOf = (r) => (r && typeof r === 'object' ? normT(r.t ?? r.time, tf) : NaN)
  const from = (t) => {                                     // the first row of `raw` at or after `t`
    let lo = 0, hi = raw.length
    while (lo < hi) { const mid = (lo + hi) >> 1; if (tOf(raw[mid]) < t) lo = mid + 1; else hi = mid }
    return lo
  }
  const start = from(held[0].t), end = from(held[held.length - 1].t + 1)
  const shared = (step) => {
    const a = [], b = []
    for (let i = step > 0 ? start : end - 1; i >= start && i < end && a.length < BASIS_MAX_PAIRS; i += step) {
      const r = raw[i], h = rowAt(tOf(r))
      if (!h || h.src === 'push' || h.src === 'final' || h.src === 'tick') continue
      const m = { t: h.t, o: Number(r.o ?? r.open), h: Number(r.h ?? r.high), l: Number(r.l ?? r.low), c: Number(r.c ?? r.close), v: Number(r.v ?? r.volume) }
      if (!(Math.min(m.o, m.h, m.l, m.c, h.o, h.h, h.l, h.c) > 0)) continue
      a.push(m)
      b.push(h)
    }
    if (step < 0) { a.reverse(); b.reverse() }
    return { n: a.length, apart: a.length > 1 && basisVerdict(a, b) !== 'same' }
  }
  const old = shared(1)
  return old.apart || (old.n === BASIS_MAX_PAIRS && shared(-1).apart)
}

const _stampOf = (p) => {
  const ab = p?.adj_basis ?? p?.adjBasis
  return typeof ab === 'string' && ab ? ab : null
}

// ── one guard for every server-sourced action ────────────────────────────────

/**
 * Why a server payload must be refused whole, or null. ONE rule for rest-full, rest-delta,
 * rest-error, scroll-back and local copies:
 *   • `gen`: it was requested before the entry's last invalidate (P2b stamps every request);
 *   • `history_rev` older than what we hold (or are waiting for): a late answer from before a
 *     correction / delete — merging it would resurrect rows the newer history removed.
 */
function staleReason(state, p, action) {
  if (action.gen != null && action.gen !== state.gen) return 'gen'
  const h = numOrNull(p.history_rev ?? p.historyRev)
  // (_unprovenRevFell) a SERVER answer is refused only on a history this page's answers proved (`restSeen`) or is waiting
  // for (`pendingHistoryRev`); a saved copy's rev alone never refuses it. Local copies keep the whole rule.
  const proven = state.restSeen || LOCAL_COPY_ACTIONS.has(action.type)
  const held = Math.max(proven ? revOf(state.historyRev) : -Infinity, revOf(state.pendingHistoryRev))
  if (h != null && finite(held) && h < held) return 'history_rev'
  return null
}

/** (2026-12-08, diagnostics only) Why the reducer refuses server answer `p` dispatched as `action` on `state` whole:
 *  'foreign' (another symbol / timeframe), 'gen', 'history_rev', or null. The tests applyRest starts with. Pure. */
export function answerRefusal(state, p, action) {
  if (!state || !p) return null
  if (isForeign(state, p)) return 'foreign'
  return staleReason(state, p, action || {})
}

// ── REST answers ─────────────────────────────────────────────────────────────

const _hasContract = (p) => p && (p.contract != null || 'complete_through' in p || 'developing' in p)

/** ⭐⭐ (2026-11-18) THE ROUTE'S TRI-STATE FOR THE NEWEST BAR OF THIS ANSWER (`newest_bar_is_forming`, which
 *  `api/routers/bars.py` computes from the bar it describes, at request time), kept WITH that bar's time: the
 *  snapshot says it only about that bar (`adapter.js::newestBarIsFormingOf`). ⚰️ The store dropped it, so every
 *  chart on this source handed its runs "unknown" at every hour, and a strategy read its closed newest bar as
 *  forming. An answer that states none keeps the last one, which still names its own bar. Identity-stable. */
function _formingOf(p, state) {
  const f = p.newest_bar_is_forming
  const rows = Array.isArray(p.bars) ? p.bars : null
  const last = rows && rows.length ? rows[rows.length - 1] : null
  const t = last && typeof last === 'object' ? normT(last.t ?? last.time, state.tf) : NaN
  if (typeof f !== 'boolean' || !finite(t)) return state.newestForming ?? null
  // A closed D / W / M bar before its evening confirmation (`newest_bar_unconfirmed`): kept with the same bar, and only
  // where the answer says so, so every other record keeps its shape.
  const u = f === false && p.newest_bar_unconfirmed === true
  const held = state.newestForming
  return held && held.t === t && held.forming === f && (held.unconfirmed === true) === u ? held
    : Object.freeze(u ? { t, forming: f, unconfirmed: true } : { t, forming: f })
}

/** (extBand.js) `rows` (a regular-hours device copy's, marked `dv`) with the mark taken off every row whose bucket `held`
 *  already holds from another source (a row not marked): the bucket is then not the device's alone. The same array when none. */
function _notDeviceAlone(held, rows) {
  let out = null
  for (let i = 0; i < rows.length; i++) {
    const k = _idx(held, rows[i].t)
    if (k < held.length && held[k].t === rows[i].t && held[k].dv !== true) {
      if (!out) out = rows.slice()
      const r = { ...rows[i] }
      delete r.dv
      out[i] = r
    }
  }
  return out ?? rows
}
/** (extBand.js) `held` with the device mark taken off every row whose bucket an UNMARKED row of `rows` (sorted) also
 *  holds; the SAME array when none is. ⚡ (review R3) The walk is over the HELD rows, a flag read each; only a marked row is
 *  looked up (`_idx`): a 384k-row 1m lake join onto an entry with no device row does no lookup at all (it was one per
 *  incoming row, +20-40 ms). Not gated on `deviceRows`: rows restored from IndexedDB with `d: 1` carry the mark without it. */
function _heldNotDeviceAlone(held, rows) {
  let out = null
  for (let k = 0; k < held.length; k++) {
    const b = held[k]
    if (b.dv !== true) continue
    _ingestCount.dvLookups = (_ingestCount.dvLookups || 0) + 1
    const i = _idx(rows, b.t)
    if (i < rows.length && rows[i].t === b.t && rows[i].dv !== true) {
      if (!out) out = held.slice()
      const r = { ...b }
      delete r.dv
      out[k] = Object.freeze(r)
    }
  }
  return out ?? held
}
/** (extBand.js) The `extWhole` change local copy `p` from `source` makes, before any answer: none, false, or true. */
function _extWholeOf(state, p, source) {
  if (_regularCopy(state, p, source)) return { extWhole: false }
  if ((source === 'idb' || source === 'mem') && p.ext_whole === true && sharedSessionKey(state.key)) return { extWhole: state.extWhole !== false }
  return {}
}
/** (extBand.js) May local copy `p` from `source` put REGULAR-HOURS rows alone on `state`'s key both sessions share: a device
 *  copy of the main pack (no `eth`), or a saved copy not restored whole (persist decodeEntry `ext_whole`)? */
function _regularCopy(state, p, source) {
  if (!sharedSessionKey(state.key)) return false
  if (source === 'device') return p.eth !== true
  return (source === 'idb' || source === 'mem') && p.ext_whole !== true
}
/** ⛔ For one evening (2026-12-31) the weeks of these six indexes were dated on Sundays; the right ones have a key of their own (bar_contract `_SERIES_VERSION`).
 *  A copy saved without any key (utils/prefetchBars, before a page's first chart has loaded) may hold those Sundays: merged, every week stood twice. */
const REKEYED_WEEKS = /^b2:(SPX|NDX|RUT|DJX|XSP|XND):W:/
/** Does answer `p` name ANOTHER row series than `state` holds: another cache_key or adj_basis (`ckChanged`, `ckWhy`),
 *  or a risen history_rev (`histRose`)? The ONE test applyRest resets on and `answerReplacesHistory` reads. */
function _identityChange(state, p) {
  const inCk = p.cache_key ?? null
  const inHist = numOrNull(p.history_rev)
  const inAdj = _stampOf(p)
  // ⛔ (2026-12-31) ...AND HELD ROWS THAT NAME NO SERIES, UNDER THE SIX WEEKLY INDEX SERIES MADE ANEW (`REKEYED_WEEKS`) ONLY
  const ckDiff = inCk != null && (state.cacheKey != null ? inCk !== state.cacheKey : REKEYED_WEEKS.test(inCk) && state.bars.length > 0)
  const ckChanged = ckDiff || (inAdj != null && state.adjBasis != null && inAdj !== state.adjBasis)
  return { ckChanged, ckWhy: ckDiff ? 'cache_key' : 'adj_basis', histRose: inHist != null && state.historyRev != null && inHist > state.historyRev,
    histFell: _unprovenRevFell(state, inHist) }
}

/** ⛔⛔ (2026-12-03, the owner's daily chart on production BLANK after the close: ETSY / PCOR / TGTX / W) A HISTORY_REV ONLY A
 *  RESTORED COPY CARRIES PROVES NOTHING AGAINST THE SERVER. The browser's saved copy of ETSY D carried history_rev
 *  1796322044598 (an answer at 18:09Z); the server's stored history_rev had since gone BACK (1795235800000). Every answer
 *  of this page was then refused 'history_rev' (staleReason: "a late answer from before a correction"), the entry stayed
 *  the local copy (`restSeen` false), and after the bell the chart refuses a local daily copy saved mid-session
 *  (useBarSnapshotBars `_dailyLocalRefused`): a blank chart, for good. A late answer is a question about THIS page's
 *  answers; a rev the entry holds only from a saved copy (no server answer this life, `restSeen` false) is not one of
 *  them, so an answer naming an OLDER history replaces that copy as a new identity would (true here: the server's
 *  answer is the authority). An entry that has seen an answer this life keeps the refusal. Pure. */
function _unprovenRevFell(state, inHist) {
  return inHist != null && !state.restSeen && state.historyRev != null && inHist < state.historyRev
}
/** The action types that are LOCAL copies (they keep staleReason's refusal of an older history whatever the entry holds). */
const LOCAL_COPY_ACTIONS = new Set([ACTION.SEED_FROM_PACK, ACTION.IDB_HIT, ACTION.LAKE_HIT, ACTION.DEVICE_HIT, ACTION.MEM_HIT])

/**
 * ⭐ (2026-11-29, the history-replace rule) WOULD A FULL ANSWER REPLACE THIS ENTRY'S HISTORY WITH A SHALLOWER ONE? The
 * answer's reason ('cache_key' | 'adj_basis' | 'history_rev') when it names another row series (applyRest then resets the
 * entry: rows held under the old identity may be wrong under the new one) AND the entry holds rows older than the answer's
 * oldest bar (the reset would make them vanish), else null. network.js holds such an answer while it fetches the new
 * identity's deeper rows (bounded) and lands both in one task: the chart keeps its frame, then swaps to the whole depth.
 * 'basis' too: the same identity, but the held local rows older than the answer cannot be proven on its price basis
 * (applyRest would drop them): the answer's OWN deeper rows are fetched to take their place, never a glue.
 * A refused answer (another series, a stale gen / history_rev) is null: it lands nowhere. Pure, O(log rows).
 */
export function answerReplacesHistory(state, p, action = null) {
  if (!state || !p || !Array.isArray(p.bars) || !p.bars.length || !state.bars.length) return null
  if (isForeign(state, p) || staleReason(state, p, action || {})) return null
  const oldest = answerOldestT(state, p)
  if (!finite(oldest) || !(state.bars[0].t < oldest)) return null
  const { ckChanged, ckWhy, histRose, histFell } = _identityChange(state, p)
  // (_unprovenRevFell) an older history than a saved copy's unproven rev replaces it: its deeper rows are fetched first
  if (!ckChanged && histFell) return 'history_rev'
  // a risen history_rev that left the held rows alone (keepsHeldBelow): applyRest keeps them, so the rise itself makes
  // nothing vanish. ⛔ It still FALLS THROUGH to the basis check below (review of #3272, R1): unproven unstamped local
  // rows below the answer are dropped by applyRest's basis judgement on a kept entry too, and must get the same hold.
  // ⭐ (bar contract `history_change_kind`, #3435) an ADDITIVE rise this copy may merge (riseClaim: it missed no earlier
  // step) keeps every held row too: applyRest merges it like an answer of the same history, so it is never staged
  const kept = !ckChanged && histRose && (finite(keepsHeldBelow(state, p)) || additiveRise(state, p))
  if (!kept && (ckChanged || histRose)) return ckChanged ? ckWhy : 'history_rev'
  // the same identity (or a kept rise), but applyRest's basis judgement (_judgeLocal) would drop the local rows older than the answer:
  // 'changed' (a rescale), or 'unknown' without proof
  if (!state.bars.some((b) => b.src === 'local' && b.t < oldest)) return null
  const inAdj = _stampOf(p)
  const rows = ingestRows(p.bars, answerFrame(state, p), { rev: numOrNull(p.series_rev), fin: false, src: 'rest' })
  if (!rows.length) return null
  const { verdict, proven, unproven } = _judgeLocal(state.bars.filter((b) => b.src === 'local'), rows, inAdj)
  if (verdict === 'changed') return 'basis'
  return inAdj != null && verdict === 'unknown' && !proven && unproven.some((b) => b.t < oldest) ? 'basis' : null
}

/**
 * ⛔ (2026-12-14) MAY A `since=` DELTA ASKED BESIDE A FULL READ BE APPLIED WITHOUT VOIDING THAT READ (network `_besideDelta`)?
 * A delta this entry refuses (restored seals it cannot prove, another cache_key / basis / history_rev, rows rescaled under
 * the held local ones) bumps the entry's generation, and the full read already in flight, asked under the old one, is then
 * dropped as late: the new history would cost a SECOND full read. So a beside delta lands only when it names the held
 * identity exactly (a contract answer, the same cache_key and history_rev, no other basis, no newer history pending) and
 * rescales no held local row; otherwise it is not applied, and the full read in flight brings the new history as before.
 * Pure.
 */
export function besideDeltaFits(state, p) {
  if (!state || !p || !Array.isArray(p.bars) || !_hasContract(p)) return false
  const inCk = p.cache_key ?? null
  const inHist = numOrNull(p.history_rev)
  if (inCk == null || inHist == null || inCk !== state.cacheKey || inHist !== state.historyRev) return false
  if (state.pendingHistoryRev != null || state.needsFull) return false
  const inAdj = _stampOf(p)
  if (inAdj != null && state.adjBasis != null && inAdj !== state.adjBasis) return false
  const local = state.bars.filter((b) => b.src === 'local')
  if (!local.length || !p.bars.length) return true
  const rows = ingestRows(p.bars, answerFrame(state, p), { rev: numOrNull(p.series_rev), fin: false, src: 'rest' })
  return !rows.length || _judgeLocal(local, rows, inAdj).verdict !== 'changed'
}

/** The server's MUTABLE window (api/services/bars_fetch.py `_DELTA_HEAL_WINDOW_SECONDS`, 8 h; network.js
 *  `MUTABLE_WINDOW_S`, equal by a rail): rows a copy holds inside it are never trusted, its `since` poll re-reads them. */
export const KEEP_WINDOW_S = 8 * 3600

/**
 * ⭐ (2026-11-29, bar contract `history_changed_from`, #3232) A RISEN history_rev that left the held rows alone. The time
 * below which a FULL answer `p` with a risen history_rev leaves this entry's held rows as they are, or NaN (replace the
 * entry, as before). THE RULE (docs/architecture/bar-contract.md, "history_changed_from"): the copy, held at history_rev
 * H with epoch E, keeps its rows keyed strictly before min(history_changed_from, its delta boundary = its newest row -
 * KEEP_WINDOW_S) iff E === history_epoch and history_changed_since <= H < history_rev. Here that means: the rows older
 * than the answer's oldest bar are kept, and only when that whole kept span lies below the bound (else a hole would open
 * between the kept rows and the answer: replace). D/W/M never (their pair is always null). Any of the fields missing or
 * null, a held epoch unknown: NaN. Pure.
 */
export function keepsHeldBelow(state, p) {
  if (!state || !p || !Array.isArray(state.bars) || !state.bars.length) return NaN
  const claim = riseClaim(state, p)
  if (!claim) return NaN
  const oldest = answerOldestT(state, p)
  if (!finite(oldest)) return NaN
  const edge = state.bars[state.bars.length - 1].t - KEEP_WINDOW_S
  if (!(Math.min(claim.from, edge) >= oldest)) return NaN
  return oldest
}

/**
 * ⭐ (bar contract, history_changed_from + `history_change_kind`, #3435) WHAT A RISEN history_rev CLAIMS ABOUT THIS COPY, or
 * null. The server's (history_changed_from, history_changed_since, history_change_kind) describe ONLY ITS NEWEST history
 * step, so they speak for a copy held at history_rev H with epoch E only when E === history_epoch and
 * history_changed_since <= H < history_rev (the copy missed no earlier step). Then `{ from, additive }`: rows keyed
 * strictly before `from` are unchanged, and `additive` (kind "additive") says EVERY held row is still valid (only new
 * keys were filled into holes from `from` on). Any field missing or null (an older server), another epoch, a copy two
 * steps behind (it may have missed a rewrite), D/W/M (their pair is never served): null. Pure.
 */
export function riseClaim(state, p) {
  if (!state || !p || /^[DWM]$/i.test(String(state.tf))) return null
  const hcf = numOrNull(p.history_changed_from)
  const since = numOrNull(p.history_changed_since)
  const ep = numOrNull(p.history_epoch)
  const inHist = numOrNull(p.history_rev)
  const H = numOrNull(state.historyRev)
  const E = numOrNull(state.historyEpoch)
  if (hcf == null || since == null || ep == null || inHist == null || H == null || E == null) return null
  if (ep !== E || !(since <= H && H < inHist)) return null
  return Object.freeze({ from: hcf, additive: p.history_change_kind === 'additive' })
}

/** Is answer `p`'s risen history_rev an ADDITIVE step this copy may merge (riseClaim)? The field absent: false. */
export function additiveRise(state, p) {
  const c = riseClaim(state, p)
  return !!c && c.additive
}

/**
 * The time below which a REWRITE rise (a risen history_rev, not additive) left this copy's held rows unchanged, or
 * -Infinity (nothing is provably unchanged: an older server, a null pair, a copy two steps behind). From riseClaim:
 * min(history_changed_from, the copy's delta boundary = its newest row - KEEP_WINDOW_S). network._stageDeep re-reads
 * from it onward; the reducer keeps the rows below it (`_riseNeverShrinks`). Pure.
 */
export function riseKeepFloor(state, p) {
  const c = riseClaim(state, p)
  if (!c || !state?.bars?.length) return -Infinity
  return Math.min(c.from, state.bars[state.bars.length - 1].t - KEEP_WINDOW_S)
}

/** The oldest bar time of answer `p` on `state`'s timeframe (NaN when it carries none). */
export function answerOldestT(state, p) {
  let m = Infinity
  for (const r of p?.bars || []) { const t = normT(r?.t ?? r?.time, state.tf); if (finite(t) && t < m) m = t }
  return finite(m) ? m : NaN
}

function applyRest(state, action, ctx, kind) {
  const p = action.payload || {}
  if (isForeign(state, p) || staleReason(state, p, action)) return state
  const contract = _hasContract(p)
  const inCk = p.cache_key ?? null
  const inHist = numOrNull(p.history_rev)
  const inSeries = numOrNull(p.series_rev)
  const inAdj = _stampOf(p)

  // S8: seals RESTORED from a persisted copy (spans held before any server answer) are only
  // as good as the identity they were proven under. An answer that cannot confirm it — legacy
  // (no contract), a null history_rev / cache_key, or a different one — voids them: the rows
  // drop to local, a delta (asked on the strength of those seals) is refused and a full read
  // is required.
  // (`_disputed`) ...and a delta asked on those of a saved copy that went in a dispute over the prices: its few rows are no chart
  if (kind === 'delta' && state.priceDispute && !state.restSeen) {
    return finalize(state, { needsFull: true, invalidatedFor: 'restored_seal', gen: state.gen + 1 }, ctx)
  }
  if (!state.restSeen && state.sealedSpans.length) {
    const proven = contract && inHist != null && inCk != null && inHist === state.historyRev && inCk === state.cacheKey
    if (!proven) {
      const demoted = _unseal(state)
      if (kind === 'delta') {
        return finalize(state, { ...demoted, needsFull: true, invalidatedFor: 'restored_seal', gen: state.gen + 1 }, ctx)
      }
      state = Object.freeze({ ...state, ...demoted, baseRev: state.baseRev + 1, invalidatedFor: 'restored_seal' })
    }
  }

  // Identity / history change. A different price basis (P4 adj_basis) is a different row
  // series exactly like a different cache_key: nothing held on the old one is kept.
  const { ckChanged, ckWhy, histRose: rose, histFell } = _identityChange(state, p)
  // ⭐ (#3435) an ADDITIVE rise this copy may merge (riseClaim): every held row is still valid, so the answer merges like
  // one of the same history and its history_rev is adopted (below). Never a reset, never a forced full re-read.
  // ⛔ (review of #3438, B1) A STAGED RISE BACKS OFF. While the entry waits out its backoff (`stagedRise.skip` polls) a
  // delta naming that same staged rev merges its rows on top (the tail stays live) under the OLD history_rev, and asks no
  // full read; the poll after the backoff asks it (needsFull below), and the reducer counts the try (_riseNeverShrinks).
  const sr = state.stagedRise
  const backoff = kind === 'delta' && rose && !ckChanged && sr != null && inHist === sr.rev && sr.skip > 0
  // (_unprovenRevFell) an older history than a saved copy's unproven rev: that copy is replaced, as by a new identity
  const histRose = (rose && !ckChanged && !additiveRise(state, p) && !backoff) || (histFell && !ckChanged)
  if ((ckChanged || histRose) && kind === 'delta') {
    // The held window is no longer the server's history. Keep showing it (no blank chart)
    // while a FULL read is fetched; refuse further deltas until it lands, and bump the
    // generation so requests issued against the old history are dropped.
    if (state.pendingHistoryRev != null && !ckChanged && inHist <= state.pendingHistoryRev) return state
    return finalize(state, {
      needsFull: true, invalidatedFor: ckChanged ? ckWhy : 'history_rev',
      pendingHistoryRev: inHist ?? state.pendingHistoryRev, gen: state.gen + 1,
    }, ctx)
  }
  if (kind === 'delta' && state.pendingHistoryRev != null) return state   // only a full read now
  if (ckChanged || histRose) {
    // The full answer of the new history replaces the entry ATOMICALLY (one snapshot)...
    const keepBelow = !ckChanged && kind === 'full' ? keepsHeldBelow(state, p) : NaN
    // ⛔ (2026-12-10, review of #4616) ...BUT THE CANDLE STILL FORMING IS NOT TAKEN BACK. An answer read a few seconds behind the
    // stream carries the same forming bar with a lower high and less volume; taken as it is, the candle shrank mid-bucket.
    // Where a shared bar closes the same, the one held goes on and the two merge by the ordinary rule below, as under an
    // answer of the same history. Another basis, an older history, or no shared close: the answer's, as before.
    const forming = rose && !ckChanged && contract && state.developing && p.developing
      && normT(p.developing.t, state.tf) === state.developing.t && _sharesAClose(state.bars, p, state.tf) ? state.developing : null
    const fresh = { ...initialState(state.key, ctx), developing: forming, baseRev: state.baseRev + 1, devRev: state.devRev + 1,
      gen: state.gen, depthFloor: state.depthFloor, invalidatedFor: ckChanged ? ckWhy : 'history_rev' }
    if (finite(keepBelow)) {
      // ...unless the server states the held rows below the answer did not change (keepsHeldBelow, #3232): they are
      // kept with their seals (clipped below the answer); the answer lands on top as on any full read
      const bars = Object.freeze(state.bars.filter((b) => b.t < keepBelow))
      const sealedSpans = Object.freeze((state.sealedSpans || []).filter((sp) => sp[0] < keepBelow)
        .map((sp) => [sp[0], Math.min(sp[1], keepBelow)]))
      state = Object.freeze({ ...fresh, bars, sealedSpans, restFrom: bars.length ? state.restFrom : null,
        serverFrom: bars.length ? state.serverFrom : null, extWhole: bars.length ? state.extWhole : null,
        cacheKey: state.cacheKey, adjBasis: state.adjBasis, grid: state.grid, invalidatedFor: null })
    } else {
      state = Object.freeze(fresh)
    }
  }
  // A grid the rows were not built on cannot merge (the server owns row identity).
  const working = answerFrame(state, p)
  if (isIntradayTf(state.tf)) working.answerThrough = numOrNull(p.verified_through)   // (`_wins`; this merge only, never kept)
  const stGrid = working.grid

  const nowSec = Math.floor((ctx.nowMs ?? Date.now()) / 1000)
  const rev = inSeries
  let rows = ingestRows(p.bars, working, { rev, fin: false, src: 'rest' })

  // ⛔ SPLIT SAFETY (P4). LOCAL rows are a cache copy on the price basis of when it was written;
  // the server's answer is on today's. A local row stays only when its basis is PROVEN:
  //   • stamped (`ab`, the copy's adj_basis) — equal to the answer's adj_basis: kept, no test;
  //     another stamp: every local row is on an old basis;
  //   • unstamped (a legacy copy) or an answer without adj_basis — `basisVerdict` over the rows
  //     the answer also carries: 'changed' (≥ 2 rows uniformly rescaled) ⇒ every local row is on
  //     the old basis; 'same' ⇒ the copy is proven (re-stamped with the answer's basis);
  //     'unknown' (no overlap evidence) ⇒ a FULL answer that names its basis discards the
  //     unproven rows once (a delta keeps them for the next full read to judge).
  // Rows on an old basis LEFT of the answer would draw a cliff that never traded: all local rows
  // go (a full answer resets the entry, then applies; a delta asks for that full read).
  const localRows = rows.length ? state.bars.filter((b) => b.src === 'local') : EMPTY_BARS
  if (localRows.length) {
    const trusted = (b) => inAdj != null && b.ab === inAdj
    const { unproven, verdict, proven } = _judgeLocal(localRows, rows, inAdj)
    if (verdict === 'changed') {
      if (kind === 'delta') return finalize(state, { needsFull: true, invalidatedFor: 'basis', gen: state.gen + 1 }, ctx)
      const reset = Object.freeze({ ...initialState(state.key, ctx), baseRev: state.baseRev + 1, devRev: state.devRev + 1,
        gen: state.gen, invalidatedFor: 'basis' })
      return applyRest(reset, action, ctx, kind)
    }
    if (inAdj != null && unproven.length && (verdict === 'same' || kind === 'full')) {
      // ⛔ (2026-11-29, sweep 46211526393, EVGN D -> 1m: 14,743 rows -> 267 -> back) 'unknown' IS NOT 'changed'. A lake
      // copy whose shared minutes differ non-uniformly from the answer (an illiquid name: live-aggregated vs the lake's
      // h/l/v) was discarded whole, the chart shrinking to the answer's window, and the very same rows came back through
      // two scroll-back windows a few frames later. It is MERGED (the answer owns every bucket it carries) and stamped
      // only on PROOF of the same basis (`_basisProven`: closes agree to BASIS_EPS at the seam and on >= BASIS_PROOF_PAIRS
      // shared rows, no shared row a uniform rescale). Unproven rows still go here; the network holds such an answer
      // while it fetches the answer's own deeper rows (answerReplacesHistory 'basis'), so nothing visibly vanishes.
      const keep = verdict === 'same' || (kind === 'full' && verdict === 'unknown' && proven)
      const bars = Object.freeze(state.bars.flatMap((b) => {
        if (b.src !== 'local' || trusted(b)) return [b]
        return keep ? [freezeBar({ ...b, ab: inAdj })] : []
      }))
      state = Object.freeze({ ...state, bars, baseRev: state.baseRev + 1, ...(keep ? {} : { invalidatedFor: 'basis' }) })
      working.bars = bars
    }
  }

  // The forming bar of this answer.
  let devIn = null
  if (contract) {
    if (p.developing) {
      const d = toBar(p.developing, state.tf, {})
      // (2026-12-10) the answer's forming bar obeys the session rule like every other live door (`_offSession`):
      // a server that still sends an overnight one (its store holds overnight minutes) opens nothing here.
      if (d && !_offSession(state, d.t)) devIn = { ...d, rev: numOrNull(p.developing.rev) ?? rev }
    }
  } else if (rows.length) {
    const last = rows[rows.length - 1]
    if (bucketEnd(last.t, working) > nowSec) devIn = { ...last, rev, legacy: true }
  }
  if (devIn) rows = rows.filter((r) => r.t !== devIn.t)
  if (devIn && rows.length && devIn.t < rows[rows.length - 1].t) {
    // The answer's "developing" is older than its own closed rows — treat it as a row.
    rows = ingestRows([...rows, devIn], working, { rev, fin: false, src: 'rest' })
    devIn = null
  }
  // ⛔ DEVICE ROWS NEVER OUTLIVE THE FIRST ANSWER AS ANSWERED ROWS (review of #2554, P3-L1). An answer whose tail LAGS the
  // device (an unverified or stale-while-revalidate serve) left the device's newer closed rows and its newer forming bar
  // in place, under `restSeen`: painted with every device rule off, and written by persist as a server-backed copy that
  // a later page reads back unmarked. What the device does not VOUCH for goes: a LOCAL row newer than this answer whose
  // bucket ends after the copy's stamp (`deviceThrough`: a bucket the device had not completed, closed by the clock or a
  // push), and a LOCAL forming bar no tick touched. A live bar is kept.
  // ⭐ ...AND WHAT IT VOUCHES FOR STAYS (review of #2558, P4-L3). A bucket that ends at or before the stamp is a complete
  // rollup of the server's own minutes, and the member was already looking at it: dropped, the newest candles vanished
  // until the stream or the next poll sent them again (a hole of seconds). Kept, it is still a LOCAL row, so the server's
  // own row for that bucket replaces it the moment one arrives (mergeRows `_wins`: a server row always replaces a local
  // one). A copy with no stamp vouches for nothing. Only on the first answer to an entry holding device rows: never with
  // the store off.
  const newestIn = state.deviceRows && !state.restSeen
    ? Math.max(rows.length ? rows[rows.length - 1].t : -Infinity, devIn ? devIn.t : -Infinity) : null
  if (finite(newestIn)) {
    const vouched = finite(state.deviceThrough) ? state.deviceThrough : -Infinity
    const kept = working.bars.filter((b) => !(b.src === 'local' && b.t > newestIn && bucketEnd(b.t, working) > vouched))
    const d = state.developing
    // ⭐ (2026-12-10) ...NOT the forming bar the stamp holds a whole minute of: those minutes are the server's own, and the
    // candle the member is looking at would vanish (SXC 60m, EGBN, AAUC: 0.2 - 2 s). It stays LOCAL, under `keptFrom`.
    const dropDev = !!d && d.src === DEV_SRC.LOCAL && !d.ticked && d.t > newestIn && !(vouched >= d.t + 60)
    if (kept.length !== working.bars.length || dropDev) {
      state = Object.freeze({ ...state, bars: Object.freeze(kept), developing: dropDev ? null : d,
        baseRev: state.baseRev + 1, devRev: state.devRev + (dropDev ? 1 : 0) })
      working.bars = state.bars
      working.developing = state.developing
    }
  }
  // ⛔⛔ RULE 1 (2026-12-26, extBand.js) THE FIRST EXTENDED ANSWER CUTS THE REGULAR-HOURS BAND BELOW IT. On a key both sessions
  // share, a regular-hours copy's rows older than this answer (the device's main pack, a saved copy that carried them) were
  // the only rows of their days, and the lake joins only rows older than the oldest held: kept, those days were drawn
  // without their pre- and post-market bars for good. The newest band day and everything older go, so the lake and the
  // server's extended windows seam at this answer's oldest row and bring that depth in both sessions. The session is the
  // ANSWER'S (`session`: bar_contract, the session it was read in), never the key's (it has none). Only before any answer:
  // an extended view never paints a regular-hours device copy (prefetch deviceRefusalOf 'ext-hours'), so nothing shown
  // shrinks. An entry known whole (an x-slot copy alone, a copy restored whole) is not looked at; a lake that joined before
  // the answer makes its days whole (extBand: a day the lake holds is no band day). The device's whole-series mark goes
  // with its rows (it named a series those rows reached).
  const extIn = rows.length > 0 && p.session === 'eth' && sharedSessionKey(state.key)
  // ⛔ (review of #6538, F3) ...NOT WHILE A REGULAR-HOURS CHART SHOWS THE KEY (`rthShown`: the network's record has a
  // subscriber in that session): that chart painted the device's rows, and the cut would take them back. The entry stays
  // not whole (`extWhole` false): the next load's decode heals it, before any extended paint.
  if (extIn && kind === 'full' && !state.restSeen && state.extWhole === false && working.bars.length && action.rthShown !== true) {
    const end = extBandEnd(working.bars, rows[0].t, state.tf)
    if (end != null) {
      // (the oldest-row marks of a restored copy move up with its rows, as under the depth cap: `finalize`; its seals there
      // go with them; a hole mark needs nothing here: this full answer clears it below, `localHoleFrom`)
      const kept = working.bars.filter((b) => b.t > end)
      const lift = (x) => (finite(x) && x <= end ? (kept.length ? kept[0].t : null) : x)
      const sealedSpans = Object.freeze((state.sealedSpans || []).filter((sp) => sp[1] > end).map((sp) => [Math.max(sp[0], kept.length ? kept[0].t : sp[0]), sp[1]]))
      // (`extCut`: how many rows this cut took, for the switch record's hold reason: useSymbolHandoff holdReason)
      state = Object.freeze({ ...state, bars: kept.length ? Object.freeze(kept) : EMPTY_BARS, wholeFrom: null, baseRev: state.baseRev + 1,
        extCut: working.bars.length - kept.length,
        restFrom: lift(state.restFrom), serverFrom: lift(state.serverFrom), sealedSpans })
      Object.assign(working, { bars: state.bars, sealedSpans: state.sealedSpans, restFrom: state.restFrom, serverFrom: state.serverFrom,
        wholeFrom: null })
    }
  }

  // What this answer seals.
  // A contract answer seals exactly its `complete_through`; NULL means nothing is
  // guaranteed (bar-contract.md §2/§9: before a series' first tail repair; D/W/M, §8) — its
  // rows stay unsealed and ordered by rev, so a later correction (series_rev up, same
  // history_rev) still lands. Only a LEGACY answer (no contract fields) uses liveBarMerge
  // I8: a row is complete when the answer holds a LATER bucket.
  let sealedIn
  if (contract) sealedIn = numOrNull(p.complete_through)
  else {
    const all = devIn ? [...rows, devIn] : rows
    sealedIn = all.length >= 2 ? bucketEnd(all[all.length - 2].t, working) : null
  }
  const spanFrom = kind === 'delta' && finite(numOrNull(p.since)) ? normT(p.since, state.tf)
    : (rows.length ? rows[0].t : null)
  if (spanFrom == null) sealedIn = null   // an answer seals only what it carries
  if (finite(sealedIn)) { const room = _bucketRoom(working.tf); for (const r of rows) if (_endsBy(r.t, sealedIn, working, room)) r._sealed = true }

  const C = finite(sealedIn) && (!finite(state.completeThrough) || sealedIn > state.completeThrough)
    ? sealedIn : state.completeThrough
  const restFrom = rows.length
    ? (state.restFrom == null ? rows[0].t : Math.min(state.restFrom, rows[0].t)) : state.restFrom
  // Merge against the HELD seals (a held sealed row is immutable; an incoming sealed row
  // replaces any unsealed one), then extend the seal and apply this answer's absences.
  let bars = mergeRows(working, rows, null)
  const sealedSpans = finite(sealedIn) ? addSpan(state.sealedSpans, spanFrom, sealedIn) : state.sealedSpans
  // (`seriesRev`: this answer's own counts from here on, so a stock's first answer is not taken for one without: `_closedInto`)
  const after = { ...working, bars, completeThrough: C, restFrom, sealedSpans, seriesRev: inSeries ?? state.seriesRev }
  if (finite(sealedIn)) bars = mergeRows(after, [], [spanFrom, sealedIn])

  // Developing.
  let dev = state.developing
  let st = { ...after, bars }
  if (dev && bars.length && dev.t <= bars[bars.length - 1].t) {
    ({ bars, developing: dev } = closeDeveloping(st, bars)); st = { ...st, bars }
  }
  if (devIn) {
    if (!dev || devIn.t > dev.t) {
      if (dev) { ({ bars } = closeDeveloping(st, bars)); st = { ...st, bars } }
      const nb = mergePushBar(null, toChartBar(devIn, state.sym), { sym: state.sym, signed: seriesIsSigned(state.sym) })
      dev = nb.kind === 'drop' ? null : fromChartDev(nb.bar, devIn.rev, DEV_SRC.SERVER)
    } else if (devIn.t === dev.t) {
      const shown = dev   // the forming bar as painted before this answer
      if (dev.src === DEV_SRC.LOCAL && !dev.ticked) {
        // A forming bar RESTORED from the caches is a copy taken while the bucket was forming
        // (its close is as old as the copy), not a live observation. The server's answer takes
        // its open and close. Its EXTREMES replace the copy's only when the answer is
        // AUTHORITATIVE for everything the copy saw — `verified_through` (the provider was asked
        // and every row it returned had reached the store) at or after the copy's read time
        // (`seenAt`, the cache record's savedAt). Otherwise the answer may lag the copy (an
        // unverified / delta-deadline / stale-swr serve): H/L merge monotonically (S4 — a
        // developing bar's high never falls, its low never rises), volume never falls. Only a
        // bar live ticks have touched since (`ticked`) keeps its close (Writer D's rule below).
        const nb = mergePushBar(null, toChartBar(devIn, state.sym), { sym: state.sym, signed: seriesIsSigned(state.sym) })
        const srv = nb.kind === 'drop' ? null : fromChartDev(nb.bar, devIn.rev, DEV_SRC.SERVER)
        const vt = numOrNull(p.verified_through)
        const covers = finite(dev.seenAt) && vt != null && vt >= dev.seenAt
        // ⛔ (2026-12-10, review of #4616) ...and the wider pair is what later frames merge FROM (`authHigh` / `authLow`): left
        // at the answer's own, the next live frame brought the kept high down again. ⛔ Intraday only: a day, week or month is
        // open so long that a bad print in the saved copy, corrected since, would keep its wick to the end of it; there the
        // answer's own pair stands, and the next one puts it right.
        const wide = srv && !covers ? { h: Math.max(srv.h, dev.h), l: Math.min(srv.l, dev.l) } : null
        dev = !wide ? srv : Object.freeze({ ...srv, ...wide, ...(isDateTf(state.tf) ? null : { authHigh: wide.h, authLow: wide.l }),
          v: Math.max(srv.v, dev.v) })
      } else if (_madeAnew(state, p, devIn, dev)) {
        const nb = mergePushBar(null, toChartBar(devIn))
        if (nb.bar) dev = fromChartDev({ ...nb.bar, high: Math.max(nb.bar.high, dev.h), low: Math.min(nb.bar.low, dev.l) }, devIn.rev, DEV_SRC.SERVER)
      } else if (devIn.legacy && !finite(dev.rev)) {
        // Writer D's rule (no revs to order by): server open, H/L union, live close stands.
        const r = reconcileWithServerTail(toChartBar(dev, state.sym), toChartBar(devIn, state.sym), { sym: state.sym, signed: seriesIsSigned(state.sym) })
        dev = fromChartDev(r.bar, dev.rev, dev.src === DEV_SRC.TICK || dev.src === DEV_SRC.LOCAL ? DEV_SRC.SERVER : dev.src)
      } else if (dev.provisional || dev.ticked || revOf(devIn.rev) > revOf(dev.rev) || _olderDay(state, devIn, dev)) {
        // ⛔ (2026-11-28, review of #2956, F2) AN ANSWER OLDER THAN THE LAST TICK NEVER MOVES THE CLOSE BACK. The edge
        // caches the tail for seconds, so a re-read mid-stream can carry the bar as it was before the newest tick; with no
        // time it was merged as newer and its close replaced the live one until the next tick. The answer's as-of time
        // (`_asOfMs`, utils/prefetchBars _chartLaneFetch) orders it against the bar's last trade (mergePushBar `older`).
        const asOf = numOrNull(p._asOfMs)
        // (one that is behind the stream's candle widens its range at most: price, volume, rev and the word of the stream stand)
        const behind = dev.src === DEV_SRC.PUSH && !dev.provisional
          && (_olderDay(state, devIn, dev) || _answerBehind(state, devIn, dev, numOrNull(p.verified_through)))
        const m = mergePushBar(toChartBar(dev, state.sym), toChartBar(behind ? { ...devIn, c: dev.c } : devIn, state.sym), { sym: state.sym, signed: seriesIsSigned(state.sym), ...(asOf != null && finite(dev.tradeTs) ? { tradeTs: asOf } : {}) })
        // (review of #2967) `asOf` is serverNow() at the send, an ESTIMATE that can run ahead of the trade clock: it ORDERS
        // the answer and is never kept as the bar's trade time. Left on the bar, a real tick traded between the send and
        // the estimate was judged older and its close dropped. The bar keeps its last REAL trade time (the answer's own, if newer).
        if (m.kind === 'update') {
          const merged = asOf != null && finite(dev.tradeTs) ? { ...m.bar, tradeTs: finite(devIn.tradeTs) ? Math.max(dev.tradeTs, devIn.tradeTs) : dev.tradeTs } : m.bar
          dev = behind ? fromChartDev(merged, dev.rev, dev.src, dev.ticked === true)
            : fromChartDev(merged, Math.max(revOf(dev.rev), revOf(devIn.rev)), DEV_SRC.SERVER)
        }
      }
      // ⛔ (2026-11-30, close wave run 46506762396: a 5m forming candle's high FELL mid-bucket on NVDA and AEHR) S4 — A
      // FORMING BAR'S HIGH NEVER FALLS AND ITS LOW NEVER RISES WHILE IT FORMS. A bar live prints have touched (a tick
      // folded in: `ticked`, `provisional`, or opened by a tick) has painted those extremes; an answer for the same bucket
      // is a snapshot that can lag them (the edge's cached tail, a provider aggregate a few seconds behind), and merging it
      // rebuilt the extremes from the answer's (I7: a fallback print is not authoritative), so the candle shrank back. The
      // painted extremes stand until the bucket closes (its final / sealed row is the server's truth); they are stamped
      // authoritative so a later frame merges from them, never below them.
      if (dev && shown && (shown.ticked || shown.provisional || shown.src === DEV_SRC.TICK)
          && (dev.h < shown.h || dev.l > shown.l)) {
        const h = Math.max(dev.h, shown.h), l = Math.min(dev.l, shown.l)
        dev = Object.freeze({ ...dev, h, l, authHigh: h, authLow: l })
      }
      // The server answered for this very bucket: a restored (LOCAL) forming bar is now its.
      if (dev && dev.src === DEV_SRC.LOCAL) dev = Object.freeze({ ...dev, src: DEV_SRC.SERVER })
    } else {
      // The push feed is already on a later bucket: the answer's forming bar is closed.
      bars = mergeRows(st, [{ ...devIn, src: 'rest', fin: false, legacy: undefined }].map(_clean))
      st = { ...st, bars }
    }
  }
  ;({ bars, developing: dev } = settleDeveloping(st, bars, dev))

  return finalize(state, {
    grid: stGrid,
    bars, developing: dev,
    completeThrough: C, restFrom, sealedSpans,
    // (review of #3448) the oldest row a SERVER answer carried: never lowered by a lake or device copy
    serverFrom: rows.length ? Math.min(state.serverFrom ?? Infinity, rows[0].t) : state.serverFrom,
    fullFrom: kind === 'full' && rows.length ? rows[0].t : state.fullFrom,
    verifiedThrough: _maxOrKeep(state.verifiedThrough, numOrNull(p.verified_through)),
    // (2026-12-08, review of #4348 F3) WHEN THE ANSWER THAT SET `verifiedThrough` LANDED (ms, the store's clock): the after-close
    // lag guard (prefetch `_closeProofLanded`) times THAT answer, never a later one that set nothing (a delta refused above
    // returns before this line). Stamped when the answer RAISES the proof (or brings the first landing a held proof has):
    // one restating it keeps the earlier landing, the conservative one, and a re-applied answer stays a no-op (S10).
    verifiedAt: numOrNull(p.verified_through) != null
      && (state.verifiedThrough == null || state.verifiedAt == null || numOrNull(p.verified_through) > state.verifiedThrough)
      ? (ctx?.nowMs ?? Date.now()) : state.verifiedAt,
    // (2026-12-30) when the server read its source for THIS answer, unix s: an index's own word on its tail (indexFeed.js); no other answer has it
    refreshedAt: isIntradayTf(state.tf) ? numOrNull(p.refreshed_at) : null,
    seriesRev: inSeries != null ? Math.max(inSeries, state.seriesRev ?? -Infinity) : state.seriesRev,
    historyRev: inHist != null ? Math.max(inHist, state.historyRev ?? -Infinity) : state.historyRev,
    // the epoch the copy's history_rev is in (the bar contract's `history_epoch`); an answer naming none: unknown
    historyEpoch: inHist != null && (state.historyRev == null || inHist >= state.historyRev)
      ? numOrNull(p.history_epoch) : state.historyEpoch,
    cacheKey: inCk ?? state.cacheKey,
    // D4 (review of #1144): an answer that CARRIES rows but names no basis (an unhealed /
    // fallback store) leaves them unproven — the entry's stamp is NOT carried onto them (the
    // persisted copy is then unstamped and re-judged by basisVerdict). Row-less answers keep it.
    adjBasis: inAdj != null ? inAdj : (Array.isArray(p.bars) && p.bars.length ? null : state.adjBasis),
    // The tail judgement of the NEWEST answer (by series_rev) stands — order-independent.
    tailStatus: (p.tail_status != null && (inSeries == null || state.seriesRev == null || inSeries >= state.seriesRev))
      ? p.tail_status : state.tailStatus,
    source: 'rest', restSeen: true, needsFull: false, error: null,
    // ⭐ (2026-12-09, second review of #4378) THE WHOLE SERIES IS THE SERVER'S STATEMENT, NEVER A ROW COUNT: a FULL intraday
    // answer's `series_from` (api/routers/bars.py `_stamp_series_from`: the oldest row the server holds or would fetch,
    // stamped only where a full fetch that deep is recorded). A count lied both ways: every ETH 60m answer is read from a
    // capped 15m slice (short of its ask, ~300 of 600 hours), and the store serves what it holds while it backfills. A
    // full answer without the stamp clears it (an older server, a backfill: not proven, as on master); a delta keeps it.
    // ⭐⭐ (2026-12-14, the live-market sweep of 12-14: 72 slow switches on thin and young names, held for the lake's join)
    // ...EXCEPT THE STATEMENT ALREADY HELD (a device copy's pack `series_from`, a saved copy's, an earlier answer's): a full
    // answer that states NOTHING is no claim (bars `_stamp_series_from`: stamped only where a deep fetch is recorded, which a
    // cold name's first page never runs), not a claim against it, and where the series starts does not move. So it stays,
    // and the proof is read as always against the rows held (prefetch holdsWholeSeries: they still reach it). A `filling`
    // answer (the server is still fetching) clears it; a full answer stating another oldest row replaces it.
    wholeFrom: kind === 'full'
      ? (!isIntradayTf(state.tf) || p.filling === true ? null
        : finite(numOrNull(p.series_from)) ? numOrNull(p.series_from) : state.wholeFrom)
      : state.wholeFrom,
    pendingHistoryRev: kind === 'full' ? null : state.pendingHistoryRev,
    // (B1) a delta inside a staged rise's backoff: its rows land, the rev stays the old one, one poll of the wait is spent
    ...(backoff ? { historyRev: state.historyRev, historyEpoch: state.historyEpoch,
      stagedRise: Object.freeze({ ...sr, skip: sr.skip - 1 }) } : {}),
    // A full answer re-proves what it carries: a local hole it did not fill is the server's.
    localHoleFrom: kind === 'full' ? null : state.localHoleFrom,
    liveGapFrom: null, extGapFrom: null,   // the server answered: what it still lacks is its truth (P3-S2b)
    awaitingClosed: null,   // ...and its own status says whether it is current (review of #2721)
    newestForming: _formingOf(p, state),
    // (extBand.js) the first full answer judges the entry: an extended one cut any band (rule 1); a regular-hours one leaves
    // what a regular-hours copy put there (a regular chart draws it right; an extended view of its saved copy looks again)
    ...(sharedSessionKey(state.key) ? {
      extAnswered: state.extAnswered || extIn,
      extWhole: !state.restSeen && kind === 'full' ? ((extIn && action.rthShown !== true) || state.extWhole !== false) : state.extWhole,
    } : {}),
  }, ctx)
}

/** Shared rows whose closes agree that prove an 'unknown' copy is on the answer's basis (`_basisProven`). */
export const BASIS_PROOF_PAIRS = 3

/** The basis judgement of an entry's LOCAL rows against an answer's rows: the unstamped (`unproven`) ones, the verdict
 *  ('changed' also when a row is stamped with another basis) and, for 'unknown', whether `_basisProven` holds. One owner
 *  for applyRest and answerReplacesHistory. */
function _judgeLocal(localRows, rows, inAdj) {
  const unproven = localRows.filter((b) => !(inAdj != null && b.ab === inAdj))
  const verdict = (inAdj != null && localRows.some((b) => b.ab != null && b.ab !== inAdj)) ? 'changed'
    : (unproven.length ? basisVerdict(unproven, rows) : 'same')
  return { unproven, verdict, proven: verdict === 'unknown' && _basisProven(unproven, rows) }
}

/**
 * ⛔ (review of #3170) PROOF that unstamped local rows sharing no 'same' pair are on the answer's price basis. A dividend
 * re-adjustment or a small re-basing moves every older close by well under 2%, so a seam check at 2% would glue an
 * unadjusted copy to an adjusted answer and stamp it trusted (older candles ~1% wrong for good). Proof needs ALL of:
 *   - no shared row is ONE uniform rescale (o/h/l/c share r, |r - 1| > BASIS_EPS): one is enough to refuse, except a
 *     single-print bucket (o=h=l=c), whose four prices are one and which one tick off makes "uniform";
 *   - the answer's OLDEST bar is held (the copies meet: no hole) and its close agrees to BASIS_EPS;
 *   - at least BASIS_PROOF_PAIRS shared rows whose closes agree to BASIS_EPS, and at most one in ten that do not (a
 *     bucket caught while forming), so a re-basing, which moves them all, never passes.
 * An illiquid name whose live-aggregated minutes differ from the lake's in h/l/v only (EVGN) passes. Pure.
 */
function _basisProven(local, ref) {
  if (!ref.length || !local.length) return false
  const rowAt = _rowAtOf(local)
  const first = rowAt(ref[0].t)
  if (!first || !(Math.abs(ref[0].c / first.c - 1) <= BASIS_EPS)) return false
  let agree = 0, off = 0
  for (const b of ref) {
    const a = rowAt(b.t)
    if (!a) continue
    const rs = [b.o / a.o, b.h / a.h, b.l / a.l, b.c / a.c]
    if (!rs.every((x) => finite(x) && x > 0)) continue
    const lo = Math.min(...rs), hi = Math.max(...rs)
    // A single-print bucket (o=h=l=c on either copy) has one price: one tick off reads as a "uniform rescale" of all
    // four, so it never vetoes alone; it counts by its close like any row (a real re-basing moves every close).
    if (!_singlePrint(a) && !_singlePrint(b)
        && hi / lo - 1 <= BASIS_EPS && Math.abs(Math.sqrt(lo * hi) - 1) > BASIS_EPS) return false
    if (Math.abs(rs[3] - 1) <= BASIS_EPS) agree++
    else off++
  }
  return agree >= BASIS_PROOF_PAIRS && off * 10 <= agree
}

const _singlePrint = (r) => r.o === r.h && r.h === r.l && r.l === r.c

/** The fields of `state` without any seal: spans, claim and server provenance dropped. */
function _unseal(state) {
  const bars = Object.freeze(state.bars.map((b) => (b.src === 'rest' ? freezeBar({ ...b, src: 'local' }) : b)))
  return { bars, sealedSpans: EMPTY_SPANS, completeThrough: null, restFrom: null }
}

function _clean(r) { const { legacy: _legacy, ...b } = r; return b }

/**
 * ⭐ (2026-12-31, found by the reviewer of #6992) THE STRETCH NOBODY ASKED FOR, or null. A busy name seen yesterday at 10:00 and
 * again today at 11:00: the saved copy ends at 10:00, the first answer reaches back its 960 candles, to yesterday 11:00, and the
 * hour between belongs to neither. Every later request starts behind the newest candle, and older rows only ever join in front of
 * the oldest one held, so the hour stayed out for good and was saved with the copy.
 * The seals know it: the one that starts where that answer starts (`fullFrom`) does not meet the one before. Returned: where a
 * `since=` request must start to close it (unix s), at the last row before it or where the older seal ends, whichever is earlier.
 * Once it is answered the two are one seal, and this is null for good, also when nothing traded in between.
 * ⛔ Only that one: a delta's seal starts where the client chose, behind quiet minutes the server was asked about (a thin name
 * has those all day). Not a hole: no minute of the extended day lies between (a night), or the device's / the lake's rows
 * stand before it (they come from the server's own files, and join only where they meet what is held). Pure.
 */
export function unaskedFrom(state) {
  const start = state?.fullFrom, spans = state?.sealedSpans, i = start != null && spans ? spans.findIndex((x) => x[0] === start) : -1
  if (i < 1) return null
  const end = spans[i - 1][1]
  let lo = 0, hi = state.bars.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (state.bars[mid].t < start) lo = mid + 1; else hi = mid }
  const prev = state.bars[lo - 1]
  if (!prev || prev.dv || prev.lk) return null
  return liveGapStart({ ...state, verifiedThrough: end }, prev.t, start, 'eth') == null ? null : Math.min(prev.t, end)
}

/** Is the hole after the held bar at `t` (up to the next held bar) inside ONE sealed span? */
function _absenceSealed(spans, bars, t) {
  if (!spans?.length) return false
  const next = bars.find((b) => b.t > t)
  if (!next) return false
  return spans.some(([a, c]) => a <= t && c >= next.t)
}
const _maxOrKeep = (held, inc) => (inc == null ? held : (held == null ? inc : Math.max(held, inc)))

// ── local hits (pack / IDB / mem) ────────────────────────────────────────────

/** A local fill, and whether the entry then holds the LAKE'S rows alone (`lakeOnly`): a lake hit onto
 *  an empty or lake-only entry keeps it; any other local fill clears it (a server answer too).
 *  ⭐ The on-device store's copy ('device', data/deviceStore) is the same KIND of copy as the lake's: an
 *  UNSTAMPED bulk copy of the server's rows, built elsewhere, whose price basis nothing here proves
 *  against a saved copy. So it follows the lake's join rules exactly (`_bulk`): it counts as `lakeOnly`,
 *  joins a held local copy only where its rows prove that copy's basis, and a saved copy landing after
 *  it joins it only on a proven basis or replaces it. Against a SERVER answer it is any local copy. */
const _bulk = (source) => source === 'lake' || source === 'device'

/**
 * ⭐ (2026-12-13, the 12-13 sweep: 21 weekly / monthly switches waited on the server for 77-334 ms, ~12 intraday charts
 * painted a saved copy and then changed under the member) A FRESHER DEVICE COPY SUPERSEDES A SAVED ONE. Before any server
 * answer, a copy saved in this browser (`idb`, `mem`) takes the device's rows where the device's are the newer ones, and
 * keeps the deeper saved rows the device lacks. Two ways the device copy is the newer, the rule this returns:
 *   'wm'     a W / M copy whose last period is NEWER than the saved copy's last (the device copy is whole: its rows are the
 *            server's own, through the build's close and today's minutes). The saved copy's history_rev was refused as
 *            newer (staleReason), the saved rev an epoch-summed number a build cannot be read against (the 12-13 sweep:
 *            NVDA M saved through November at rev 1797…, the server's and the device's lower), and the chart waited on
 *            the network with December in the browser (prefetch.deviceVerdict `held:idb`, useSymbolHandoff `deep-device`).
 *   'built'  the device pack was BUILT after the saved copy's history_rev (`deviceBuiltSince`): the saved rows are the
 *            server's of an older history, the device's are the server's as of the build. The saved copy's rows
 *            (sealed: no local row replaces them, `_wins`) kept their old values under the device's newer copy, and
 *            the server's answer then changed them (mostly volume) after the chart had painted.
 * Returns null for anything else: a server answer held, another source's entry, nothing held.
 */
function _deviceOverSaved(state, p, source) {
  if (source !== 'device' || state.restSeen || (state.source !== 'idb' && state.source !== 'mem')) return null
  if (!state.bars.length && !state.developing) return null
  if (state.tf === 'W' || state.tf === 'M') {
    const raw = Array.isArray(p.bars) && p.bars.length ? p.bars[p.bars.length - 1] : null
    const last = raw && typeof raw === 'object' ? normT(raw.t ?? raw.time, state.tf) : NaN
    const tail = Math.max(state.bars.length ? state.bars[state.bars.length - 1].t : -Infinity, state.developing ? state.developing.t : -Infinity)
    if (finite(last) && last > tail) return 'wm'
    // ⛔⛔ (2026-12-23, CLEAN1222 "stale saved W / M copy") ...OR ITS PACK WAS BUILT AFTER THE SAVED COPY WAS WRITTEN (persist
    // `_builtAfterSave`: the save's own time, a fact, where the saved copy's history_rev is an epoch-summed number no build can
    // be read against): the saved rows are an older look at the server than the device's, 'built' as below
    if (p.built_after_save === true) return 'built'
  }
  return deviceBuiltSince(p.built_at, state) ? 'built' : null
}
/** Was the device copy's pack BUILT (epoch ms) after the history `s` holds (its history_rev, epoch ms)? The one rule for
 *  `_deviceOverSaved` 'built' and persist's join (`_joinRefused`): false when either is unknown. Pure. */
export function deviceBuiltSince(builtAt, s) {
  const b = numOrNull(builtAt)
  const h = numOrNull(s?.historyRev)
  return b != null && h != null && b > h
}
/** The refusals that still stand when a device copy supersedes a saved one: a read of an earlier generation, and a history
 *  this page is waiting for (`pendingHistoryRev`) newer than the copy's. Never the saved copy's own history_rev. */
function _supersedeRefused(state, p, action) {
  if (action.gen != null && action.gen !== state.gen) return true
  const h = numOrNull(p.history_rev ?? p.historyRev)
  return h != null && h < revOf(state.pendingHistoryRev)
}
/** The saved entry `state` without what the device copy spanning `from`..`to` (its first and last rows) supersedes: its
 *  rows in that span, its seals cut at `from`, a hole it named there, its own forming bar (`keepOlder`: the older rows'
 *  basis is proven, so they and the stamps they were saved with stay). Not proven: the whole saved copy goes, its stamps
 *  too (a fresh entry, as a copy of a newer history replaces one above). A live row (a push, a final, a tick) and a live
 *  forming bar stay either way: they are this page's, and the merge judges them as ever.
 *  ⭐ (2026-12-18) ...AND, PROVEN, THE SAVED ROWS NEWER THAN THE DEVICE COPY'S LAST ROW STAY: rows the copy does not
 *  hold and so cannot supersede. persist `_joinRefused` lets a regular-hours device copy join a saved answer whose tail is
 *  the post-market of the copy's own last session ("the join keeps them"); dropped here, those bars vanished from the
 *  first paint and came back with the server's answer (a staged redraw). */
function _supersededFrom(state, from, to, keepOlder, ctx, rthOnly = false) {
  const live = (b) => b.src === 'push' || b.src === 'final' || b.src === 'tick'
  // ⛔⛔ (2026-12-26, extBand.js) ...AND, PROVEN, A REGULAR-HOURS COPY (`rthOnly`: no `eth`, on a key both sessions share)
  // SUPERSEDES ONLY THE REGULAR SESSION: it says nothing of the saved pre- and post-market rows in its span (the same rule
  // as the device's own replace, applyLocal "ONLY THE SESSION THE COPY CARRIES"). Dropped, every day of the copy's span
  // stood as regular-session rows alone below the next answer, a band the lake could never fill.
  const bars = state.bars.filter((b) => live(b) || (keepOlder && (b.t < from || b.t > to || (rthOnly && !isRthBar(b.t)))))
  const dev = state.developing && state.developing.src !== DEV_SRC.LOCAL && state.developing.src !== DEV_SRC.SERVER ? state.developing : null
  const kept = { bars: bars.length ? Object.freeze(bars) : EMPTY_BARS, developing: dev }
  if (!keepOlder) {
    return Object.freeze({ ...initialState(state.key, ctx), baseRev: state.baseRev + 1, devRev: state.devRev + 1,
      gen: state.gen, depthFloor: state.depthFloor, invalidatedFor: 'device_newer', ...kept })
  }
  let spans = EMPTY_SPANS
  for (const [a, c] of state.sealedSpans || []) if (a < from) spans = addSpan(spans, a, Math.min(c, from))
  return Object.freeze({ ...state, ...kept, sealedSpans: spans, localHoleFrom: finite(state.localHoleFrom) && state.localHoleFrom < from ? state.localHoleFrom : null })
}
/**
 * (`_applyLocal`, a device copy landing) IS THE PUSHED FORMING BAR `dev` BEHIND THE COPY, so that the copy's own row of its
 * bucket stands in its place? Both of:
 *   older   the stream wrote it before the moment the copy is complete to (its `rev`: the broadcaster's millisecond clock,
 *           api/services/bar_broadcaster.py; the copy's `through`, a minute's end). Every trade it holds was then made
 *           before that minute ended, so the copy's minutes hold it too. A `rev` that is not a time proves nothing: older.
 *   held    the copy holds that bucket: its closed row (`rows`) or its forming row (`devIn`). A copy with no row of the
 *           bucket (a regular-hours copy under a pre-market bar, a minute not published yet) takes nothing away.
 * A copy with no stamp judges nothing.
 */
function _pushedBehind(dev, p, rows, devIn) {
  const through = numOrNull(p.through)
  if (through == null || revOf(dev.rev) >= through * 1000) return false
  if (devIn && devIn.t === dev.t) return true
  for (let i = rows.length - 1; i >= 0 && rows[i].t >= dev.t; i--) if (rows[i].t === dev.t) return true
  return false
}
/**
 * (`_applyLocal`, a device copy landing) ...AND THE ROWS SUCH A BAR BECAME. A pushed bar the stream closed by opening the
 * next bucket with no final, and a bar a tick opened or touched, are held as closed rows (`push`, `tick`: devToRow). Both
 * are what was seen of the bucket while it ran, never its settled bar, and both outrank the device copy's rows in the
 * merge (`_wins`: a `rev` the copy's rows lack; the tick's rank), so the copy's COMPLETE row of the bucket lost to a part
 * of it, or to a tick's flat open. `working` without the held `push` / `tick` rows that are, both:
 *   older   written before the moment the copy is complete to (`rev` against `through`, as `_pushedBehind`; none: older).
 *           A bucket the copy holds closed ended at or before that moment, so only a frame written after it can be newer.
 *   held    of a bucket the copy holds CLOSED (`rows`: its closed rows).
 * A stream FINAL and a server row are the bucket's settled bar and are never touched; nor is anything without a stamp.
 */
function _withoutLiveBehind(working, rows, through) {
  const held = working.bars
  if (through == null || !held.length || !rows.length) return working
  const lo = rows[0].t, at = through * 1000
  let has = null, out = null
  for (let i = held.length - 1; i >= 0 && held[i].t >= lo; i--) {
    const b = held[i]
    if ((b.src !== 'push' && b.src !== 'tick') || revOf(b.rev) >= at) continue
    if (!has) { has = new Set(); for (const r of rows) has.add(r.t) }
    if (has.has(b.t)) (out ??= new Set()).add(b)
  }
  return out ? { ...working, bars: Object.freeze(held.filter((b) => !out.has(b))) } : working
}
function applyLocal(state, action, ctx, source) {
  const out = _applyLocal(state, action, ctx, source)
  if (out === state) return state
  const lakeOnly = _bulk(source) && (!!state.lakeOnly || (!state.bars.length && !state.developing))
  return out.lakeOnly === lakeOnly ? out : Object.freeze({ ...out, lakeOnly })
}

/**
 * ⭐ (2026-11-25, next-row key task) DOES A SAVED COPY'S RAW ROWS PROVABLY CHANGE NOTHING ON THIS ENTRY? True only when
 * `applyLocal(state, {payload: {bars: raw, ...}})` returns `state` ITSELF, whatever else the payload carries (its stamp,
 * its seals, `saved_at`, `repair_from`): the entry holds a server answer (`restSeen`), and there a local copy can only add
 * rows OLDER than everything held (`first`, the restSeen branch of `_applyLocal`), so a copy none of whose rows lands
 * before `first` is refused whole. A row keeps its own `t` through `ingestRows` (`normT`, as `toBar` reads it), or, off
 * its intraday grid, is moved to its bucket's start, never more than one bucket (at most an hour) earlier: such a row
 * within an hour of `first` is not proven and answers false. A malformed row is dropped by `toBar` and adds nothing.
 * O(rows), no allocation: what lets the bar store skip decoding and ingesting a copy that would change nothing
 * (persist.hydrateMem, on every chart switch). False is always safe (the copy is applied as before).
 */
export function localCopyAddsNothing(state, raw) {
  if (!state || !state.restSeen || !Array.isArray(raw)) return false
  if (!raw.length) return true
  const first = Math.min(state.restFrom ?? Infinity, state.bars[0]?.t ?? Infinity, state.developing?.t ?? Infinity)
  if (!finite(first)) return false
  const tf = String(state.tf)
  const slack = isDateTf(tf) ? 0 : 3600
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue
    const t = normT(r.t ?? r.time, tf)
    if (!finite(t)) continue
    if (t < first) return false
    if (t < first + slack && offGrid(t, tf)) return false
  }
  return true
}

/**
 * ⚡ (2026-11-27, the keep-alive A/B on master) DOES A LAKE LOAD'S RAW ROWS PROVABLY CHANGE NOTHING ON THIS ENTRY? An
 * ANSWERED entry: `localCopyAddsNothing` (a local copy there can only add rows older than everything held). An entry NO
 * server answered (the lake's own rows, a saved or pack copy): true only when every row the load carries is a bar the
 * entry already holds, value for value (t, o, h, l, c, v), on its grid (an off-grid row would move to its bucket's
 * start), so the join could add, replace or move nothing. A malformed row is dropped by `toBar` and adds nothing. Used by
 * network.lakeSeed: the chart's background warm re-reads the lake on every visit of a board (about 40-48 ms a click,
 * profiled). O(rows log held), no allocation. False is always safe (the load is applied as before).
 */
export function lakeCopyAddsNothing(state, raw) {
  if (!state || !Array.isArray(raw)) return false
  if (state.restSeen) return localCopyAddsNothing(state, raw)
  const held = state.bars
  if (!held || !held.length || !raw.length) return false
  const tf = String(state.tf)
  const intraday = !isDateTf(tf)
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue
    const t = normT(r.t ?? r.time, tf)
    const o = Number(r.o ?? r.open), h = Number(r.h ?? r.high), l = Number(r.l ?? r.low), c = Number(r.c ?? r.close)
    if (!finite(t) || !isCompleteOhlc({ open: o, high: h, low: l, close: c }, { signed: true })) continue   // toBar's rule
    if (intraday && offGrid(t, tf)) return false
    let lo = 0, hi = held.length - 1, at = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const mt = held[mid].t
      if (mt === t) { at = mid; break }
      if (mt < t) lo = mid + 1; else hi = mid - 1
    }
    if (at < 0) return false
    const b = held[at]
    if (b.o !== o || b.h !== h || b.l !== l || b.c !== c || b.v !== _vol(r.v ?? r.volume)) return false
  }
  return true
}

/** A server answer's result no longer holds the lake's rows alone. */
function _notLakeOnly(state, out) {
  return out === state || !out.lakeOnly ? out : Object.freeze({ ...out, lakeOnly: false })
}

/** Do the ascending closed `rows` of a copy hold a row at `t`? (a developing bar's bucket: at or near their end) */
function _closedAt(rows, t) {
  for (let i = rows.length - 1; i >= 0 && rows[i].t >= t; i--) if (rows[i].t === t) return true
  return false
}

/**
 * ⛔⛔ (2026-12-30, the referee's run ETHGO1230R: ZNB, a reverse split 1 for 8, its daily chart drawn with 113 of the 124 candles in
 * view eight times too high) TWO COPIES THAT DISAGREE ON THE PRICES, AND NOBODY HERE KNOWS WHICH IS RIGHT. The device's copy and one
 * saved in this browser met on an entry no server answer holds. The rule was that the saved one wins ("the server's earlier
 * answer"), whichever landed first, and it may be anything: the deep history of an hour in which the server had the prices wrong, kept
 * by the nightly update of the saved rows without the stamp of any answer. The device's copy is no better a judge: of the three such
 * meetings in 4,317 presses of that day the saved copy was right twice (ITUB, MPT) and the device's once (ZNB).
 * So neither is drawn: the entry is emptied of both (`_disputed`) and takes no local copy until the server has answered: the chart
 * waits for that answer as in a new browser. True only where the caller says what a dispute does (`on_dispute`, persist.js
 * `_disputeOf`, by the switch `uct.press.priceDispute`):
 *   'wait'  no member sees the key: neither is drawn
 *   'keep'  a chart shows it: what is drawn stays until the answer, never a blank and never a swap to the other; the newcomer is refused
 * Asked before every other rule of a local copy: which of the two is newer, or was built after the other, says nothing of the prices.
 */
function _disputes(state, p, source, action) {
  if (!p.on_dispute || p.history || state.restSeen || !state.bars.length) return false
  if (action.gen != null && action.gen !== state.gen) return false
  const meet = source === 'device' ? !state.deviceRows && !state.lakeOnly
    : (source === 'idb' || source === 'mem' || source === 'pack') && state.deviceRows === true
  return meet && copiesDisagree(p.bars, state.bars, state.tf)
}
/** The entry with neither copy's rows, stamps or seals: what the live feed added stays (the server's current prices), and so does a
 *  request already on its way (`gen`). */
function _disputed(state, ctx) {
  const live = state.bars.filter((b) => b.src === 'push' || b.src === 'final' || b.src === 'tick')
  const dev = state.developing && state.developing.src !== DEV_SRC.LOCAL && state.developing.src !== DEV_SRC.SERVER ? state.developing : null
  return finalize(Object.freeze({ ...initialState(state.key, ctx), baseRev: state.baseRev + 1, devRev: state.devRev + 1, gen: state.gen,
    depthFloor: state.depthFloor, seriesStart: state.seriesStart ?? null, invalidatedFor: 'price_dispute',
    bars: live.length ? Object.freeze(live) : EMPTY_BARS, developing: dev }), { priceDispute: true }, ctx)
}

/**
 * ⭐⭐ (2027-01-01, `uct.press.deviceWord`: persist `gaps_known`) IS THE MARKED HOLE (`localHoleFrom`) ONE THE DEVICE'S COPY OF BOTH SESSIONS
 * FILLS OR KNOWS TO BE EMPTY? The mark comes from a saved copy's own rows: two candles of one day further apart than a few buckets. Outside
 * the day session nearly every stock has such a stretch. The nightly file's rows, read while a name was typed, so marked nearly every joined
 * copy; the mark took `deviceExt` from it (below), the switch refused it on an extended chart and waited for the server: 117 of the 120 such
 * 5m charts of a run at a person's typing pace (2027-01-01). The copy holds every candle from its first one to its stamp. Yes only where
 *   - the stretch starts at or after the copy's first candle (an older one stays a hole),
 *   - every candle held from there on is in the copy as well (this page's live ones apart): both ends of each stretch are then the copy's own
 *     candles, and what it holds between them is all there was. One that it lacks says that the copy is not whole: nothing is known then, and
 *   - every older candle held is the lake's. The nightly file reaches back 240 candles, also past the packs' first day, before which the
 *     packs leave out on purpose what the worker's store holds: nothing vouches for such a candle (review of #7169).
 * `rows`: the copy's, ascending. ⛔ Never asked of a regular-hours copy: it says nothing of the hours around the day session.
 */
function _stretchKnown(state, rows) {
  if (!(state.localHoleFrom >= rows[0].t)) return false
  const held = state.bars
  let k = held.length - 1
  for (let i = rows.length - 1; k >= 0 && held[k].t >= rows[0].t; k--) {
    const b = held[k]
    if (b.src === 'push' || b.src === 'final' || b.src === 'tick') continue
    while (i >= 0 && rows[i].t > b.t) i--
    if (i < 0 || rows[i].t !== b.t) return false
  }
  for (; k >= 0; k--) if (held[k].lk !== true) return false
  return true
}

/**
 * ⭐⭐ (2027-01-02, `uct.press.deviceSpan`: persist `own_span`) THE DEVICE'S COPY OF BOTH SESSIONS DECIDES ABOUT ITS OWN SPAN. It is what the server
 * answers an extended chart, read when its pack was built: from its first candle to that build it holds every candle there is. The nightly
 * file's rows are the worker's store as it stands: among them candles of a second vendor, most of them without a trade. Joined, such a candle
 * was drawn until the answer took it away again; and since the copy lacks it, it spoke against the copy (`_stretchKnown`, persist
 * `_joinRefused` 'held-newer'), and the chart waited. `file` (ascending) without them: a saved row, not the lake's, of a bucket `copy`
 * (ascending) lacks, in the span `from`..`until` (`ownSpanOf`). Everything else stays; `file` itself when there is no such row. One walk over
 * the two at most. (The other way round, the file's rows landing on the copy, none of them is taken in that span: `_applyLocal`.)
 * ⭐ (2027-01-02, `uct.press.deviceRegular`) ...AND SO DOES A COPY OF REGULAR HOURS (`rth`), about the rows a regular-hours view draws: 5m, 1h and D,
 * what the nightly files write. Of the pre- and post-market rows its key may hold it says nothing.
 */
export function withoutFileAlone(file, copy, { from, until }, st, rth = false) {
  let out = null
  let i = copy.length - 1
  for (let k = file.length - 1; k >= 0 && file[k].t >= from; k--) {
    const b = file[k]
    while (i >= 0 && copy[i].t > b.t) i--
    if (i >= 0 && copy[i].t === b.t) continue
    if (b.src !== 'local' || b.lk === true || !(bucketEnd(b.t, st) <= until) || (rth && !isRthBar(b.t))) continue
    (out ??= new Set()).add(b)
  }
  return out ? file.filter((b) => !out.has(b)) : file
}
/** The span a copy of both sessions speaks for: from its first candle (`first`) to its stamp (`through`) or its build (`builtAt`, ms), whichever
 *  is earlier. What came after the build is this browser's own feed, which may have missed a minute. Null where it names one of the two not. */
export function ownSpanOf(first, through, builtAt) {
  const until = Math.min(numOrNull(through) ?? -Infinity, (numOrNull(builtAt) ?? -Infinity) / 1000)
  return until > first ? { from: first, until } : null
}
/** Does nothing here (an entry, or a local copy's payload) name an answer of the server? Only then may its rows be the nightly file's. */
export const namesNoAnswer = (s) => s.cacheKey == null && s.historyRev == null && s.seriesRev == null && s.adjBasis == null

function _applyLocal(state, action, ctx, source) {
  const p = action.payload || {}
  if (isForeign(state, p)) return state
  if (state.priceDispute && !state.restSeen) return state          // (`_disputed`: only the server's answer ends it)
  if (_disputes(state, p, source, action)) return p.on_dispute === 'keep' ? state : _disputed(state, ctx)
  const ck = p.cache_key ?? p.cacheKey ?? null
  const hist = numOrNull(p.history_rev ?? p.historyRev)
  const ab = _stampOf(p)
  // S8: a copy of another row series / of older sealed history / on another price basis
  // (P4 adj_basis — the same refusal as a cache_key mismatch) is discarded whole.
  if (ck != null && state.cacheKey != null && ck !== state.cacheKey) return state
  if (ab != null && state.adjBasis != null && ab !== state.adjBasis) return state
  // (a device copy that supersedes a saved one, `_deviceOverSaved`, is not refused for the saved copy's history_rev)
  let over = _deviceOverSaved(state, p, source)
  if (over ? _supersedeRefused(state, p, action) : staleReason(state, p, action)) return state
  const rev = numOrNull(p.series_rev ?? p.seriesRev)
  // Two local copies (mem, then IDB) before any server answer: one of a NEWER history replaces
  // the entry — the other's rows and seals belong to the history it superseded.
  if (!state.restSeen && hist != null && state.historyRev != null && hist > state.historyRev) {
    state = Object.freeze({ ...initialState(state.key, ctx), baseRev: state.baseRev + 1, devRev: state.devRev + 1,
      gen: state.gen, depthFloor: state.depthFloor, invalidatedFor: 'history_rev' })
    over = null
  }
  // ... and one of the same history but an OLDER series_rev is an older snapshot: it may only
  // add deeper rows (never its seals, never its tail).
  const olderCopy = !state.restSeen && rev != null && state.seriesRev != null && rev < state.seriesRev
  // ⭐⭐ (2027-01-02, `uct.press.deviceSaved`: persist `before_build`) AN ANSWER THIS BROWSER SAVED BEFORE THE PACK OF THE DEVICE'S COPY WAS BUILT IS AN
  // OLDER LOOK AT THE SERVER THAN THE COPY (persist `_savedBeforeBuild` says so of W / M since 2026-12-23). Its rows carry the answer's `rev` and the
  // copy's none, so wherever the two share a candle the saved one won: a candle the server had corrected since came back on screen until the
  // answer. In the span the copy speaks for (`deviceUntil`) it brings nothing: no candle, no other values of one, no seal, no hole. Its older rows
  // join where the candles the two share prove one basis; where they do not, it is refused: it never takes the copy's place.
  const aged = p.before_build === true && !_bulk(source) && !state.restSeen && state.deviceRows === true && state.deviceUntil != null
    && (state.bars.length > 0 || state.developing != null)
  let { working, extra } = _localIngest(state, p, source)
  _ingestSource = source   // (the counters' source: pack, idb, lake, device, mem)
  let rows
  try { rows = ingestRows(p.bars, working, extra) } finally { _ingestSource = null }
  if (!rows.length) return state
  // (extBand.js) ...and a bucket another source already holds is not the device's ALONE, whichever row the merge keeps
  if (extra.dv && state.bars.length) rows = _notDeviceAlone(state.bars, rows)
  // ⭐ (2026-12-13) THE DEVICE COPY SUPERSEDES THE SAVED ONE (`_deviceOverSaved`): the saved rows from the device copy's first
  // on go, and the device's take their place; the deeper saved rows stay where the rows the two share prove one basis
  // (`basisVerdict`, prices only: a volume the server rewrote since the save is no other basis). 'built' unproven is the
  // join as before (its refusal included); 'wm' unproven is the device's whole series alone.
  let superseded = false
  if (over) {
    const held = state.bars.length ? state.bars : (state.developing ? [state.developing] : [])
    const proven = held.length > 0 && basisVerdict(rows, held) === 'same'
    if (proven || over === 'wm') {
      state = _supersededFrom(state, rows[0].t, rows[rows.length - 1].t, proven, ctx,
        sharedSessionKey(state.key) && p.eth !== true)
      ;({ working, extra } = _localIngest(state, p, source))
      superseded = true
    }
  }
  // The basis of what is held, and whether this copy is PROVEN to be on it: by its stamp, or
  // (unstamped) by `basisVerdict` over the rows it shares with what is held.
  const heldBasisProof = (held) => {
    if (superseded) return true   // (proven above, on the rows the device copy superseded, or none of them kept)
    if (ab != null && (state.adjBasis == null || ab === state.adjBasis)) return true
    return basisVerdict(rows, held) === 'same'
  }
  // ⭐ A LAKE copy joining a LOCAL copy before any server answer (network.lakeSeed, 2026-11-17: a
  // never-opened symbol often holds the universe pack's newest rows). Two local copies are joined only
  // when the lake's rows prove the held basis over the bars they share: on another basis (a split
  // between the two) or with no bar in common (they could straddle a hole) the held copy stays as it is.
  // (2026-12-09) `joinProven`: a DEVICE copy seeds the entry, or its rows share bars with what is held that prove one basis
  // (`basisVerdict`, never a stamp alone): what lets its whole-series mark (`whole_from`) stand on the joined entry below
  let joinProven = false
  if (_bulk(source) && !state.restSeen) {
    // ⛔ (2026-12-21, the pre-market "stub", persist `_liveStub`) A DEVICE COPY SEEDS BENEATH A LIVE FORMING BAR ALONE. From
    // 04:00 ET the stream opens a bucket (push / tick) on a key subscribed before any history: no closed row to share, so
    // `basisVerdict` could never prove the copy on it and every device copy was refused; the chart waited for the server.
    // The live bar is the server's current price, not a copy's (the lake replace below keeps it on the same ground); it stays.
    const liveOnly = source === 'device' && !state.bars.length && !!state.developing
      && (state.developing.src === DEV_SRC.PUSH || state.developing.src === DEV_SRC.TICK)
    const held = state.bars.length ? state.bars : (state.developing && !liveOnly ? [state.developing] : [])
    if (held.length && !heldBasisProof(held)) return state
    joinProven = source === 'device' && (!held.length || superseded || basisVerdict(rows, held) === 'same')
  }
  if (aged && basisVerdict(rows, state.bars.length ? state.bars : [state.developing]) !== 'same') return state
  // ⭐ ...and the other order: a SAVED copy landing after the lake (2026-11-18: the open's lake load
  // waits for the cache read at most HYDRATE_WAIT_MS, prefetch _lakeLoad). The lake's rows carry no
  // stamp, so the saved copy's own stamp proves nothing about them: it joins them only when its rows
  // prove the lake's basis over the bars they share. On another basis (a split between the two), or
  // with no bar in common (they could straddle a hole), the saved copy REPLACES the lake's rows: it is
  // the server's earlier answer, and the lake re-joins whatever the next answer proves (network
  // _noteAnswered: the whole depth in one join).
  //  - ONLY over rows that are the LAKE'S ALONE (`lakeOnly`, review of #1884): a lake that joined an
  //    earlier mem / IDB / pack copy holds that copy's stamped rows too, and the old rules decide.
  //  - A universe-PACK seed (a few hundred newest rows, a warm) never replaces the lake's depth: one
  //    its rows do not prove is refused, and the server's answer decides.
  //  - The replace keeps what the stream added (push / final rows and a live forming bar: the server's
  //    current basis, exactly what a saved copy meets on an entry with no lake) and the depth floor.
  if (!_bulk(source) && !state.restSeen && state.lakeOnly && !p.history) {
    const held = state.bars.length ? state.bars : (state.developing ? [state.developing] : [])
    if (held.length && basisVerdict(rows, held) !== 'same') {
      if (source === 'pack') return state
      const live = state.bars.filter((b) => b.src === 'push' || b.src === 'final' || b.src === 'tick')
      const dev = state.developing && state.developing.src !== DEV_SRC.LOCAL && state.developing.src !== DEV_SRC.SERVER
        ? state.developing : null
      const fresh = Object.freeze({ ...initialState(state.key, ctx), baseRev: state.baseRev + 1, devRev: state.devRev + 1,
        gen: state.gen, depthFloor: state.depthFloor, invalidatedFor: 'lake_basis',
        bars: live.length ? Object.freeze(live) : EMPTY_BARS, developing: dev })
      return _applyLocal(fresh, action, ctx, source)
    }
  }

  // ⭐ THE PERSISTED DEEP-HISTORY SEGMENT (persist.js `@hist`: scroll-back windows a reload kept).
  // It only PREPENDS — rows strictly older than everything held — and only when it reaches the
  // held oldest bar (historyReachesTail: a gap is never drawn as contiguous; persist cut it at
  // its newest interior hole) on the SAME basis: stamped (adj_basis / history_rev / cache_key,
  // refused above when another; a history_rev that is not EXACTLY the one held is another
  // history) or, unstamped, proven by `basisVerdict` over its overlap with the held rows.
  if (p.history) {
    const held = state.bars.length ? state.bars : (state.developing ? [state.developing] : [])
    if (!held.length || !historyReachesTail(rows, held)) return state
    if (hist != null && state.historyRev != null && hist !== state.historyRev) return state
    if (!heldBasisProof(held)) return state
    const older = rows.filter((r) => r.t < held[0].t)
    if (!older.length) return state
    const bars = mergeRows(state, older)
    if (bars === state.bars) return state
    return finalize(state, { bars, depthFloor: Math.max(state.depthFloor || 0, bars.length) }, ctx)
  }

  // S8 PROVENANCE: a persisted copy (persist.js) may carry the seals it held. They are
  // restored only before any server answer, only with the row-series identity and history
  // they were proven under (cache_key + history_rev; a mismatch was refused above), and
  // persist.js has already cut every span whose stored rows are not identical to the rows
  // the store sealed. A restored span means what a server span means: its rows are final,
  // absences inside it are the server's, and the next request can be a since= delta.
  const seals = !state.restSeen && !olderCopy && Array.isArray(p.sealed_spans) && ck != null && hist != null
    ? p.sealed_spans : null
  let spans = state.sealedSpans
  if (seals) {
    // (`aged`: cut where the copy begins, as `_supersededFrom` cuts them in the other order)
    for (const sp of seals) if (Array.isArray(sp) && !(aged && Number(sp[0]) >= state.deviceFrom)) spans = addSpan(spans, Number(sp[0]), aged ? Math.min(Number(sp[1]), state.deviceFrom) : Number(sp[1]))
    const sealedSt = { ...working, sealedSpans: spans }
    for (const r of rows) if (_inSpans(sealedSt, r.t)) { r.src = 'rest'; r._sealed = true }
  }

  if (state.restSeen || olderCopy) {
    // ⛔⛔ RULE 2 (2026-12-26, extBand.js) ...BUT NEVER A REGULAR-HOURS DEVICE COPY'S ROWS BELOW AN EXTENDED ANSWER. Its rows
    // older than the answer would be the only rows of their days, and the lake joins only rows older than the oldest held:
    // added here, the extended chart drew those days without their pre- and post-market bars (after its paint, too). The
    // depth below an extended answer comes only from sources holding both sessions (the lake, the server's windows, an
    // x-slot copy). A regular-hours chart's entry answered in the regular session still takes it (its view draws only
    // those rows), and is marked not whole (below).
    if (state.restSeen && source === 'device' && p.eth !== true && state.extAnswered === true && sharedSessionKey(state.key)) return state
    // A server answer (or a newer copy) is held: a local copy only adds DEEPER history, and
    // only on the held basis (stamped, or proven over its overlap with the held rows).
    const held = state.bars.length ? state.bars : (state.developing ? [state.developing] : [])
    if (state.restSeen && held.length && !heldBasisProof(held)) return state
    const first = Math.min(state.restFrom ?? Infinity, state.bars[0]?.t ?? Infinity, state.developing?.t ?? Infinity)
    rows = rows.filter((r) => r.t < first)
    if (!rows.length) return state
    // ⭐ PROVEN ROWS CARRY THEIR PROOF (2026-11-19). Every row kept here is OLDER than the answer, so
    // the next full answer of the same series shares no bar with them: unstamped, `basisVerdict` read
    // 'unknown' and that answer dropped them all (applyRest), the chart shrinking to the answer's
    // window until the lake joined again. Proven on the held basis just above, they now say so; a
    // full answer on another adj_basis still resets them ('changed').
    if (state.restSeen && state.adjBasis != null) rows = rows.map((r) => (r.ab != null ? r : freezeBar({ ...r, ab: state.adjBasis })))
    return finalize(state, { bars: mergeRows(state, rows), ...(_regularCopy(state, p, source) ? { extWhole: false } : null) }, ctx)
  }
  // (`withoutFileAlone`: first, so that such a candle neither stays nor speaks against the copy)
  const word = source === 'device' && p.eth === true && joinProven
  // (persist says it, `own_span`: of a copy of both sessions, and of one of regular hours, each behind its switch)
  const span = source === 'device' && joinProven && p.own_span === true ? ownSpanOf(rows[0].t, p.through, p.built_at) : null
  const rth = source === 'device' ? p.eth !== true && isIntradayTf(state.tf) : state.deviceRth === true
  if (span && namesNoAnswer(state)) {
    const held = withoutFileAlone(working.bars, rows, span, working, rth)
    if (held !== working.bars) working = { ...working, bars: Object.freeze(held) }
  } else if (!_bulk(source) && state.deviceRows && state.deviceUntil != null && (aged || (rev == null && ck == null && hist == null && ab == null))) {
    // ...and the file's rows that land on the copy, from the disk or once more from memory as the chart subscribes, bring nothing into its span:
    // no candle and no other values of one (a7263: with a running candle the copy is not joined again, and the answer changed them back).
    // `aged`: nor does a saved answer that is older than the copy
    // (the device mark first, `dv`: a bucket the file holds as well is not the device's alone, whatever becomes of the file's row)
    if (rth && sharedSessionKey(state.key)) working = { ...working, bars: _heldNotDeviceAlone(working.bars, rows) }
    rows = rows.filter((b) => !(b.t >= state.deviceFrom && bucketEnd(b.t, working) <= state.deviceUntil && (!rth || isRthBar(b.t))))
    if (!rows.length) return working.bars === state.bars ? state : finalize(state, { bars: Object.freeze(working.bars) }, ctx)
  }
  // (before the copy takes the place of what it covers, below: judged on what was held)
  const known = word && p.gaps_known === true && finite(state.localHoleFrom) && _stretchKnown(working, rows)
  // No server answer yet: the local copy is the best we have. Its last row is the forming
  // bucket when the clock says that bucket has not ended...
  // ⛔ ...OR WHEN THE DEVICE SAYS SO (review of #2537, M1). A device copy's last row may be the bucket in progress
  // relative to the newest minute the DEVICE applied (deviceStore/live.js), and names it (`forming_t`, persist.js).
  // Read just after that bucket's end, before the frame of its last minute has landed, the clock alone filed it as a
  // CLOSED bar one minute short, and the server's answer then changed the candle. Named, it is the developing bar.
  // (Only a device copy carries the marker: no other copy's payload is read for it.)
  // ⛔ (2026-12-17, PACK_RECONCILE_ABSENT) THE DEVICE MOVING ITS OWN COPY FORWARD REPLACES IT OVER THE NEW COPY'S SPAN, never a
  // union. The device store replaces a slot whole (a new build, or a delta's `replace` window), so a bar the vendor lacks,
  // dropped from the worker's store and so from the next build, is gone from the device; merged here, the entry kept it from
  // the earlier copy (a held row no incoming row matches is kept) and the chart went on drawing it. Inside the new copy's
  // first..last row, a held row it lacks goes, unless it is this page's live row (a push, a final, a tick) or the server's.
  // Older and newer held rows (a lake's depth, the live tail) stay; the merge below judges the rest as ever.
  // ⛔ ONLY THE SESSION THE COPY CARRIES: a regular-hours copy (no `eth`) says nothing of the pre- and post-market rows an
  // extended-hours copy put on the same key (store.deviceExtHours), so on an intraday key it drops regular-session rows only.
  if (source === 'device' && state.deviceRows && !superseded && working.bars.length) {
    const lo = rows[0].t, hi = rows[rows.length - 1].t
    const has = new Set()
    for (const r of rows) has.add(r.t)
    const covers = p.eth === true || !isIntradayTf(state.tf) ? () => true : (t) => isRthBar(t)
    const keep = (b) => b.t < lo || b.t > hi || has.has(b.t) || !covers(b.t)
      || b.src === 'push' || b.src === 'final' || b.src === 'tick' || b.src === 'rest'
    if (!working.bars.every(keep)) {
      const kept = working.bars.filter(keep)
      working = { ...working, bars: kept.length ? Object.freeze(kept) : EMPTY_BARS }
    }
  }
  const nowSec = Math.floor((ctx.nowMs ?? Date.now()) / 1000)
  let devIn = null
  const lastRow = rows[rows.length - 1]
  const namedForming = source === 'device' && numOrNull(p.forming_t) === lastRow.t
  if (!lastRow._sealed && (namedForming || bucketEnd(lastRow.t, working) > nowSec)) { devIn = lastRow; rows = rows.slice(0, -1) }
  // (a device copy: a closed row the stream or a tick left behind yields to the copy's closed row of its bucket)
  if (source === 'device') working = _withoutLiveBehind(working, rows, numOrNull(p.through))
  // ...and the same the other way (review R2-F1, the COMMON order: the device copy lands first, the lake decodes later): a
  // held device row whose bucket another copy also holds is no longer the device's alone, whichever row the merge keeps
  // (`_wins` keeps the device's regular-session row over the lake's). Else a thin name's real no-ETH lake day inside the
  // device's span read as a band day, and the first extended answer cut it with all the lake's depth below it.
  // ⛔ (review R3, Q6) ONLY HERE, where the copy is ACCEPTED into the union: a copy refused above (another basis) returns the
  // same entry, its marks untouched, so the band it still holds is cut by the extended answer as before.
  if (!extra.dv && working.bars.length && sharedSessionKey(state.key)) {
    const held = _heldNotDeviceAlone(working.bars, rows)
    if (held !== working.bars) working = { ...working, bars: Object.freeze(held) }
  }
  let bars = mergeRows(working, rows)
  if (spans !== state.sealedSpans) {
    // Absences inside a restored span are the server's: drop earlier local-only rows there.
    for (const sp of spans) bars = mergeRows({ ...working, bars, sealedSpans: spans }, [], sp)
  }
  let dev = state.developing
  // ⛔ THE DEVICE'S NEWER COPY SUPERSEDES ITS OWN EARLIER FORMING BAR (review of #2537, M1: the other half of the roll).
  // A device copy lands only on an entry whose developing bar is none, a live one, or the device's own (a LOCAL bar:
  // persist _joinRefused refuses any other, and refreshDevice dispatches only a NEWER copy). The newer copy says what
  // that bucket is now: a closed row (above), the forming row (`devIn`), or nothing it vouches for any more (today's
  // forming D after the close, live.js). Kept, the older forming bar was closed or settled INTO the rows, where its
  // rank ties the copy's and it is merged last, so it REPLACED the complete bucket the newer copy had just brought (a
  // copy warmed at 10:02 and shown at 10:07 painted its 10:00 bar as it was at 10:02). A live bar is not the device's and
  // is never dropped here: a push re-sources the bar it touches (PUSH), and a TICK keeps it LOCAL but marks it `ticked`
  // (applyTick), a live observation, the same distinction applyRest makes (review of #2549, P2-L1).
  if (source === 'device' && dev && dev.src === DEV_SRC.LOCAL && !dev.ticked) dev = null
  // ⛔ (2026-12-21, review of #5761) ...AND A PUSHED BAR THE STREAM LEFT BEHIND YIELDS TO THE DEVICE'S ROW OF ITS BUCKET
  // (`_pushedBehind`). A row ahead of the selection rides the stream for a while and then leaves it; its last pushed bar
  // stayed the entry's forming bar, and nothing judged its age again. The device's newer forming row of that bucket was
  // discarded for it (a 60m bar could paint most of an hour old), and past the roll it was closed INTO the rows with its
  // millisecond `rev`, where it beat the device's complete row of the bucket (`_wins`: the copy's rows carry none): the
  // chart drew a closed bar built from part of its bucket. A pushed bar written at or after the moment the copy is
  // complete to is still the newer word and stays, as ever.
  else if (source === 'device' && dev && dev.src === DEV_SRC.PUSH && _pushedBehind(dev, p, rows, devIn)) dev = null
  // ⛔ (2026-12-21, review of #5697: store.deviceFormingUnderTick FT8) ...AND A TICK-OPENED BAR OF A BUCKET THIS COPY HOLDS
  // CLOSED GOES TOO. It is flat at the first price this page happened to see (provisional, I6: nothing of it locks), and
  // the device says its bucket ended, with every minute of it. Kept, it was settled INTO the rows below, where a tick
  // row outranks a copy's (`_wins`), and the flat bar REPLACED the device's complete candle. (A pushed bar is the
  // server's own frame: not judged by this rule.)
  // ⛔ (2026-12-31, the study of the open: store.deviceTickedAgain) ...AND SO DOES AN OLDER COPY'S OWN RUNNING BAR THAT A TICK MOVED. A chart
  // left before its server answered keeps it (LOCAL, `ticked`); minutes later the device's newer copy holds that bucket closed. Kept, it was
  // settled into the rows as a tick row, over the device's whole candle: a candle drawn as it stood at the first visit, until the answer.
  else if (source === 'device' && dev && (dev.provisional || dev.src === DEV_SRC.TICK || dev.src === DEV_SRC.LOCAL) && _closedAt(rows, dev.t)) dev = null
  let st = { ...working, bars, sealedSpans: spans }
  let devMerged = false   // (the device's forming row joined a tick-opened bar of its bucket, below)
  if (devIn && (!dev || devIn.t > dev.t)) {
    if (dev) { ({ bars } = closeDeveloping(st, bars)); st = { ...st, bars } }
    dev = fromChartDev(mergePushBar(null, toChartBar(devIn, state.sym), { sym: state.sym, signed: seriesIsSigned(state.sym) }).bar, devIn.rev, DEV_SRC.LOCAL)
    // When the copy was READ (the cache record's savedAt, unix s): what a server answer must be
    // verified through to replace its extremes (applyRest, restored forming bar).
    const seenMs = numOrNull(p.saved_at ?? p.savedAt)
    if (seenMs != null) dev = Object.freeze({ ...dev, seenAt: Math.floor(seenMs / 1000) })
  } else if (source === 'device' && devIn && dev && devIn.t === dev.t && (dev.provisional || dev.src === DEV_SRC.TICK || dev.src === DEV_SRC.LOCAL)) {
    // ⛔ (2026-12-21, review of #5697: store.deviceFormingUnderTick) THE DEVICE'S FORMING ROW IS NEVER LOST TO A FLAT TICK
    // BAR OF ITS OWN BUCKET. A bar a TICK opened is flat at the first price this page happened to see (lib/liveBarMerge
    // `provisionalOpen`, I6: none of its O/H/L may lock), and since #5697 a device copy seeds beneath one that stands alone
    // (`liveOnly` above). Kept as it was, the copy's own row of that bucket (the open, the high and the low so far, the
    // server's minutes) was dropped here, the first frame drew a flat candle after the device's rows, and the server's
    // answer then filled it in. The bar is the device's row extended by what the ticks showed: its open and volume, the
    // union of the extremes, the live close. Exactly what the other order leaves (the copy first, the tick folded into
    // its bar: applyTick), so it is the device's own forming bar, `ticked`. A PUSHED bar (the server's bucket to date,
    // authoritative as a whole) is not a tick's: this rule never touches it.
    // (2026-12-31) An older copy's running bar that a tick moved (LOCAL, `ticked`: see above) joins the same way. Its close is only as new as
    // that tick: where it traded before this copy's last minute, the copy's close is the newer word. The extremes it painted stand (S4, applyRest).
    const row = mergePushBar(null, toChartBar(devIn, state.sym), { sym: state.sym, signed: seriesIsSigned(state.sym) }).bar
    const tickedAt = _tickedAt.get(dev), passed = dev.src === DEV_SRC.LOCAL && tickedAt < numOrNull(p.through)
    devMerged = true
    dev = fromChartDev({ ...row, high: Math.max(row.high, dev.h), low: Math.min(row.low, dev.l), close: passed ? row.close : dev.c,
      volume: Math.max(_vol(row.volume), _vol(dev.v)) }, devIn.rev, DEV_SRC.LOCAL, true)
    if (tickedAt != null) _tickedAt.set(dev, tickedAt)
  }
  ;({ bars, developing: dev } = settleDeveloping(st, bars, dev))
  // An interior HOLE in the copy (barsIDB `_intradayGapStart`, reported by persist as
  // `repair_from` = the bar before it) that no restored seal explains (a sealed absence is the
  // server's): remembered, so finalize's rule asks for a full read when a delta could not reach it.
  const holeIn = aged && numOrNull(p.repair_from) >= state.deviceFrom ? null : numOrNull(p.repair_from)   // (`aged`: of its rows in the span none came in)
  // (`_stretchKnown`: a stretch the device's copy of both sessions fills, or knows to be empty, is no hole)
  const localHoleFrom = known ? null : (holeIn != null && !_absenceSealed(spans, bars, holeIn))
    ? Math.min(state.localHoleFrom ?? Infinity, holeIn) : state.localHoleFrom
  // ⭐ (2026-12-29) `deviceDayOk`: the build's word that this D copy is the server's whole daily though its last day is missing
  // (persist `day_ok`; status.deviceDayProvenOf). ⛔ It speaks for the device's rows alone: not of an entry whose newest row is
  // another copy's (a saved one may end on a day the server has dropped since), and any other local copy that lands takes
  // it away; the device's next copy says it again. The field is only on an entry that was ever named.
  // (`aged`: what landed lies below the copy, and its newest row is still the entry's: so is its word)
  const dayOk = source === 'device' && !dev && bars.length > 0 && bars[bars.length - 1].t === lastRow.t && typeof p.day_ok === 'string' ? p.day_ok
    : aged && bars.length > 0 && bars[bars.length - 1] === state.bars[state.bars.length - 1] ? state.deviceDayOk ?? null : null
  // A persisted contract (hydrate ∘ persist = base, S8) restores its claims.
  const C = numOrNull(p.complete_through ?? p.completeThrough)
  return finalize(state, {
    grid: working.grid, bars, developing: dev,
    completeThrough: _maxOrKeep(state.completeThrough, C),
    restFrom: C != null ? (state.restFrom ?? (bars[0]?.t ?? null)) : state.restFrom,
    // (review of #3448) a restored copy's own marker (persist meta `serverFrom`; a lake / device copy names none: unchanged)
    serverFrom: finite(numOrNull(p.server_from)) ? Math.min(state.serverFrom ?? Infinity, numOrNull(p.server_from)) : state.serverFrom,
    fullFrom: state.fullFrom ?? numOrNull(p.full_from),                 // (a copy saved before its stretch was asked for)
    // ⭐ (2026-12-09) a restored copy's whole-series mark (persist meta `wholeFrom`), where no server answer of this page
    // judged the series yet; a lake, device or older copy names none: unchanged
    // ⭐ (2026-12-09, FIX 2) ...AND A DEVICE COPY'S (the pack's `series_from`, the server's same statement): only on a seed or a
    // join whose shared rows prove one basis (`joinProven`) leaving no interior hole (`localHoleFrom`): a deeper saved copy
    // joined so is the same series, continuous to the device's rows. Otherwise the device's mark drops (the held one stays).
    wholeFrom: state.restSeen || !finite(numOrNull(p.whole_from)) ? state.wholeFrom
      : source !== 'device' || (joinProven && localHoleFrom == null) ? numOrNull(p.whole_from)
        : state.wholeFrom,
    verifiedThrough: _maxOrKeep(state.verifiedThrough, numOrNull(p.verified_through ?? p.verifiedThrough)),
    // (review of #4348 F3) a local copy's proof has no landing time here: one that raises the held proof leaves none
    verifiedAt: numOrNull(p.verified_through ?? p.verifiedThrough) > (state.verifiedThrough ?? -Infinity) ? null : state.verifiedAt,
    seriesRev: rev != null ? Math.max(rev, state.seriesRev ?? -Infinity) : state.seriesRev,
    historyRev: hist ?? state.historyRev,
    // ⭐ (review of #3438, E2) the epoch the copy's history_rev was in, persisted with it (an optional meta field: a copy
    // written before it reads null, as an older server's answer does), so a restored copy keeps its riseClaim
    // (a copy naming no epoch keeps the held one only for the very rev it was held at: an epoch never outlives its rev)
    historyEpoch: hist == null ? state.historyEpoch
      : (p.history_epoch != null || p.historyEpoch != null) ? numOrNull(p.history_epoch ?? p.historyEpoch)
        : (hist === state.historyRev ? state.historyEpoch : null),
    cacheKey: ck ?? state.cacheKey,
    adjBasis: ab ?? state.adjBasis,
    sealedSpans: spans,
    localHoleFrom,
    // ⛔ (2026-12-10) ...and what lies between the copy's newest bar and the candle the live feed was already forming (the
    // feed first, the copy after it): the other order is finalize's
    // (a tick-opened bar the device's forming row joined, `devMerged`, was the live feed's candle: judged as before)
    ...(!state.restSeen && dev && ((dev.src !== DEV_SRC.SERVER && dev.src !== DEV_SRC.LOCAL) || devMerged) && bars.length
      ? _gapsUnder({ ...working, verifiedThrough: _maxOrKeep(state.verifiedThrough, numOrNull(p.verified_through ?? p.verifiedThrough)) }, bars, dev.t) : {}),
    // Restored seals make a since= delta sound (deltaFrom starts after the newest seal).
    ...(spans !== state.sealedSpans ? { needsFull: false } : {}),
    source,
    // ⭐ THE ENTRY HOLDS A DEVICE COPY'S ROWS (review of #2549, P2-M1): every device rule (prefetch: the extended-hours
    // rule, the stamp's freshness, the rolling bucket) keys on this, not on `source`, which the next copy to join (the
    // lake, a saved copy) rewrites while the device's rows stay. Carried by every later action (finalize spreads the
    // state); gone with the rows: a saved copy that REPLACES them starts from initialState, an invalidate clears it,
    // an evicted key comes back as a new entry. Only a device copy sets it: never reached with the store off.
    // `deviceThrough`: the copy's stamp (persist: the newest minute the device applied), what the first answer may keep of
    // the device's rows (applyRest, P4-L3). Set with the marker and gone with it.
    ...(source === 'device' ? { deviceRows: true, deviceThrough: numOrNull(p.through) } : {}),
    // (2027-01-02) ...and the span it speaks for (`ownSpanOf`; `deviceRth`: of its regular-session rows alone; read only while the entry holds
    // device rows). Only on an entry that ever had one
    ...(span || (source === 'device' && state.deviceUntil != null) ? { deviceFrom: span?.from ?? null, deviceUntil: span?.until ?? null, deviceRth: span ? rth : null } : {}),
    ...(dayOk != null || state.deviceDayOk != null ? { deviceDayOk: dayOk } : {}),
    // (extBand.js) a regular-hours copy's rows on a key both sessions share: the entry may hold a band (rule 1 looks);
    // ⛔ (review of #6538, F1) a saved copy restored WHOLE (persist decodeEntry `ext_whole`) says so, so a since= delta
    // (no full answer judges it) keeps the mark and the next save writes it: the decode does not look again every load
    ..._extWholeOf(state, p, source),
    // ⭐ `deviceExt` (2026-12-10): the device's rows hold BOTH sessions (an extended-hours pack's, persist `eth`), so an
    // extended view may draw them (prefetch.deviceRefusalOf). ⛔ Only of a seed, or of a join its shared rows prove leaving
    // no hole; a regular-session copy on the entry, before or after it, takes the mark away: its older rows lack the
    // pre- and post-market the server's answer would add.
    ...(source === 'device' && (p.eth === true || state.deviceExt) ? {
      deviceExt: p.eth === true && joinProven && localHoleFrom == null && (state.deviceRows !== true || state.deviceExt === true),
    } : {}),
  }, ctx)
}

// ── push frames ──────────────────────────────────────────────────────────────

/** Accept a raw /api/stream/bars frame ({sym, tf, bar:{t ms,…}, rev, final, t_s, cache_key…})
 *  or a flat {t, o, h, l, c, v, rev, final, trade_ts}. */
function normFrame(ev, state) {
  if (!ev || typeof ev !== 'object') return null
  const bar = ev.bar && typeof ev.bar === 'object' ? ev.bar : ev
  const t = ev.t_s ?? bar.t ?? bar.time
  const b = toBar({ ...bar, t }, state.tf, {})
  if (!b) return null
  const tradeTs = numOrNull(bar.trade_ts ?? ev.trade_ts ?? bar.tradeTs)
  return {
    ...b,
    rev: numOrNull(ev.rev ?? bar.rev),
    priceRev: numOrNull(ev.priceRev),       // (a day's fold: what of `rev` the candle takes, liveFeed foldMinute)
    final: !!(ev.final ?? bar.final),
    rpc: bar.rest_post_close === true,      // (see `_wins`)
    tradeTs: tradeTs != null ? (tradeTs > 1e11 ? tradeTs : tradeTs * 1000) : null,   // ms
  }
}

/** (applyPush) the seconds a final's bucket must have ended before its key's subscription began to be a replay */
export const REPLAY_LAG_SEC = 45
function _replayed(action, f, state) {
  const since = action?.since
  return Number.isFinite(since) && bucketEnd(f.t, state) <= Math.floor(since / 1000) - REPLAY_LAG_SEC
}
/** The held closed row at `t` is a server row (binary search over the ascending bars). */
function _restRowAt(state, t) {
  const b = state.bars
  let lo = 0, hi = b.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (b[mid].t === t) return b[mid].src === 'rest'
    if (b[mid].t < t) lo = mid + 1; else hi = mid - 1
  }
  return false
}
function applyPush(state, action, ctx, isFinal) {
  const ev = action.event ?? action.payload
  if (isForeign(state, ev)) return state
  if (ev?.grid && state.grid && ev.grid !== state.grid) return state
  const f = normFrame(ev, state)
  if (!f) return state
  // A bar's `t` is its bucket start; a frame off the grid is malformed (folding is the
  // ingest's job for stored rows — a live frame is never re-keyed).
  if (!isDateTf(state.tf) && bucketOf(f.t, state) !== f.t) return state
  if (_offSession(state, f.t)) return state            // no live bucket outside the session (see `_offSession`)
  // I4 by trade time, in unix: the newest trade must lie inside the frame's own bucket.
  if (f.tradeTs != null) {
    const ts = Math.floor(f.tradeTs / 1000)
    if (ts < f.t || ts >= bucketEnd(f.t, state)) return state
  }
  const final = isFinal || f.final
  const sym = state.sym
  let bars = state.bars
  let dev = state.developing
  const last = bars.length ? bars[bars.length - 1] : null
  // ⭐ THE MINUTE FEED'S FINAL CLOSES THE BAR THE SERVER CALLED FORMING (review of #2639, M1). `newestForming` is the
  // route's `newest_bar_is_forming` kept with the bar it describes (_formingOf), and the chart's runs read it for the
  // newest row (adapter.newestBarIsFormingOf: Pine's barstate.isconfirmed). A copy the minute feed keeps current
  // (data/barStore/minuteFeed.js) has that bar closed by the feed and then stays the newest row for most of a minute:
  // left as it was, a closed newest bar was handed to the runs as forming.
  // ⛔ ONLY FOR THE FEED'S OWN FINAL (`action.fromFeed`, round 2 of that review). A STREAM final on a chart's own key
  // leaves the flag exactly as it always was: there the stale "forming" lasts until the stream opens the next bucket
  // (a heartbeat on a liquid name), while "confirmed" would last until the next trade on a thin one, releasing the
  // values Pine holds back on a forming bar. With the feed's switch off no member's chart may change.
  const nf = state.newestForming
  const closed = final && action.fromFeed === true && nf && nf.forming === true && nf.t === f.t
    ? { newestForming: Object.freeze({ t: f.t, forming: false }) } : null

  // A frame for a bucket at or before the newest closed row, or before the developing
  // bar: never the developing candle (I4) — it competes as a CLOSED row (rev order; never
  // inside the sealed region).
  if ((last && f.t <= last.t) || (dev && f.t < dev.t)) {
    if (_inSpans(state, f.t)) return closed ? finalize(state, closed, ctx) : state
    // ⛔ (2026-12-11, the market-hours sweep: 45 switches saw a closed bucket of today change volume after the first paint,
    // some DOWN, NDSN_5 1257 -> 1060 -> 1257 within one switch) A REPLAYED FINAL NEVER REPLACES A SERVER ROW. A final of a
    // bucket that ended REPLAY_LAG_SEC or more before this key's subscription began (`action.since`, liveFeed) is not that
    // bucket's close: it is the stream's connect-time snapshot or post-seed re-offer, built from the vendor's aggregate,
    // while /api/bars carries the live AM sum the session shows consistently (late prints arrive with the nightly settle).
    // It still fills a row nobody holds, or one only a local copy holds. A frame with no `since` behaves exactly as before.
    if (_replayed(action, f, state) && _restRowAt(state, f.t)) return closed ? finalize(state, closed, ctx) : state
    const row = { t: f.t, o: f.o, h: f.h, l: f.l, c: f.c, v: f.v, rev: f.rev, fin: final, src: final ? 'final' : 'push' }
    if (final && f.rpc) row._rpc = true
    return finalize(state, { bars: mergeRows(state, [row]), ...closed }, ctx)
  }

  let st = state
  if (dev && f.t > dev.t) { ({ bars, developing: dev } = closeDeveloping(st, bars)); st = { ...st, bars } }

  const inc = { time: f.t, open: f.o, high: f.h, low: f.l, close: f.c, volume: f.v }
  if (dev && f.t === dev.t) {
    // the candle held is an answer's, written after this frame and still behind it: the stream's goes on from here, on its own revs
    const ahead = !final && dev.src === DEV_SRC.SERVER && _answerBehind(state, dev, f, state.verifiedThrough)
    if (!ahead && !dev.provisional && !dev.ticked && dev.src !== DEV_SRC.TICK && f.rev != null && dev.rev != null && f.rev <= dev.rev) {
      if (!final) return state
      // An older FINAL still CLOSES the bucket (the feed moved on); its values compete with
      // the newer observation we hold as closed rows, by rev.
      const row = { t: f.t, o: f.o, h: f.h, l: f.l, c: f.c, v: f.v, rev: f.rev, fin: true, src: 'final' }
      const shut = closeDeveloping(st, bars)
      return finalize(state, { bars: mergeRows({ ...st, bars: shut.bars }, [row]), developing: null, ...closed }, ctx)
    }
    const m = mergePushBar(toChartBar(dev, sym), inc, { sym, final, tradeTs: f.tradeTs, signed: seriesIsSigned(sym) })
    if (m.kind !== 'update') return state
    const rev = ahead ? f.rev : Math.max(revOf(dev.rev), revOf(f.priceRev ?? f.rev))
    if (final) {
      const b = m.bar
      const row = { t: f.t, o: b.open, h: b.high, l: b.low, c: b.close, v: _vol(b.volume), rev: finite(rev) ? rev : null, fin: true, src: 'final' }
      return finalize(state, { bars: mergeRows({ ...st, bars }, [row]), developing: null, ...closed }, ctx)
    }
    dev = fromChartDev(m.bar, rev, DEV_SRC.PUSH)
    return finalize(state, { bars, developing: dev }, ctx)
  }
  // A new (later) bucket.
  if (final) {
    const row = { t: f.t, o: f.o, h: f.h, l: f.l, c: f.c, v: f.v, rev: f.rev, fin: true, src: 'final' }
    return finalize(state, { bars: mergeRows({ ...st, bars }, [row]), developing: null }, ctx)
  }
  const m = mergePushBar(null, inc, { sym, tradeTs: f.tradeTs, signed: seriesIsSigned(sym) })
  if (m.kind !== 'new') return state
  return finalize(state, { bars, developing: fromChartDev(m.bar, f.rev, DEV_SRC.PUSH) }, ctx)
}

// ── tick fallback ────────────────────────────────────────────────────────────

/**
 * ⭐ WOULD THIS TICK APPLY? — the one admission rule of the tick fallback (applyTick below and
 * liveFeed's source arbitration both read it, so a print the reducer refuses can never hold a
 * bucket or keep a source "live"). Sanity against THIS key's own closes, a finite bucket, never a
 * closed / sealed bucket, never earlier than the developing one. Pure. Returns
 * {price, ts (unix s), t (bucket)} or null.
 */
export function tickAdmission(state, ev) {
  if (!state || !ev) return null
  const price = Number(ev.price ?? ev.p ?? ev.c)
  let ts = numOrNull(ev.ts ?? ev.t ?? ev.time)
  if (!finite(price) || ts == null) return null
  if (ts > 1e11) ts = Math.floor(ts / 1000)
  const bars = state.bars || []
  const last = bars.length ? bars[bars.length - 1] : null
  const dev = state.developing
  // Baselines of THIS key's symbol only (a store never holds another symbol's closes).
  const ref = dev || last
  const sane = isSaneLivePriceFor(state.sym, price, {
    lastBar: ref ? { close: ref.c } : null, lastBarSym: state.sym,
    serverClose: last ? last.c : null, serverCloseSym: state.sym,
  })
  if (!sane) return null
  const t = bucketOf(ts, state)
  if (!finite(t)) return null
  if ((last && t <= last.t) || (dev && t < dev.t)) return null
  if (_offSession(state, t)) return null
  return { price, ts, t }
}

// ⭐ (2026-12-10) THE EXTENDED-SESSION RULE, AT THE LIVE DOORS TOO. A stored row outside a stock's extended session is
// dropped at ingest (`clampToExtendedSession`, below); a LIVE price was not judged, because until overnight trading
// began (2026-12-06) none arrived there. Since then the quote feed carries prints from 20:00 to 04:00 ET, and each
// opened a developing bucket: a flat candle with no volume at the current minute, drawn after the 19:55 bar on every
// intraday chart at night (seen 2026-12-09 23:05 ET). A tick or a push frame whose bucket lies outside the session
// opens nothing. The overnight session has its own series, drawn in the 24-hour view from real bars
// (components/chart/useOvernightBars.js). D/W/M and a name with no session (a pair, a future) are not judged.
function _offSession(state, t) {
  return !isDateTf(state.tf) && typeof t === 'number' && sessionClampApplies(state.sym) && !inExtendedSession(t)
}

/** A running bar a tick opened or moved -> when that tick traded (unix s). Beside the bar, so no bar that is saved or compared changes. */
const _tickedAt = new WeakMap()
function applyTick(state, action, ctx) {
  // S6: the fallback runs only while the push stream is NOT delivering.
  if (ctx.streamLive) return state
  const ev = action.event ?? action.payload ?? {}
  if (isForeign(state, ev)) return state
  const adm = tickAdmission(state, ev)
  if (!adm) return state
  const { price, t } = adm
  const bars = state.bars
  let dev = state.developing
  // D/W/M (P3-S2b): the live DAY-volume source rides on the tick (liveFeed.periodTickVolume —
  // the one owner); the period bar's volume only ever rises from it.
  const tickV = isDateTf(state.tf) ? numOrNull(ev.v) : null
  if (dev && t === dev.t) {
    const r = foldPrice(toChartBar(dev, state.sym), price, null, state.tf)
    if (r.kind !== 'update') return state
    if (tickV != null && tickV > (Number(r.bar.volume) || 0)) r.bar = { ...r.bar, volume: tickV }
    const nd = fromChartDev(r.bar, dev.rev, dev.src, true)
    if (_sameDev(nd, dev)) { _tickedAt.set(dev, adm.ts); return state }
    _tickedAt.set(nd, adm.ts)
    return finalize(state, { developing: nd }, ctx)
  }
  let st = state, nb = bars
  if (dev) { ({ bars: nb } = closeDeveloping(st, nb)); st = { ...st, bars: nb } }
  const po = provisionalOpen(t, price)
  if (tickV != null) po.volume = tickV
  const opened = fromChartDev(po, null, DEV_SRC.TICK)
  _tickedAt.set(opened, adm.ts)
  return finalize(state, { bars: nb, developing: opened }, ctx)
}

function _sameDev(a, b) {
  return a.t === b.t && a.o === b.o && a.h === b.h && a.l === b.l && a.c === b.c && a.v === b.v
}

// ── scroll-back / invalidate / error ─────────────────────────────────────────

function applyScrollBack(state, action, ctx) {
  const p = action.payload || {}
  if (isForeign(state, p)) return state
  const ck = p.cache_key ?? null
  if (ck != null && state.cacheKey != null && ck !== state.cacheKey) return state
  if (staleReason(state, p, action)) return state
  const h = numOrNull(p.history_rev)
  const ab = _stampOf(p)
  if (ab != null && state.adjBasis != null && ab !== state.adjBasis) {
    // Deeper history on ANOTHER price basis (P4): what we hold is on an old one — re-read it.
    return finalize(state, { needsFull: true, invalidatedFor: 'adj_basis', gen: state.gen + 1 }, ctx)
  }
  if (h != null && state.historyRev != null && h > state.historyRev) {
    // Deeper history from a NEWER history: the window we hold is stale — re-read it whole.
    if (state.pendingHistoryRev != null && h <= state.pendingHistoryRev) return state
    return finalize(state, {
      needsFull: true, invalidatedFor: 'history_rev',
      pendingHistoryRev: Math.max(h, revOf(state.pendingHistoryRev)), gen: state.gen + 1,
    }, ctx)
  }
  const first = Math.min(state.bars.length ? state.bars[0].t : Infinity, state.developing?.t ?? Infinity)
  const rows = ingestRows(p.bars, state, { rev: numOrNull(p.series_rev), fin: false, src: 'rest' })
    .filter((r) => r.t < first)
  if (!rows.length) return state
  const bars = mergeRows(state, rows)
  const restFrom = state.restFrom == null ? null : Math.min(state.restFrom, rows[0].t)
  // (review of #3448) only a SERVER window (`action.server`: network _joinServerWindow, a staged server window) lowers the
  // served marker; a lake window's rows were never the server's answer
  const serverFrom = action.server === true ? Math.min(state.serverFrom ?? Infinity, rows[0].t) : state.serverFrom
  return finalize(state, { bars, restFrom, serverFrom, depthFloor: Math.max(state.depthFloor || 0, bars.length) }, ctx)
}

/** Join `deeper` ({ bars, lake } | { json }: a lake load or a server window, network._stageDeep) onto the entry a held
 *  full answer just left, under the window joins' seam rules: the deeper rows must HOLD the entry's oldest bar (they meet
 *  the answer: never a hole, for a server window too, review of #3170) and agree on its close (prependOlder), else they
 *  are refused whole and the answer stands alone. */
function _joinDeeper(state, deeper, ctx) {
  const bars = deeper.json ? deeper.json.bars : deeper.bars
  if (!Array.isArray(bars) || !bars.length || !state.bars.length) return state
  const joinT = state.bars[0].t
  if (!bars.some((b) => normT(b.t ?? b.time, state.tf) === joinT)) return state
  if (prependOlder(state.bars, bars) === state.bars) return state
  return applyScrollBack(state, { payload: deeper.json ? deeper.json : { bars }, server: !!deeper.json }, ctx)
}

/** ⛔ (review of #3438, B1 / E1) The polls a STAGED rise waits before its next full read, by staged read (the last one
 *  repeats). Only a read whose window ANSWERED and joined counts toward the END (`_riseNeverShrinks`): an UNCLAIMED rise
 *  still uncovered after RISE_RETRY_POLLS.length + 1 such reads ends; a failed window only backs off. */
export const RISE_RETRY_POLLS = Object.freeze([1, 4, 16])

/**
 * ⛔⛔ (2026-11-30, XPO 60m 34,955 -> 8,271, ALX 1m 26,581 -> 13,326 ~3 s after a press) A RISEN HISTORY NEVER VISIBLY
 * SHRINKS A SHOWN CHART. A full answer whose history_rev rose (a REWRITE: not additive, the same cache_key / adj_basis)
 * resets the entry, and `out` (that reset plus any staged deeper window) can hold far fewer rows than `state` did: the
 * rows the server's window did not re-read (a deep history_changed_from, a window that failed, was refused or came back
 * short) vanished. With `older` = the held rows older than everything `out` carries and `floor` = riseKeepFloor
 * (history_changed_from when the claim speaks for this copy, else -Infinity):
 *   • COVERED (no held row from the floor on lies outside `out`), or a CLAIMED rise whose staged window the server says
 *     is EXHAUSTED (`window_complete === true`, bars_fetch: nothing older exists before the cutoff; a short length alone
 *     or an absent field proves nothing) — the held rows from the floor on it did not return are rows it no longer
 *     holds; review N1: never for an unclaimed rise, a delete at the head must not survive — the server-proven span
 *     lands — `out` plus the held rows strictly older than the floor (unchanged by definition) — under the new rev;
 *   • otherwise the rise is STAGED: the held frame stays (the held rows below the answer, the answer on top) under the
 *     OLD history_rev / epoch, so nothing is trusted as the new history with rows it never re-read; held seals over rows
 *     the new history did not re-read are dropped (a staged entry never marks such a row sealed), and `stagedRise`
 *     ({ rev, reads, tries, skip }) makes the next full read wait RISE_RETRY_POLLS polls (deltas merge on top meanwhile);
 *   • an UNCLAIMED rise ENDS (review E1) only on a read whose window ANSWERED and joined, after RISE_RETRY_POLLS.length
 *     such reads stayed uncovered, or at once when the network knows one window can never cover it (`action.riseEnd`:
 *     the held span is deeper than STAGE_DEEP_MAX_BARS rows). The answer and its window land under the new rev; the held
 *     rows older than the window stay, short window or full, on PROOF at the seam (an unproven seam stays staged): a
 *     short window says the server holds nothing older, never that the held rows are gone (2026-11-30, hl4); under a
 *     window the server says is COMPLETE, only the rows it once served (at or after restFrom) go (review of #3448, R1).
 *     Never the answer alone. A CLAIMED rise never ends uncovered: it stays staged (bounded by the backoff) until a window
 *     reaches its floor; one deeper than a window is PAGED there (network `_floorPager`);
 *   • a staged frame joins rows that MAY have changed only on PROOF at the seam (the held row at the oldest new bar,
 *     closes within BASIS_EPS: #3170, a 0.99 re-basing is never glued). Without it the held frame stays whole and only
 *     the answer's rows NEWER than the held newest row land on it (review B2: the tail never freezes), with (2026-12-18)
 *     its rows for buckets the held frame LACKS between two agreeing shared bars (`_holeRows`), never over a held row.
 * Intraday, non-window keys only (D/W/M and dated windows have no left window to re-read from: as before). Pure.
 */
function _riseNeverShrinks(state, action, out, joinedDeeper, ctx) {
  const p = action.payload || {}
  if (!state.bars.length || isDateTf(state.tf) || parseKey(state.key)?.window) return out
  if (isForeign(state, p) || staleReason(state, p, action)) return out
  const { ckChanged, histRose } = _identityChange(state, p)
  if (ckChanged || !histRose || additiveRise(state, p)) return out
  const first = Math.min(out.bars.length ? out.bars[0].t : Infinity, out.developing?.t ?? Infinity)
  const older = state.bars.filter((b) => b.t < first)
  if (!older.length) return out
  const floor = riseKeepFloor(state, p)
  const claimed = finite(floor)
  const gap = older.some((b) => b.t >= floor)
  const win = joinedDeeper ? action.deeper?.json : null
  // ⛔ (follow-up of #3438) EXHAUSTED ONLY ON THE SERVER'S WORD: `window_complete === true` (bars_fetch, the to= window's
  // signal: a final fill, nothing cut, fewer rows than asked). A short length alone is a window still filling, proven by
  // its count, or cut at a gap; an answer without the field (an older server) is not exhausted either
  const exhausted = !!win && win.window_complete === true
  const clip = (spans, lim) => (spans || []).filter((sp) => sp[0] < lim).map((sp) => Object.freeze([sp[0], Math.min(sp[1], lim)]))
  const restFrom = state.restFrom == null ? out.restFrom : Math.min(state.restFrom, out.restFrom ?? Infinity)
  const serverFrom = Math.min(state.serverFrom ?? Infinity, out.serverFrom ?? Infinity)
  const depthFloor = Math.max(out.depthFloor || 0, state.depthFloor || 0)
  const seamProven = () => {
    if (!out.bars.length) return true
    const seam = state.bars.find((b) => b.t === out.bars[0].t)
    return !!seam && Math.abs(out.bars[0].c / seam.c - 1) <= BASIS_EPS
  }
  // ⛔ (review of #3448, R1) WHAT A COMPLETE WINDOW MAY DROP. `window_complete === true` (the server: nothing older exists
  // before its cutoff) proves gone only the held rows the SERVER once served: those at or after the entry's `restFrom`
  // (the oldest row any answer or server window carried) and older than the window. Rows below `restFrom` came from the
  // lake or a device copy and stay. Without the signal nothing older is dropped (the END below keeps it all). (`exhausted`
  // above IS that signal: #3445.)
  // (review of #3448) `serverFrom`, not restFrom: a lake window joined by scroll-back lowers restFrom, never this
  const served = finite(state.serverFrom) ? state.serverFrom : Infinity
  // ⛔ (review of #3448, F1) NOTHING KEPT IS GLUED WITHOUT PROOF. Rows below the claim floor stay unconditionally (the
  // server says they did not change); lake rows kept at or above it (below `served`) join the window only at a proven
  // seam, else the rise stays staged (a basis-changed window would draw a cliff against them).
  const keptLakeAbove = exhausted && older.some((b) => b.t >= floor && b.t < served)
  if ((!gap || (exhausted && claimed)) && (!keptLakeAbove || seamProven())) {
    const kept = older.filter((b) => b.t < floor || (exhausted && b.t < served))
    if (!kept.length) return out
    const bars = out.bars.length ? prependOlder(out.bars, kept) : kept
    return finalize(out, { bars: Object.freeze(bars), restFrom, serverFrom: finite(serverFrom) ? serverFrom : null, depthFloor,
      sealedSpans: Object.freeze([...clip(state.sealedSpans, Math.min(floor, first)), ...(out.sealedSpans || [])]) }, ctx)
  }
  const inHist = numOrNull(p.history_rev)
  const sr = state.stagedRise && state.stagedRise.rev === inHist ? state.stagedRise : null
  const reads = (sr ? sr.reads : 0) + 1
  const tries = (sr ? sr.tries : 0) + (joinedDeeper ? 1 : 0)
  const ending = !claimed && joinedDeeper && (action.riseEnd === true || tries > RISE_RETRY_POLLS.length)
  // ⛔⛔ (2026-11-30, speed rig hl4: STLD 15m 37,500 -> 27,856, every row older than the server's own start gone for good)
  // AN END NEVER DELETES THE HELD ROWS OLDER THAN ITS WINDOW. A short window says the SERVER holds nothing older; it says
  // nothing about rows it never held (the lake's, a device copy's): they stay. The rise ends only at a PROVEN seam (the
  // held row at the window's oldest bar, closes within BASIS_EPS), keeping every held row older than the window under the
  // new rev; an unproven seam (another basis there) stays staged. (Was: kept below a FULL window only, dropped below a
  // short one, review N1 of #3438; superseded by this owner rule.)
  // R1: under a COMPLETE window the server-served rows older than it are gone; the rest (below restFrom) stay. Without the
  // signal every held row older than the window stays, at a proven seam.
  // ⛔ (2026-12-22) THE ONE EXCEPTION, AND IT IS NOT MADE HERE: a row keyed before the symbol's stated series start
  // (`seriesStart`: another company's bar under a reused ticker) was already taken out of `state` by `reduce` before this
  // function ran (`_startHeld`), so `older` never holds one. For an entry with no statement (`seriesStart` null: every
  // symbol not in the server's table, every answer of a server whose rule is dry) `reduce` hands this function the entry
  // exactly as it was, and the rule above holds to the letter (rail: reducer.seriesStart.test.js, "the rule still holds").
  // (F1) an END lands at a proven seam, or under a complete window that keeps nothing (no held row below `served`)
  if (ending && (seamProven() || (exhausted && !older.some((b) => b.t < served)))) {
    const keep = exhausted ? older.filter((b) => b.t < served) : older
    const glued = !keep.length ? out.bars : out.bars.length ? prependOlder(out.bars, keep) : keep
    if (glued === out.bars) return out
    return finalize(out, { bars: Object.freeze(glued), restFrom, serverFrom: finite(serverFrom) ? serverFrom : null, depthFloor }, ctx)
  }
  const stagedRise = Object.freeze({ rev: inHist, reads, tries,
    skip: RISE_RETRY_POLLS[Math.min(reads, RISE_RETRY_POLLS.length) - 1] })
  if (!seamProven()) return _stagedTail(state, out, stagedRise, floor, ctx)
  const glued = out.bars.length ? prependOlder(out.bars, state.bars) : older
  if (glued === out.bars) return _stagedTail(state, out, stagedRise, floor, ctx)
  return finalize(out, {
    bars: Object.freeze(glued), restFrom, serverFrom: finite(serverFrom) ? serverFrom : null, depthFloor,
    // the held seals stay only below the floor (rows the claim says did not change); the rest were not re-read
    sealedSpans: Object.freeze([...clip(state.sealedSpans, Math.min(floor, first)), ...(out.sealedSpans || [])]),
    historyRev: state.historyRev, historyEpoch: state.historyEpoch, invalidatedFor: null, stagedRise,
  }, ctx)
}

/** (review of #3438, B2) A staged rise whose seam cannot be proven: the held frame stays whole, and only the answer's rows
 *  NEWER than the held newest row (and its forming bar, when newer still) land on it, so the tail never freezes. The held
 *  seals stay only below the floor (no un-re-read row is marked sealed), the same as the glued staged frame.
 *  ⭐ (2026-12-18) ...AND THE ANSWER'S ROWS FOR BUCKETS THE HELD FRAME LACKS land too (`_holeRows`), never over a held row.
 *  Dropped, the server's own bar for a bucket the held copy never had (a hole in a device or lake copy, a pre- or
 *  post-market bar beside a regular-hours copy) was missing from the chart until the rise ended or a later read covered it. */
function _stagedTail(state, out, stagedRise, floor, ctx) {
  const last = state.bars.length ? state.bars[state.bars.length - 1].t : -Infinity
  const newer = out.bars.filter((b) => b.t > last)
  const holes = _holeRows(state.bars, out.bars, last)
  const held = holes.length ? _mergeByT(state.bars, holes) : state.bars
  const bars = newer.length ? Object.freeze([...held, ...newer]) : (holes.length ? Object.freeze(held) : state.bars)
  const top = bars.length ? bars[bars.length - 1].t : -Infinity
  const developing = out.developing && out.developing.t > top ? out.developing
    : (state.developing && state.developing.t > top ? state.developing : null)
  const sealedSpans = Object.freeze((state.sealedSpans || []).filter((sp) => sp[0] < floor)
    .map((sp) => Object.freeze([sp[0], Math.min(sp[1], floor)])))
  return finalize(state, { bars, developing, stagedRise, sealedSpans, needsFull: false, pendingHistoryRev: null, error: null,
    invalidatedFor: null }, ctx)
}

/** ⛔ (2026-12-18) THE ANSWER'S ROWS (`ans`, ascending) AT OR BEFORE `last` WHOSE BUCKET THE HELD FRAME (`held`, ascending)
 *  LACKS, as a staged frame with an UNPROVEN seam may add them (_stagedTail). The seam is unproven, so the answer may be on
 *  another basis than the held rows: a row is taken only where its NEAREST SHARED NEIGHBOURS (the answer's closest rows on
 *  either side whose bucket the held frame also has) BOTH agree with the held row of their bucket within BASIS_EPS (closes,
 *  the seam's own rule). No shared neighbour on a side, or one that disagrees: the hole stays, as before. Pure. */
function _holeRows(held, ans, last) {
  if (!held.length || !ans.length) return EMPTY_BARS
  const at = new Map()
  for (const b of held) at.set(b.t, b)
  const n = ans.length
  // agree[i]: null where the held frame lacks ans[i]'s bucket, else whether the two closes agree
  const agree = new Array(n)
  for (let i = 0; i < n; i++) {
    const h = at.get(ans[i].t)
    agree[i] = h ? Math.abs(ans[i].c / h.c - 1) <= BASIS_EPS : null
  }
  // below[i]: the verdict of the nearest shared row below i (undefined: none)
  const below = new Array(n)
  let v
  for (let i = 0; i < n; i++) { below[i] = v; if (agree[i] !== null) v = agree[i] }
  const out = []
  v = undefined   // now: the verdict of the nearest shared row above i
  for (let i = n - 1; i >= 0; i--) {
    if (agree[i] !== null) { v = agree[i]; continue }
    if (ans[i].t <= last && below[i] === true && v === true) out.push(ans[i])
  }
  return out.reverse()
}
/** Two ascending row lists with no bucket in common, as one ascending list (the rows themselves kept as they are). */
function _mergeByT(a, b) {
  const out = []
  let i = 0, j = 0
  while (i < a.length || j < b.length) out.push(j >= b.length || (i < a.length && a[i].t < b[j].t) ? a[i++] : b[j++])
  return out
}

/** Drop everything held for the key (the one exception to S2's monotonicity). */
export function invalidate(state, reason, ctx = {}) {
  const fresh = initialState(state.key, ctx)
  return finalize(state, {
    ...fresh, baseRev: state.baseRev, devRev: state.devRev,
    needsFull: true, invalidatedFor: reason || 'invalidate', gen: state.gen + 1,
    // (2026-12-22) where the symbol's series starts is not a row: the statement stays (null stays null)
    seriesStart: state.seriesStart ?? null,
    // the device rows go with the rest (only an entry that held them carries the mark: never with the store off)
    ...(state.deviceRows ? { deviceRows: false, deviceThrough: null } : {}),
    ...(state.deviceDayOk != null ? { deviceDayOk: null } : {}),
    // (2026-12-06) ...and so does a provisional no-data claim (only an entry that carried one: applyAbsent)
    ...(state.absentProvisional ? { absentProvisional: false, noDataReason: null } : {}),
  }, ctx)
}

/**
 * (2026-12-06) THE BUILD PROVED THIS SYMBOL HAS NO INTRADAY BARS (ACTION.DEVICE_ABSENT: the seed manifest's `absent` list,
 * as the device store vouches for it today; persist.js asks). About one typed ticker in ten is such a symbol: it is in no
 * device pack, so its chart waited a server round trip (200-700 ms) to say "no data". The entry takes the server's own
 * no-data shape NOW (`error: 'no_data'`, the reason the server gives such a symbol), marked `absentProvisional`.
 * ⛔ IT IS NOT A SERVER ANSWER: `restSeen` stays false, so every request still leaves and nothing is persisted, and the
 * server's answer always wins (rows replace it, finalize; its own no_data confirms it and records its reason, applyError).
 * ⛔ ONLY AN ENTRY THAT KNOWS NOTHING: no answer, no row, no developing bar, no error of any kind. Anything else: unchanged.
 * (2026-12-08) `action.reason`: the server's own no-data reason the list names for the symbol (`delisted`, as the server's
 * answer spells it: the manifest carries it, deviceStore engine `reasons`), so the note is the one its answer will keep.
 */
function applyAbsent(state, action, ctx) {
  if (action.gen != null && action.gen !== state.gen) return state
  if (state.restSeen || state.bars.length || state.developing || state.error != null) return state
  const noDataReason = typeof action.reason === 'string' && action.reason ? action.reason : 'no_provider_data'
  return finalize(state, { error: 'no_data', noDataReason, absentProvisional: true }, ctx)
}

function applyError(state, action, ctx) {
  const p = action.payload || {}
  if (action.gen != null && action.gen !== state.gen) return state
  const error = p.terminal || p.error === 'no_data' ? 'no_data' : String(p.error || p.status || 'error')
  // (2026-12-06) a provisional no-data claim (applyAbsent) holds `error: 'no_data'` with no server answer: the server's
  // confirming no_data is NOT a repeat (it must land: `restSeen`, the server's reason, the claim over), and an error that
  // is not an answer (warming, a network failure: the request is retried) leaves the claim as it is (no flicker)
  const confirms = error === 'no_data' && !state.restSeen
  if (error === state.error && !confirms) return state
  if (state.absentProvisional && error !== 'no_data') return state
  // ⛔ (review of #2554, P3-L1) THE SERVER HAS NO DATA FOR A KEY HOLDING DEVICE ROWS (a seed symbol renamed or delisted
  // after the build): those rows go with the answer. Kept, they read as answered (`restSeen`: every device rule off),
  // painted, and persist wrote them as a server-backed copy. Only an entry holding device rows and no answer yet: never
  // with the store off, where the held rows stay exactly as before.
  // (the server's reason for a no-data answer, e.g. 'timeframe_not_carried': the chart's note says which)
  const noDataReason = error === 'no_data' && typeof p.reason === 'string' ? p.reason : null
  if (error === 'no_data' && state.deviceRows && !state.restSeen) {
    return finalize(state, { error, restSeen: true, bars: EMPTY_BARS, developing: null, deviceRows: false, deviceThrough: null, noDataReason, ...(state.deviceDayOk != null ? { deviceDayOk: null } : {}) }, ctx)
  }
  // A terminal no-data answer IS a server answer (the entry never returns to local-only).
  // (it ends a provisional claim: finalize, on `restSeen`)
  return finalize(state, error === 'no_data' ? { error, restSeen: true, noDataReason } : { error }, ctx)
}

// ── the reducer ──────────────────────────────────────────────────────────────

/**
 * @param {import('./types').Snapshot} state
 * @param {{type:string, key?:string, payload?:object, event?:object, reason?:string}} action
 * @param {{nowMs?:number, streamLive?:boolean, session?:'rth'|'eth', depthCap?:number}} [ctx]
 * @returns {import('./types').Snapshot}  `state` itself when nothing changed
 */
/** Does the entry hold a bar kept above an answer that lacked it (`keptFrom`): a LOCAL row, or forming bar, from there on? */
function _holdsKept(s) {
  if (s.developing && s.developing.src === DEV_SRC.LOCAL && s.developing.t >= s.keptFrom) return true
  for (let i = s.bars.length - 1; i >= 0 && s.bars[i].t >= s.keptFrom; i--) if (s.bars[i].src === 'local') return true
  return false
}
/** The newest of the bars an answer shares with the entry that are read for "the same prices" (`_sharesAClose`). */
const KEPT_SHARED_ROWS = 60
/** Does a bar the answer and the entry both hold close the same (within BASIS_EPS)? A split, or another basis: none does. */
function _sharesAClose(bars, p, tf) {
  const closes = new Map()
  for (const b of p.bars) closes.set(normT(b.t ?? b.time, tf), Number(b.c ?? b.close))
  let seen = 0
  for (let i = bars.length - 1; i >= 0 && seen < KEPT_SHARED_ROWS; i--) {
    const c = closes.get(bars[i].t)
    if (c === undefined) continue
    seen++
    if (c > 0 && bars[i].c > 0 && Math.abs(c / bars[i].c - 1) <= BASIS_EPS) return true
  }
  return false
}
/**
 * ⛔⛔ (2026-12-10, the market-hours sweeps: about ten charts in 1,800) AN ANSWER THAT LACKS THE SESSION'S NEWEST BARS DOES NOT
 * TAKE THEM OFF THE CHART. NPFD 5m lost its seven bars of the day at the first answer, NPKI 1m its whole session, SXC 60m
 * its one, and a later answer brought them back. P4-L3 (a device copy's complete candles stay) made the rule of every
 * proved bar, whichever branch of applyRest took it: a risen history, an unproven basis, P3-L1. Intraday, never a window.
 *   KEPT (a FULL answer): an in-session bar newer than everything the answer carries, that is PROVED (a server's or a live
 *     feed's row; a saved copy's, under the proof saved with it; a device copy's, under its stamp), where the answer is of
 *     the same prices (`_sharesAClose`, the same cache_key and adj_basis). As LOCAL rows: the server's own replace them.
 *     ⛔ An `unverified` answer (the server served its store before it had caught up: 5 - 16 s for a name outside the live 5m
 *     feed) takes NONE away, proved or not, but a killed device copy's (P6-L2: its data may be wrong).
 *     `keptFrom` says where they start: the entry is UPDATING, its polls re-ask, and nothing of it is saved (P3-L1's reason:
 *     a copy's rows never come back as the server's).
 *   THE SERVER WINS ON PROOF: a LATER answer that asked for them and still lacks one whose end its `complete_through`, or its
 *     `verified_through` (less the write lag), passes; never an `unverified` one. (An answer's own complete_through
 *     removes what it seals without at once, as ever: mergeRows.)
 * Bars the session rule keeps out of the answer (after hours, under a regular-hours answer) are not missing from it.
 */
function _keepNewerProved(before, out, action, kind, ctx) {
  if (out === before || !out.restSeen || isDateTf(out.tf)) return out
  const p = action.payload || {}
  if (!Array.isArray(p.bars) || parseKey(out.key)?.window) return out
  const ends = (t) => bucketEnd(t, out)
  let { bars, developing } = out
  let from = before.keptFrom
  // what an answer proves of the bars kept above an earlier one
  const says = p.tail_status !== 'unverified'
  const ct = says ? numOrNull(p.complete_through) : null, vt = says ? numOrNull(p.verified_through) : null
  // (NEW proof only, one past what was held: the same answer again, or an older one, says nothing it had not said)
  const proof = Math.max(ct != null && ct > (before.completeThrough ?? -Infinity) ? ct : -Infinity,
    vt != null && vt > (before.verifiedThrough ?? -Infinity) ? vt - TAIL_LAG_WINDOW_MS / 1000 : -Infinity)
  const since = numOrNull(p.since)
  const gone = (t) => before.keptFrom != null && t >= before.keptFrom && (kind === 'full' || (since != null && since <= t)) && ends(t) <= proof
  if (from != null) {
    if (bars.some((b) => b.src === 'local' && gone(b.t))) bars = bars.filter((b) => !(b.src === 'local' && gone(b.t)))
    if (developing?.src === DEV_SRC.LOCAL && gone(developing.t)) developing = null
    from = (bars.find((b) => b.t >= before.keptFrom && b.src === 'local')
      ?? (developing?.src === DEV_SRC.LOCAL && developing.t >= before.keptFrom ? developing : null))?.t ?? null
  }
  if (kind === 'full' && p.bars.length) {
    let top = p.developing ? normT(p.developing.t, out.tf) : -Infinity
    for (const b of p.bars) { const t = normT(b.t ?? b.time, out.tf); if (t > top) top = t }
    const rth = (parseKey(out.key)?.session ?? p.session ?? 'rth') !== 'eth' && sessionClampApplies(out.sym)
    const missing = (t) => t > top && (!rth || isRthBar(t))
    const stamp = Math.max(before.verifiedThrough ?? -Infinity, before.completeThrough ?? -Infinity,
      before.deviceRows && finite(before.deviceThrough) ? before.deviceThrough : -Infinity)
    const unsure = p.tail_status === 'unverified'
    const killed = before.deviceRows === true && !finite(before.deviceThrough)
    // (a bar kept above an earlier answer was proved then: kept, it is LOCAL, and an answer whose basis is not proved drops
    // every local row again, each time it is applied)
    const already = (t) => before.keptFrom != null && t >= before.keptFrom
    const proved = (b) => (b.src === 'local' && already(b.t)) || (unsure && !(killed && b.src === 'local')) || b.src === 'rest' || b.src === 'final' || b.src === 'push' || (b.src === 'local' && ends(b.t) <= stamp)
    const dev = before.developing
    const devProved = !!dev && missing(dev.t) && !gone(dev.t) && (!developing || developing.t < dev.t)
      && ((dev.src === DEV_SRC.LOCAL && already(dev.t)) || (unsure && !(killed && dev.src === DEV_SRC.LOCAL)) || dev.src === DEV_SRC.SERVER || dev.src === DEV_SRC.PUSH || (dev.src === DEV_SRC.LOCAL && stamp >= dev.t + 60))
    const lost = []
    if (_tailNewer(before, top)) {
      // (a live feed's closed bar stays the live feed's, ordered by its own rev, as under an answer that deletes nothing:
      // named a saved copy's, any answer for it replaced it, one behind the feed included)
      const has = new Set()
      for (let i = bars.length - 1; i >= 0 && bars[i].t > top; i--) has.add(bars[i].t)
      for (let i = before.bars.length - 1; i >= 0 && before.bars[i].t > top; i--) {
        const b = before.bars[i]
        if (!has.has(b.t) && missing(b.t) && proved(b) && !gone(b.t)) lost.unshift(b.src === 'push' || b.src === 'final' ? b : { ...b, src: 'local' })
      }
    }
    if ((lost.length || devProved) && !_identityChange(before, p).ckChanged && _sharesAClose(before.bars, p, out.tf)) {
      if (lost.length) bars = mergeRows({ ...out, bars }, lost)
      if (devProved) {
        // (the answer's own forming bar ended when the kept one began: it is a closed row now, never dropped for it)
        if (developing) bars = closeDeveloping({ ...out, developing }, bars).bars
        // ⛔ A LIVE FEED'S FORMING BAR STAYS THE LIVE FEED'S, as under an answer that deletes nothing. Named a saved copy's, the
        // next answer merged it as one, and the frame after that brought its high down (S4).
        developing = dev.src === DEV_SRC.PUSH ? dev : Object.freeze({ ...dev, src: DEV_SRC.LOCAL })
      }
      ;({ bars, developing } = settleDeveloping({ ...out, bars, developing }, bars, developing))
    }
    // ...and the ones the merge itself left (no branch took them): marked whatever the closes say. (Asked of those too, the
    // same answer again would mark what it had not: the entry then holds the answer's own rows, which always agree.)
    let first = developing?.src === DEV_SRC.LOCAL && missing(developing.t) ? developing.t : null
    for (let i = bars.length - 1; i >= 0 && bars[i].t > top; i--) if (bars[i].src === 'local' && missing(bars[i].t)) first = bars[i].t
    if (first != null) from = Math.min(first, from ?? Infinity)
  }
  if (bars === out.bars && developing === out.developing && from === out.keptFrom) return out
  // (`liveGapFrom` named: this is the answer's, which settles the live gap, not a live frame that opens one)
  const kept = finalize(out, { bars, developing, keptFrom: from, liveGapFrom: out.liveGapFrom }, ctx)
  return _sameEntry(before, kept) ? before : kept   // (the same answer again changes nothing: S10)
}
/** Does `b` hold exactly what `a` does (its rows, its forming bar and every mark), whatever objects hold it? */
function _sameEntry(a, b) {
  if (a.bars.length !== b.bars.length || a.status !== b.status || !(a.developing === b.developing || _sameFields(a.developing, b.developing))) return false
  if (![...BASE_FIELDS, ...META_FIELDS].every((f) => a[f] === b[f] || (f === 'sealedSpans' && JSON.stringify(a[f]) === JSON.stringify(b[f])))) return false
  return a.bars.every((x, i) => { const y = b.bars[i]; return x === y || (x.src === y.src && _sameBar(x, y)) })
}
const _tailNewer = (s, t) => s.bars.length > 0 && s.bars[s.bars.length - 1].t > t

export function reduce(state, action, ctx = {}) {
  if (!state || !action) return state
  // S7: an action addressed to another key never touches this one.
  if (action.key != null && action.key !== state.key) return state
  // ⛔ NO STATEMENT, NO RULE (2026-12-22). The answer states no series start, the entry holds none and the page knows none
  // for the symbol (`ctx.seriesStart`, registry): the reducer exactly as it was, not one line of the rule below run.
  // (review of #5884, item 2) `word`: the answer's statement, the server's explicit negative (null) or no word at all
  // (undefined: the field absent, as from every dry server): seriesStart.js `seriesStartWord`
  const rest = action.type === ACTION.REST_FULL || action.type === ACTION.REST_DELTA
  // (review of #5884, M1) ...and a word from a term older than the page's highest (`ctx.seriesStartTerm`) is no word
  const word = rest ? seriesStartWord(action.payload, ctx.seriesStartTerm || 0) : undefined
  if (action.type !== ACTION.SERIES_START && !word && !state.seriesStart && !ctx.seriesStart) return _reduce(state, action, ctx)
  return _reduceFromStart(state, action, ctx, rest, word)
}

/**
 * (review of #5884, item 1) The server's word on where `action`'s symbol's series starts, when `state` (the entry BEFORE
 * the action) TAKES that answer: its statement, or null (its explicit negative); undefined when the answer says nothing
 * (seriesStart.js `seriesStartWord`), is refused (another series, a stale generation, an older history), or the entry is
 * not intraday. The registry notes it in the page's table and tells the symbol's other entries, whatever the entry itself
 * held: an entry that never carried the table's statement still takes the negative that clears it.
 */
export function seriesStartAnswered(state, action) {
  if (!state || !action || (action.type !== ACTION.REST_FULL && action.type !== ACTION.REST_DELTA)) return undefined
  if (action.key != null && action.key !== state.key) return undefined
  if (!isIntradayTf(state.tf)) return undefined
  const word = seriesStartWord(action.payload)
  if (word === undefined) return undefined
  if (isForeign(state, action.payload) || staleReason(state, action.payload, action)) return undefined
  return word
}

/**
 * ⛔⛔ (2026-12-22, the client half of #5858) A REUSED TICKER'S INTRADAY SERIES STARTS AT ITS CURRENT COMPANY, AND NO ROW
 * KEYED BEFORE THAT IS HELD. THE ONE EXCEPTION TO "A HELD ROW OLDER THAN AN ANSWER IS NEVER DELETED" (`_riseNeverShrinks`:
 * an end never deletes the held rows older than its window), narrow by construction:
 *   WHO    only an entry of an INTRADAY key whose symbol the SERVER stated a series start for (`series_start` on the bar
 *          contract: seriesStart.js), on this answer, on an earlier one, or on another key of the symbol (`ctx.seriesStart`,
 *          the registry's table; ACTION.SERIES_START). Never inferred: not from a gap, a row count or a listing date.
 *   WHAT   rows keyed before the statement, nothing else. A row at or after `own` is judged by every rule below exactly
 *          as before (the rise still never shrinks it, a short window still deletes none of it).
 *   WHEN   (1) the entry first meets a statement, or another one: every held row keyed before `own` goes (`_startHeld`).
 *              Nothing says which of them the lake's identity plan stitched and which are the earlier holder's, so none
 *              stays; the lake brings its own back.
 *          (2) every action after that: its rows keyed before the floor never enter (`_admitted`). The floor is `own`,
 *              and `from` for the LAKE'S rows alone (`_lakeRows`): the stitched predecessor's bars are the lake's to
 *              supply, exactly what its identity plan serves, and no lake row before `from` is taken.
 *   UNDONE only by the server: a STORE-BACKED answer this entry TAKES that says `series_start: null` (the server's
 *          explicit negative: the symbol left the table, or the rule was rolled back with mode 0) clears the statement;
 *          rows come back through the ordinary reads. ⛔ An answer WITHOUT the field says nothing (a dry server, an older
 *          build, an armed server's store-less answer): the entry keeps its statement and obeys the page's table
 *          (review of #5884, item 2; seriesStart.js `seriesStartWord`).
 * The statement is the answer's own word only on an answer the entry takes (another series, a stale generation or an
 * older history: refused whole, as `applyRest` refuses it, and it states nothing). D / W / M entries never carry one
 * (their own rules: `listing_break`, `bars_identity`).
 */
function _reduceFromStart(state, action, ctx, rest, word) {
  if (!isIntradayTf(state.tf)) return action.type === ACTION.SERIES_START ? state : _reduce(state, action, ctx)
  let ss
  if (action.type === ACTION.SERIES_START) ss = action.start ? seriesStart(action.start.own, action.start.from) : null
  else if (rest && word !== undefined) {
    // the server's own word: its statement, or its explicit negative (null)
    if (isForeign(state, action.payload) || staleReason(state, action.payload, action)) return state
    ss = word
  } else ss = state.seriesStart ?? ctx.seriesStart ?? null
  const held = _startHeld(state, ss, ctx)
  if (action.type === ACTION.SERIES_START) return held
  if (!ss) return _reduce(held, action, ctx)
  const out = _reduce(held, _admitted(action, held.tf, ss), ctx)
  if (sameSeriesStart(out.seriesStart, ss)) return out
  // (an answer of another row series starts the entry anew, `initialState`: the statement is the symbol's, it stays)
  const kept = Object.freeze({ ...out, seriesStart: ss })
  return _sameEntry(held, kept) ? held : kept
}

/** The entry under statement `ss` (null: none). Unchanged when it already carries it. Else the statement is set and, for
 *  a statement, EVERY HELD ROW KEYED BEFORE `own` GOES, with what was said about those rows: the seals over them, the
 *  oldest-row marks (`restFrom`, `serverFrom`), a whole-series mark older than `from` (it named the earlier holder's
 *  first row) and a hole that began among them. One snapshot. */
function _startHeld(state, ss, ctx) {
  if (sameSeriesStart(state.seriesStart ?? null, ss)) return state
  // ⛔ (review of #5949 r2, F4/F5) A START THAT MOVES EARLIER, OR GOES, MAKES THE "WHOLE FROM" CLAIMS WRONG: they named the old
  // start (the server's `series_from` at `own`, the oldest row it served), so the entry would never ask for the days the
  // statement now allows and the chart would stay SHORT. They go; the next answer, or the rows held, says them again.
  const was = state.seriesStart
  const widened = !!was && (!ss || ss.own < was.own || ss.from < was.from)
  if (!ss) return finalize(state, { seriesStart: null, ...(widened ? { wholeFrom: null, serverFrom: null } : null) }, ctx)
  const k = _idx(state.bars, ss.own)
  const bars = k > 0 ? (k < state.bars.length ? Object.freeze(state.bars.slice(k)) : EMPTY_BARS) : state.bars
  const developing = state.developing && state.developing.t < ss.own ? null : state.developing
  const first = bars.length ? bars[0].t : null
  const lift = (t) => (t == null || !(t < ss.own) ? t : first)
  const spans = (state.sealedSpans || []).some((sp) => sp[0] < ss.own)
    ? Object.freeze(state.sealedSpans.filter((sp) => sp[1] > ss.own).map((sp) => (sp[0] < ss.own ? Object.freeze([ss.own, sp[1]]) : sp)))
    : state.sealedSpans
  return finalize(state, {
    seriesStart: ss, bars, developing, sealedSpans: spans,
    restFrom: lift(state.restFrom), serverFrom: widened ? null : lift(state.serverFrom),
    wholeFrom: widened || (finite(state.wholeFrom) && state.wholeFrom < ss.from) ? null : state.wholeFrom,
    localHoleFrom: finite(state.localHoleFrom) && state.localHoleFrom < ss.own ? null : state.localHoleFrom,
    liveGapFrom: state.liveGapFrom, extGapFrom: state.extGapFrom,
  }, ctx)
}

/** Are this action's rows the LAKE'S (the only rows that may be keyed between `from` and `own`: a stitched predecessor's,
 *  by the lake's identity plan)? A lake load, a lake window joined by scroll-back (`lake`: network `_joinLakeWindow`), or a
 *  window answered from the lake or from the rows the page already holds under the rule (network `_windowReadOne`:
 *  `source: 'lake'`, never a server answer: it carries no contract). */
function _lakeRows(action) {
  if (action.type === ACTION.LAKE_HIT) return true
  if (action.type === ACTION.SCROLL_BACK) return action.lake === true
  return action.type === ACTION.REST_FULL && action.payload?.source === 'lake' && !_hasContract(action.payload)
}

/** (review of #5884, item 4) Is this a saved or memory copy WRITTEN UNDER statement `ss` (its stamp, persist `_metaOf`,
 *  carries the same `{ own, from }`: decodeEntry hands it as `saved_series_start`)? Its rows between `from` and `own` were
 *  admitted under that statement, from the lake alone (`_admitted`), so they are floored at `from` like the lake's: a
 *  stitched symbol reloads its stitched rows instead of losing them until the lake joins again. A copy with no stamp, or
 *  another statement's: floored at `own`. */
function _copyUnder(action, ss) {
  if (action.type !== ACTION.IDB_HIT && action.type !== ACTION.MEM_HIT) return false
  const st = action.payload?.saved_series_start
  return !!st && ss.from < ss.own && sameSeriesStart(seriesStart(st.own, st.from), ss)
}

/** (review of #5884, M3) Did the lake door judge these lake rows against THIS statement and find its index made under the
 *  plan (`lakeFrom`, seriesStart.js `_proven`)? Only then are its rows between `from` and `own` taken: a read the wrapper
 *  did not judge (the page's table had lost the symbol while the entry kept its statement, a read made before the
 *  statement was noted) is floored at `own`, like every other source. */
const _lakeProven = (p, ss) => !!p && p.lakeFrom === ss.from && p.lakeOwn === ss.own

/** The raw rows `raw` without those keyed before `floor` (the SAME array when none is). */
function _rowsFrom(raw, tf, floor) {
  const before = (r) => r != null && typeof r === 'object' && normT(r.t ?? r.time, tf) < floor
  return raw.some(before) ? raw.filter((r) => !before(r)) : raw
}

/**
 * `action` as an entry under statement `ss` may take it: its rows keyed before the floor left out (`own`; `from` for the
 * lake's, `_lakeRows`), in the payload and in the deeper rows a full answer lands with (`deeper`: a lake load's, or a
 * server window's). A saved copy's seals are cut at `own` too (a seal says "no row is missing here", and the rows it
 * was made about are gone: left whole, it would keep the lake's stitched rows out), and its whole-series mark goes when
 * it names a row before `from`. The SAME action when nothing is cut.
 */
function _admitted(action, tf, ss) {
  const p = action.payload
  let next = action
  if (p && typeof p === 'object') {
    const floor = (_lakeRows(action) && _lakeProven(p, ss)) || _copyUnder(action, ss) ? ss.from : ss.own
    const cut = {}
    if (Array.isArray(p.bars)) { const b = _rowsFrom(p.bars, tf, floor); if (b !== p.bars) cut.bars = b }
    if (Array.isArray(p.sealed_spans) && p.sealed_spans.some((sp) => Array.isArray(sp) && Number(sp[0]) < ss.own)) {
      cut.sealed_spans = p.sealed_spans.filter((sp) => Array.isArray(sp) && Number(sp[1]) > ss.own)
        .map((sp) => (Number(sp[0]) < ss.own ? [ss.own, sp[1]] : sp))
    }
    const whole = numOrNull(p.whole_from)
    if (whole != null && whole < ss.from) cut.whole_from = null
    if (Object.keys(cut).length) next = { ...action, payload: { ...p, ...cut } }
  }
  const d = action.deeper
  const raw = d ? (d.json ? d.json.bars : d.bars) : null
  if (Array.isArray(raw)) {
    const b = _rowsFrom(raw, tf, d.json || !_lakeProven(d, ss) ? ss.own : ss.from)
    if (b !== raw) next = { ...next, deeper: d.json ? { ...d, json: { ...d.json, bars: b } } : { ...d, bars: b } }
  }
  return next
}

/** (rails) the reducer WITHOUT the series-start rule: what `reduce` must equal, state for state, for every action of an
 *  entry no statement reaches (reducer.seriesStart.test.js, "no statement, no change") */
export const __reduceWithoutStartForTests = (state, action, ctx = {}) => _reduce(state, action, ctx)
function _reduce(state, action, ctx) {
  switch (action.type) {
    case ACTION.SEED_FROM_PACK: return applyLocal(state, action, ctx, 'pack')
    case ACTION.IDB_HIT: return applyLocal(state, action, ctx, 'idb')
    // An UNSTAMPED local copy, exactly like an unstamped IDB copy: painted (provisional / context),
    // never persisted (not restSeen), and the server's full answer keeps its rows only where their
    // overlap proves the same basis; with no overlap they are discarded (no hole is ever joined).
    case ACTION.LAKE_HIT: return applyLocal(state, action, ctx, 'lake')
    // The on-device store's copy: an unstamped local copy under the lake's join rules (applyLocal).
    case ACTION.DEVICE_HIT: return applyLocal(state, action, ctx, 'device')
    case ACTION.MEM_HIT: return applyLocal(state, action, ctx, 'mem')
    case ACTION.REST_FULL: {
      const out = _notLakeOnly(state, applyRest(state, action, ctx, 'full'))
      // ⭐ (2026-11-29, the history-replace rule) the new identity's deeper rows the network fetched while it held this
      // answer (network._stageDeep) join in the SAME reduce: one snapshot, so no reader ever sees the answer alone
      const joined = action.deeper && out !== state ? _joinDeeper(out, action.deeper, ctx) : out
      // ⛔⛔ (2026-11-30) ...and a risen history never visibly shrinks the shown chart (`_riseNeverShrinks`). The network
      // asks it on every full answer it lands (`neverShrink`); the reducer alone, asked nothing, still replaces exactly as
      // the server's answer says (the contract rails' pure model)
      const risen = action.neverShrink && out !== state ? _riseNeverShrinks(state, action, joined, joined !== out, ctx) : joined
      return _keepNewerProved(state, risen, action, 'full', ctx)
    }
    case ACTION.REST_DELTA: return _keepNewerProved(state, _notLakeOnly(state, applyRest(state, action, ctx, 'delta')), action, 'delta', ctx)
    case ACTION.REST_ERROR: return applyError(state, action, ctx)
    case ACTION.PUSH_BAR: return applyPush(state, action, ctx, false)
    case ACTION.PUSH_FINAL: return applyPush(state, action, ctx, true)
    case ACTION.TICK_FALLBACK: return applyTick(state, action, ctx)
    case ACTION.SCROLL_BACK: return applyScrollBack(state, action, ctx)
    case ACTION.INVALIDATE: return invalidate(state, action.reason, ctx)
    case ACTION.AWAIT_CLOSED: {
      const t = numOrNull(action.payload?.t ?? action.t)
      return t == null || isDateTf(state.tf) ? state : finalize(state, { awaitingClosed: t }, ctx)
    }
    // ⛔ A KILL SEEN ON THIS PAGE (review of #2565, P6-L2): the copy's stamp vouches for nothing any more, so the first answer
    // keeps none of the device's rows newer than itself (applyRest). The rows stay until then (nothing is blanked), and the
    // marker stays: the refusal ('killed') keys on it. Only an entry holding device rows; never with the store off.
    case ACTION.DEVICE_KILLED:
      return state.deviceRows && state.deviceThrough != null ? Object.freeze({ ...state, deviceThrough: null }) : state
    case ACTION.DEVICE_ABSENT: return applyAbsent(state, action, ctx)
    case ACTION.TRIM_VIEW: return applyTrimView(state, action, ctx)
    default: return state
  }
}

/**
 * ⭐ (2026-12-11, the heap rig: the registry held ~1.2M bars, all pinned, 687k of them the neighbour hold's rows, most of
 * them rows the member had arrowed past, still as deep as their chart had made them) AN INTRADAY ENTRY KEEPS ONLY ITS NEWEST
 * `action.rows` BARS. Through the ONE depth cap (`finalize`'s, which also moves `restFrom` / `serverFrom` to the first row
 * kept), with the scroll-back floor dropped: the rows a scroll fetched go too, the lake brings them back. Never a D / W / M
 * entry (a whole daily history is a few thousand bars, and its deep history is the edge's) nor a window (read once, whole).
 * The registry refuses an entry a chart subscribes to (registry.trimView).
 */
function applyTrimView(state, action, ctx) {
  const rows = Number(action.rows)
  if (!(rows > 0) || state.bars.length <= rows || isDateTf(state.tf) || parseKey(state.key)?.window) return state
  return finalize(state, { depthFloor: 0 }, { ...ctx, depthCap: rows })
}

/** Re-derive only the time-dependent status (a clock tick, no data change). */
export function refreshStatus(state, ctx = {}) {
  return finalize(state, {}, ctx)
}

/**
 * True when `next` differs from `prev` ONLY in the developing bar (`developing` / `devRev`):
 * no closed row, seal, identity, status or meta field moved. The registry's split notify keys
 * on it — a subscriber that renders the BASE (setData, indicators, resample) is not woken by
 * it; the developing-bar channel (series.update) is. Generic over every snapshot field, so a
 * field added later is base by default.
 * ⭐ ONLY WITHIN ONE BUCKET. A developing bar that OPENS a bucket (none before, or another `t`)
 * or goes away is a BASE change: the base view's newest bar is always the developing bar's
 * bucket. Every reader of the base (the legend's newest bar, prevBarsRef, the render plan) can
 * then trust that the developing channel only ever moves the bar it already holds. (2026-11-13
 * NVDA 1m: a REST answer closed 09:50 with no developing bar; the tick that opened 09:51 was a
 * "dev-only" change, so the candle painted 09:51 by update() while the base — and the legend
 * reading it — stayed on 09:50 until the next base change jumped it to 09:52.)
 */
export function isDevOnlyChange(prev, next) {
  if (!prev || !next || prev === next || prev.developing === next.developing) return false
  if (!prev.developing || !next.developing || prev.developing.t !== next.developing.t) return false
  for (const k of Object.keys(next)) {
    if (k === 'developing' || k === 'devRev') continue
    if (next[k] !== prev[k]) return false
  }
  return Object.keys(prev).length === Object.keys(next).length
}
