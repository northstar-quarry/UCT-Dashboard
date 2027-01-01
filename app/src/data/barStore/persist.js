// app/src/data/barStore/persist.js — the BarStore's ONLY reader/writer of the bar caches
// (P2b; docs/architecture/barstore.md §Persist).
//
// ⭐ ONE WRITE PATH, NOT A PARALLEL ONE. Every write goes through the existing monotonic
// writers — barsMemCache.memPutMonotonic and barsIDB.idbPutMonotonic — so the one write rule
// (barsMerge.mergeMonotonic, #1095) and the one readability rule (barsIDB._entryReadable)
// apply to the store exactly as to every other writer. Rows are written in the cache's
// legacy shape ({t,o,h,l,c,v}; D/W/M `t` = 'YYYY-MM-DD'), so every legacy reader keeps
// reading them unchanged.
//
// ⭐ WHEN: only on a `baseRev` change (closed rows / seal / identity — never a developing-bar
// tick), only for a server-backed snapshot (`restSeen`: a copy that came FROM the cache is
// never written back — re-stamping its savedAt would keep a stale set alive past the
// readers' age rules), debounced (PERSIST_DEBOUNCE_MS) and then run at idle, ≤1 write in
// flight per key. Windowed (`@to=`) keys are replay slices and are never persisted.
//
// ⭐ PROVENANCE (S8: hydrate ∘ persist = base, seals included). Next to the rows each write
// stores a `meta` envelope: cache_key, grid, history_rev, series_rev, complete_through,
// verified_through, the sealed spans, gen, and a per-row fingerprint of every SEALED row.
// Invalidation rules — a claim can never outlive the rows it was made about:
//   • any write by another writer replaces the record WITHOUT meta (barsMemCache / barsIDB);
//   • on hydrate a span is restored only where the stored rows inside it are EXACTLY the
//     rows the store sealed (same set of `t`, same fingerprint) — a row another writer
//     merged in, changed or dropped cuts that span; spans are clipped to the stored depth;
//   • the reducer then refuses the copy whole on another key / cache_key / older history_rev
//     / stale gen (S7, staleReason), and a server row always replaces a non-sealed local one.
// The developing bar is NOT persisted (it is live state; the base is).
//
// ⭐ DEEP HISTORY (`@hist`, P3-S1 review fix 6). The tail record is capped (barsIDB
// INTRADAY_MAX_BARS = historyPrepend TAIL_ENTRY_MAX_BARS); an intraday series deeper than that
// (scroll-back windows, the background window prefetch) ALSO writes the deep-history segment
// through the same one write path (`idbPutHistory` → idbPutMonotonic segment 'history'), when the
// held history GREW past what the segment holds or the tail is about to outrun it
// (historyLagsTail) — never on every poll. Hydrate reads it after the tail and hands it to the
// reducer as a `history` copy: prepend-only, only when it reaches the held oldest bar on the same
// basis. Invalidation: barsIDB's (logic version, 60m grid, age) + idbDelete; P4: the segment
// carries its own STAMP (cache_key, history_rev, adj_basis — `histStamp`), so the reducer refuses
// it on another row series / history / basis exactly like a tail copy (S8), and an unstamped
// (legacy) segment only on a proven basis (`basisVerdict`); a write under another stamp replaces
// the segment (barsIDB). An interior hole is cut on hydrate (`_newestInteriorHoleEnd`): only the
// run that reaches the tail is handed over.
//
// ⭐ HOLES. A hydrated copy reports its interior hole (barsIDB `_intradayGapStart`: idbGet's
// `repairFromT`, or the same function over the mem record) as `repair_from`; the reducer turns a
// hole older than the next delta's start into a FULL read (it would never be re-read).

import { memPutMonotonic, memPeekEntry } from '../../utils/barsMemCache'
import {
  idbPutMonotonic, idbGet, idbImportPack, idbPutHistory, idbGetHistory, idbGetHistoryEntry,
  _intradayGapStart, _newestInteriorHoleEnd,
} from '../../utils/barsIDB'
import { TAIL_ENTRY_MAX_BARS, HIST_PERSIST_MAX_BARS, historyLagsTail } from '../../utils/historyPrepend'
import { ACTION, DEV_SRC, parseKey, isDateTf, isIntradayTf, unixToDateLabel, keyOf } from './types'
import { isSealedRow, bucketEnd, normT, answerFrame, localCopyAddsNothing, namesNoAnswer, ownSpanOf, withoutFileAlone, preIngestLocal, dropPreIngested, PRE_INGEST_CHUNK, initialState, deviceBuiltSince, copiesDisagree, unaskedFrom } from './reducer'
import { nextTask } from '../historyLake/source'
import { deviceSource as _defaultDeviceSource } from '../deviceStore/source'
import { deviceCopyFresh, deviceCopyOfLastNight, savedWmBehind } from '../deviceStore/fresh'
import { isRthBar, etDateOf, etMinuteOfDay, RTH_CLOSE_MIN } from '../../components/chart/barTime'
import { pressDayMarkOn, pressDeviceRegularOn, pressDeviceSavedOn, pressDeviceSpanOn, pressDeviceWordOn, pressLeftWorkOn, pressListingDayOn, pressPriceDisputeOn, pressWholeCopyOn, pressWholeNameOn } from '../../components/chart/pressSwitch'
import { deviceTfOf, askerExtended } from '../deviceStore/extHours'
import { extBandEnd, sharedSessionKey, legacyBandRow } from './extBand'
import { deviceDiagOn } from '../deviceStore/diag'
import { onDeviceStoreKill, deviceStoreKillSeen } from '../../lib/chartSpeed'
import { onEthOff, ethOffSeen } from '../deviceStore/ethSwitch'
import { serverSkewMs } from '../../lib/serverClock'
import { registerBarHolder } from '../../lib/barBudget'
import { lastPress, ensurePressClock, PRESS, PRESS_OR_TYPE } from '../../lib/pressClock'
import { createQuietGate, INPUT_QUIET_MS, INPUT_QUIET_HOLD_MAX_MS } from './inputQuiet'
import { createSaveLine, SAVE_WAIT_MAX_ROWS } from './saveLine'

export const PERSIST_DEBOUNCE_MS = 1000
/** How often a read of a saved deep history looks whether anything still wants its series (`_whileWanted`). */
export const DEEP_READ_LOOK_MS = 3000
/** (2026-12-23, review of #6224 F1 / #6230) a saved W / M copy is held back as older than the device pack's build only when
 *  written more than this before the build's stamp (persist `_savedBeforeBuild`). A record stamped on the server's clock
 *  (its meta's `serverStamped`, written while the page knew its skew) is held to the narrow margin: only clock error is
 *  left to absorb. One without it (written on the raw device clock, or before the flag existed) to the wide one: any
 *  plausible PC clock error, still far short of the days a stale copy is behind (QPUX: 0.7 to 5.5 days). */
export const SAVE_BUILD_MARGIN_MS = 5 * 60 * 1000
export const SAVE_BUILD_MARGIN_UNSTAMPED_MS = 60 * 60 * 1000
/** At most this many warm answers wait for their write (`writeSoon`); past it the oldest is written at once. Each one waiting
 *  holds a REFERENCE to its frozen snapshot (the store's own rows, never a copy), so this bounds what a fast scan keeps
 *  alive for a write after the store let it go. */
export const WRITE_SOON_MAX = 32
export const META_VERSION = 1
/** The timeframes the nightly files write into this browser's IndexedDB: rows that name no answer (api/services/intradaypack.py, barspack.py). */
const _FILE_TFS = new Set(['5', '60', 'D'])
/** How long a hydrate waits, after its saved-copy reads, for an on-device read still in flight (a
 *  ready device store answers in ~1 ms; a later answer still lands, it just does not hold the caller). */
export const DEVICE_HYDRATE_WAIT_MS = 8
/** A `newer` device re-read that found nothing newer is not asked again for the same key and held copy within this
 *  (review of #2565, P6-L1: below the minute-frame feed's 2 s retry, so a frame that lands is picked up by the next ask
 *  at most this much later). */
export const NEWER_RETRY_MS = 1500

const finite = (x) => typeof x === 'number' && Number.isFinite(x)

/** ⭐ (2026-11-29, boot garbage) 32-bit FNV-1a fingerprint of a row's values (never its time), over the values' own
 *  float64 bits: no string is built (the string form allocated ~28 MB of garbage per /charts open, one string per stored
 *  row). -0 reads as 0 and every NaN as one NaN, as the string form did. Written with `sealed.hk = 2`. */
const _f64 = new Float64Array(1)
const _u32 = new Uint32Array(_f64.buffer)
function _mix(h, x) {
  x = +x
  _f64[0] = x === 0 ? 0 : (x !== x ? NaN : x)
  h = Math.imul(h ^ _u32[0], 0x01000193) >>> 0
  return Math.imul(h ^ _u32[1], 0x01000193) >>> 0
}
export function rowHash(b) {
  let h = 0x811c9dc5
  h = _mix(h, b.o); h = _mix(h, b.h); h = _mix(h, b.l); h = _mix(h, b.c)
  return _mix(h, b.v ?? 0)
}
export const ROW_HASH_KIND = 2
/** Rows hashed by the encode (a rail counts them: an unchanged row is never hashed again, see `_reuse`). */
export const __rowHashStats = { computed: 0 }
export function rowHashOf(b) { __rowHashStats.computed += 1; return rowHash(b) }
/** The persist encode yields to the page after this much work in one task (an input waiting runs in between). */
export const PERSIST_SLICE_MS = 8
/** ...checked every this many rows (a row costs well under a microsecond: 32 rows can never hold a slice past its budget). */
export const PERSIST_SLICE_CHECK_ROWS = 32
const _nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now())
const _yieldTask = () => new Promise((r) => setTimeout(r, 0))
const _pageHidden = () => { try { return typeof document !== 'undefined' && document.hidden === true } catch { return false } }
/** The page's last press (key, pointer, wheel) or text input, ms: the quiet clock of the device reads and saves nothing
 *  waits on (inputQuiet.js). */
const _lastPressOrInput = () => Math.max(lastPress(PRESS), lastPress(PRESS_OR_TYPE))
/** The fingerprint copies written before `hk` (2026-11-29) carry: the values' string form. Read only to verify such a
 *  copy (a member's store keeps working across the deploy, nothing is re-fetched); never written. */
export function rowHashLegacy(b) {
  const s = `${+b.o}|${+b.h}|${+b.l}|${+b.c}|${+(b.v ?? 0)}`
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h >>> 0
}

/** Snapshot → the cache's legacy row shape ({t, o, h, l, c, v} only).
 *  ⭐ (2026-11-29, boot garbage, item E) a store row is frozen and kept across snapshots (only new or changed rows are new
 *  objects), so its cache row is built ONCE and remembered (`_cacheRowOf`): a write allocates only its array and the rows
 *  it has not seen, never a copy of every row on every write (persist encode was 26-57 MB of garbage per /charts open).
 *  Only t o h l c v are written: the store's own rows also carry rev / fin / src / ab, and persisting those would enlarge
 *  every record and every boot read (12k-row 5m series, measured: 1.25 MB against 0.79 MB serialized, +0.6 MB per read). */
//
// ⛔⚡ (2026-11-30, the smoothness sweep: the ~1 s IdleRequestCallback, run 46475881069 aligned to LoAF) NO MAP KEYED BY
// STORE ROWS. The memo was a WeakMap from every frozen store row ever written to its cache row (and, from #3473, a second
// one to its fingerprint): `_cacheRowOf` alone was 946-1097 ms of SELF time inside one idle write, ~4 ms a row. Each key
// now keeps its LAST encode (`_lastEnc`: the store's rows, the cache rows built from them, their fingerprints) and the next
// encode of that key reuses BY POSITION: the store keeps an unchanged row as the same object, so `prev.bars[j] === b`
// (j = i + the offset of this array's first row in the last one, by time) proves the cache row and its fingerprint still
// stand. Plain array reads; an unchanged row is never rebuilt, re-hashed or looked up in a table.
// Bounded by keys AND rows (the oldest key goes first): what it holds is the cache rows most keys also hold in the
// in-memory cache (memPutMonotonic keeps the written array).
//
// ⛔⛔ (2026-12-02, master red since #3479: StockChart.closureChains "AAA: store bars") THE STORE'S OWN ARRAY IS HELD
// WEAKLY. Held strongly, this memo kept every evicted symbol's store bars alive (up to 64 keys / 300k rows) after the
// store's LRU had let go of them: the store's memory bound stopped bounding anything. Reuse needs the array only while the
// store still has it (an unchanged row is the SAME object there), so a WeakRef loses nothing: a key the store dropped has
// no rows left to compare against, and its entry goes at its next encode.
export const ENC_KEYS_MAX = 64
export const ENC_ROWS_MAX = 300_000
const _weakOf = typeof globalThis.WeakRef === 'function' ? (v) => new globalThis.WeakRef(v) : (v) => ({ deref: () => v })
const _lastEnc = new Map()   // key -> { date, barsRef (WeakRef of the store's array), n, rows, hashes }   (newest last)
let _encRows = 0
export function __resetEncodeMemoForTests() { _lastEnc.clear(); _encRows = 0 }
// the cache rows it keeps, named to the bar census (the store's own arrays are the registry's)
registerBarHolder('persistEnc', () => ({ bars: _encRows, entries: _lastEnc.size, budget: ENC_ROWS_MAX }))
export function __encodeMemoSize() { return _lastEnc.size }
function _cacheRowOf(b, date) {
  // (`d: 1`, extBand.js: a row only a regular-hours device copy vouched for, reducer `dv`; read back by reducer toBar)
  if (b.dv === true) return Object.freeze({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.vu ? null : b.v, d: 1 })
  return Object.freeze({ t: date ? unixToDateLabel(b.t) : b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.vu ? null : b.v })
}
function _indexOfT(arr, t) {
  let lo = 0, hi = arr.length - 1
  while (lo <= hi) {
    const m = (lo + hi) >> 1
    const x = arr[m].t
    if (x === t) return m
    if (x < t) lo = m + 1; else hi = m - 1
  }
  return -1
}
/** The offset `off` with prev[i + off] the row at bars[i]'s time (both sorted by t): bars starting inside prev (the same
 *  or a trimmed window, rows appended) or prev starting inside bars (older rows prepended); null when they share no start. */
function _offsetIn(prev, bars) {
  if (!prev || !prev.length || !bars.length) return null
  const a = _indexOfT(prev, bars[0].t)
  if (a >= 0) return a
  const b = _indexOfT(bars, prev[0].t)
  return b >= 0 ? -b : null
}
/** The reusable last encode of `s` (same key and date mode, the store's array still alive), or null. */
function _prevOf(s, date) {
  const e = s.key != null ? _lastEnc.get(s.key) : null
  if (!e || e.date !== date) return null
  const bars = e.barsRef.deref()
  if (!bars) { _encRows -= e.n; _lastEnc.delete(s.key); return null }   // the store let the array go: nothing to reuse
  return { date, bars, rows: e.rows, hashes: e.hashes }
}
function _keep(s, date, bars, rows, hashes) {
  if (s.key == null) return
  const old = _lastEnc.get(s.key)
  if (old) { _encRows -= old.n; _lastEnc.delete(s.key) }
  _lastEnc.set(s.key, { date, barsRef: _weakOf(bars), n: bars.length, rows, hashes })
  _encRows += bars.length
  while (_lastEnc.size > 1 && (_lastEnc.size > ENC_KEYS_MAX || _encRows > ENC_ROWS_MAX)) {
    const k = _lastEnc.keys().next().value
    _encRows -= _lastEnc.get(k).n
    _lastEnc.delete(k)
  }
}
/** One step of the encode: row i of `bars` into rows/hashes, reusing the last encode's when the store row is the same. */
function _encodeRow(s, date, bars, i, prev, off, rows, hashes, sealedT, sealedH) {
  const b = bars[i]
  const j = off == null ? -1 : i + off
  // (a row that can still change is never reused: only a frozen store row proves its values)
  const same = j >= 0 && j < prev.bars.length && prev.bars[j] === b && Object.isFrozen(b)
  rows[i] = same ? prev.rows[j] : _cacheRowOf(b, date)
  if (isSealedRow(s, b)) {
    let h = same ? prev.hashes[j] : undefined
    if (h === undefined) h = rowHashOf(b)
    hashes[i] = h
    sealedT.push(b.t); sealedH.push(h)
  }
}
function _encodeSync(s) {
  const date = isDateTf(s.tf)
  const bars = s.bars
  const prev = _prevOf(s, date)
  const off = prev ? _offsetIn(prev.bars, bars) : null
  const rows = new Array(bars.length), hashes = new Array(bars.length)
  const sealedT = [], sealedH = []
  for (let i = 0; i < bars.length; i++) _encodeRow(s, date, bars, i, prev, off, rows, hashes, sealedT, sealedH)
  _keep(s, date, bars, rows, hashes)
  return { rows, meta: _metaOf(s, sealedT, sealedH) }
}
export function toCacheRows(s) { return _encodeSync(s).rows }

/** toCacheRows and encodeMeta, SLICED (2026-11-30): the same result, built in steps of at most ~PERSIST_SLICE_MS with a
 *  yield to the page between them (`yieldFn`, a macrotask by default), so a deep series' write is never one long task. */
export async function encodeForPersist(s, { sliceMs = PERSIST_SLICE_MS, yieldFn = _yieldTask, now = _nowMs, checkRows = PERSIST_SLICE_CHECK_ROWS } = {}) {
  const date = isDateTf(s.tf)
  const bars = s.bars
  const prev = _prevOf(s, date)
  const off = prev ? _offsetIn(prev.bars, bars) : null
  const rows = new Array(bars.length), hashes = new Array(bars.length)
  const sealedT = [], sealedH = []
  let t0 = now()
  for (let i = 0; i < bars.length; i++) {
    _encodeRow(s, date, bars, i, prev, off, rows, hashes, sealedT, sealedH)
    if ((i + 1) % checkRows === 0 && now() - t0 >= sliceMs) { await yieldFn(); t0 = now() }
  }
  _keep(s, date, bars, rows, hashes)
  return { rows, meta: _metaOf(s, sealedT, sealedH) }
}

/** The provenance envelope of snapshot `s`. */
export function encodeMeta(s) { return _encodeSync(s).meta }
function _metaOf(s, sealedT, sealedH) {
  return {
    v: META_VERSION, key: s.key, cacheKey: s.cacheKey, grid: s.grid,
    historyRev: s.historyRev, seriesRev: s.seriesRev, adjBasis: s.adjBasis ?? null,
    // (review of #3438, E2) optional: the epoch of historyRev, so a restored copy keeps its riseClaim (older copies: null)
    historyEpoch: s.historyEpoch ?? null,
    // (review of #3448) optional: the oldest row a SERVER answer carried (older copies: absent -> keep everything)
    serverFrom: s.serverFrom ?? null,
    // ⭐ (2026-12-09) optional: the oldest row of the name's whole series (reducer `wholeFrom`; older copies: absent -> unknown)
    wholeFrom: s.wholeFrom ?? null,
    // (2026-12-31) only while a stretch between an older copy and the first answer is still to be asked for (reducer `unaskedFrom`)
    ...(unaskedFrom(s) != null ? { fullFrom: s.fullFrom } : null),
    // ⭐ (2026-12-22) only for an entry under a series-start statement (reducer `seriesStart`): part of the record's stamp
    // (barsMerge `seriesStartStamp`), so this write REPLACES a record written before the statement, never merges into it.
    // Absent for every other entry: its meta, and so its stamp, are what they always were.
    ...(s.seriesStart ? { seriesStart: { own: s.seriesStart.own, from: s.seriesStart.from } } : null),
    // ⛔⛔ (2026-12-26, extBand.js) only for a key both sessions share, known to hold no regular-hours band (reducer
    // `extWhole`): the copy comes back as it was. Absent: an extended view's restore looks for the band (decodeEntry).
    ...(s.extWhole === true && sharedSessionKey(s.key) ? { extWhole: true } : null),
    // (review of #6538, F2) the rows carry the device mark (`d: 1`): the decode judges a band by it, never by the minutes.
    // Written only beside a marked row: every other record's bytes are what they were (a copy without one judges by its
    // minutes, once: its restore is marked whole)
    ...(sharedSessionKey(s.key) && s.bars.some((b) => b.dv === true) ? { dv: 1 } : null),
    completeThrough: s.completeThrough, verifiedThrough: s.verifiedThrough,
    // (2026-12-08, review of #4348 F2) the tail judgement the proof came with: decodeEntry restores the proof only beside it
    tailStatus: s.tailStatus ?? null,
    spans: (s.sealedSpans || []).map(([a, c]) => [a, c]), gen: s.gen,
    sealed: { t: sealedT, h: sealedH, hk: ROW_HASH_KIND },
  }
}

/** The `@hist` segment's stamp: the identity of the rows it holds (never seals). */
export function histStamp(s) {
  return { v: META_VERSION, key: s.key, cacheKey: s.cacheKey ?? null, historyRev: s.historyRev ?? null, adjBasis: s.adjBasis ?? null,
    historyEpoch: s.historyEpoch ?? null }
}

/** A `@hist` record's stamp → the identity fields of its reducer payload ({} when absent). */
export function decodeHistStamp(key, m) {
  if (!m || m.v !== META_VERSION || m.key !== key) return {}
  return { cache_key: m.cacheKey ?? null, history_rev: m.historyRev ?? null, adj_basis: m.adjBasis ?? null,
    history_epoch: m.historyEpoch ?? null }
}

/**
 * A stored record ({bars, meta?}) → the reducer payload of a mem-hit / idb-hit for `key`.
 * Without a valid envelope it is a plain local copy (rows only). With one, the identity
 * fields always ride along (the reducer checks them) and every span that still describes
 * exactly the stored rows is restored with `complete_through` capped to the surviving seals.
 */
export function decodeEntry(key, entry, { extended = null } = {}) {
  let bars = entry?.bars || []
  const m = entry?.meta
  const p = parseKey(key)
  if (!p || !m || m.v !== META_VERSION || m.key !== key) return { bars }
  // ⛔⛔ RULE 4b (2026-12-26, extBand.js) A SAVED COPY CARRYING THE REGULAR-HOURS BAND IS CUT BEFORE AN EXTENDED VIEW SEES IT.
  // Copies saved before the fix (and any saved by a regular-hours chart of a device-held key) hold a regular-hours copy's
  // rows below the server's oldest (`serverFrom`): restored, the band painted at once and was saved back for good. For an
  // extended view (`extended`, default the asking chart's session: extHours.askerExtended), the newest band day and
  // everything older go; the lake and the server's windows bring that depth in both sessions. A copy marked whole
  // (`extWhole`) is not looked at, nor any for a regular-hours view (it draws those rows right). Either way that look's
  // verdict rides along (`ext_whole`): the entry knows whether rule 1 must look again (reducer `extWhole`).
  // ⛔ (review of #6538, F2) A copy written with the device mark (`dv`) is judged by it (a band day is a day of device rows
  // alone); one written before it, by its minutes (`legacyBandRow`) and only for days reaching up to the server's oldest
  // row (`adjacent`: where the device's band always ends), once: restored, it is marked whole (reducer F1). A thin name's
  // day with no pre/post-market trade is cut only if it is the very day below the server's rows, and then once.
  // ⛔ (F4) The verdict depends on the asking chart's session: `decoded_ext` names it, so a payload decoded ahead for one
  // session is never applied for the other (persist `_hydrateMem` / `_hydrate` decode again).
  let extWhole = m.extWhole === true
  const looks = !extWhole && sharedSessionKey(key) && finite(m.serverFrom)
  const ext = looks ? (extended ?? askerExtended(key)) === true : null
  if (ext) {
    const tOf = (r) => normT(r.t, p.tf)
    const end = extBandEnd(bars, m.serverFrom, p.tf, m.dv === 1 ? { tOf, bandRow: (r) => r.d === 1 } : { tOf, bandRow: legacyBandRow, adjacent: true })
    if (end != null) bars = bars.filter((r) => normT(r.t, p.tf) > end)
    extWhole = true
  }
  const out = { bars, cache_key: m.cacheKey ?? null, history_rev: m.historyRev ?? null, series_rev: m.seriesRev ?? null,
    adj_basis: m.adjBasis ?? null, history_epoch: m.historyEpoch ?? null, server_from: m.serverFrom ?? null,
    ...(extWhole ? { ext_whole: true } : null), ...(looks ? { decoded_ext: ext } : null) }
  if (m.grid != null) out.grid = m.grid
  // ⛔ (2026-12-08, review of #4348 F2) THE PROOF COMES BACK ONLY WITH THE TAIL JUDGEMENT IT WAS SAVED WITH, AND NOT `unverified`.
  // `verified_through` of a tail the server marked `unverified` vouches for nothing (prefetch provenThroughClose), and a copy
  // saved without its tail status (older code) cannot say which it was: both come back with no proof, so they are asked.
  if (m.verifiedThrough != null && typeof m.tailStatus === 'string' && m.tailStatus !== 'unverified') out.verified_through = m.verifiedThrough
  // (2026-12-09) the whole-series mark comes back with the copy: a thin name reloaded paints whole at once, while the rows
  // restored still reach back to it (prefetch holdsWholeSeries)
  if (m.wholeFrom != null) out.whole_from = m.wholeFrom
  if (m.fullFrom != null) out.full_from = m.fullFrom
  // (2026-12-22, review of #5884 item 4) the series-start statement the copy was written under (`_metaOf`): an entry under
  // the same statement takes its rows from `from` (reducer `_copyUnder`), so a stitched symbol keeps its stitched rows
  if (m.seriesStart && Number.isSafeInteger(m.seriesStart.own)) out.saved_series_start = { own: m.seriesStart.own, from: m.seriesStart.from ?? m.seriesStart.own }
  if (m.cacheKey == null || m.historyRev == null || !Array.isArray(m.spans) || !m.spans.length) return out

  const st = { key, tf: p.tf, grid: m.grid ?? null }
  const stored = new Map()
  for (const r of bars) { const t = normT(r.t, p.tf); if (finite(t)) stored.set(t, r) }
  const times = [...stored.keys()].sort((a, b) => a - b)
  if (!times.length) return out
  const first = times[0]
  const sealedT = m.sealed?.t || [], sealedH = m.sealed?.h || []
  const want = new Map(sealedT.map((t, i) => [t, sealedH[i]]))
  // (2026-11-29) a copy written before the float-bits fingerprint (no `hk`) is verified with the string form it was
  // written with: dual read, so the deploy re-verifies nothing and fetches nothing; its next write is the new kind
  const hashOf = m.sealed?.hk === ROW_HASH_KIND ? rowHash : rowHashLegacy
  const kept = []
  for (const sp of m.spans) {
    if (!Array.isArray(sp) || !finite(sp[0]) || !finite(sp[1])) continue
    const a = Math.max(sp[0], first), c = sp[1]
    if (c <= a) continue
    const inSpan = (t) => t >= a && bucketEnd(t, st) <= c
    const have = times.filter(inSpan)
    const need = sealedT.filter(inSpan)
    if (!have.length || have.length !== need.length) continue
    let ok = true
    for (let i = 0; i < have.length && ok; i++) {
      ok = have[i] === need[i] && want.get(have[i]) === hashOf(stored.get(have[i]))
    }
    if (ok) kept.push([a, c])
  }
  if (!kept.length) return out
  out.sealed_spans = kept
  const maxEnd = Math.max(...kept.map((s) => s[1]))
  out.complete_through = finite(m.completeThrough) ? Math.min(m.completeThrough, maxEnd) : maxEnd
  return out
}

const _defaultIdle = (fn) => {
  if (typeof requestIdleCallback === 'function') return requestIdleCallback(fn, { timeout: 2000 })
  return setTimeout(fn, 0)
}

/**
 * @param {object} o
 * @param {ReturnType<import('./registry').createRegistry>} o.registry
 * @param {object} [o.io]   the cache functions (tests inject; default = the real modules)
 * @param {number} [o.debounceMs]
 * @param {(fn:Function)=>any} [o.idle]
 * @param {() => number} [o.now]
 * @param {object|null} [o.device]  the on-device bar store (deviceStore/source: {peek, read}); default
 *   = the app's, which is null while its switch (localStorage 'uct.deviceStore') is off
 * @param {(key:string)=>boolean} [o.onScreen]       a chart shows `key` (index.js: a subscriber's life cycle runs)
 * @param {(key:string)=>boolean} [o.shown]          ...and one that is SEEN: a subscriber that is not a hidden layer's (index.js;
 *                                                   default `onScreen`). What `_savedWm` / `_savedHeld` ask: `_seen`
 * @param {(key:string)=>boolean} [o.answerPending]  a server request for `key` is on its way (network.inflight)
 * @param {() => number} [o.lastInput]  ms of the page's last press or text input (the quiet gate's clock; tests pass theirs)
 * @param {() => number} [o.pressNow]   now, on `lastInput`'s clock: the PC's, as lib/pressClock's. ⛔ Never `now`, the server's
 *                                      (lib/serverClock): on a PC 48 s fast every press lay 48 s ahead of it, and each
 *                                      warm read and save was held the full bound
 * @param {number} [o.quietMs]  @param {number} [o.holdMaxMs]  the quiet gate's two bounds (inputQuiet.js)
 */
export function createPersist({
  registry, io = null, debounceMs = PERSIST_DEBOUNCE_MS, idle = _defaultIdle, now = () => Date.now(), stamp = now,
  setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (h) => clearTimeout(h), device = undefined,
  onDeviceKill = null, onScreen = null, answerPending = null, shown = onScreen,
  lakeFrom = null,   // (key) -> the first second the history lake holds of it, by the index in this page, or null (`heldFromListing`)
  steady = now,   // the steady clock (lib/serverClock steadyNow): how long ago
  lastInput = _lastPressOrInput, pressNow = () => Date.now(), quietMs = INPUT_QUIET_MS, holdMaxMs = INPUT_QUIET_HOLD_MAX_MS,
  yieldTask = nextTask,   // a later task (`_buildAhead`: a local copy's rows built ahead of its dispatch, a chunk a task)
  // (2026-12-23, review of #6230) is this page's server-clock skew known (lib/serverClock)? Read when a copy is WRITTEN
  // (`_put`: its record says `serverStamped`), never when one is read: the skew starts unknown on every page load
  skewKnown = () => serverSkewMs() != null,
} = {}) {
  // ⚡ (2026-12-02) THE INPUT-QUIET GATE (inputQuiet.js): a WARM hydrate's IndexedDB reads and every save's IndexedDB write
  // wait until the page has had no press or text input for `quietMs`, `holdMaxMs` at most. Nothing a display waits on is
  // ever held: see `hydrate` (which reads are warm, and every door that ends a held one) and `_put` (the save).
  try { ensurePressClock() } catch { /* no window: nothing presses */ }
  const gate = createQuietGate({ lastInput, now: pressNow, setTimer, clearTimer, hidden: _pageHidden, quietMs, holdMaxMs })
  /** key -> the hydrates of it in flight that something WAITS on (not warm): a warm read of the key woken meanwhile joins
   *  them instead of reading the same record a second time */
  const awaitedReads = new Map()
  /** Something waits on `key`: a held warm read of it goes now. */
  const _wakeRead = (key) => { try { gate.wake(key) } catch { /* the gate's own timer still runs */ } }
  // ⛔ THE DOORS A DISPLAY COMES THROUGH WITHOUT A HYDRATE OF ITS OWN. A held warm read has already MADE the key's entry,
  // and every first look reads only a key with NO entry (prefetch.js `if (!S().peek(key)) _hydrate(key)`): the member's
  // press onto such a key starts no read, it subscribes or pins and waits for the entry to change. So the registry tells
  // the gate: a subscriber (a chart, the handoff's waiter prefetch.watch) and a display pin (prepareForDisplay) each end
  // the key's held read at once. (hydrateMem and refreshDevice, the switch's own looks, do the same below.)
  const offSubscribe = registry.onSubscribe ? registry.onSubscribe(_wakeRead) : null
  const offAcquire = registry.onAcquire ? registry.onAcquire(_wakeRead) : null
  const IO = { memPutMonotonic, memPeekEntry, idbPutMonotonic, idbGet, idbImportPack, idbPutHistory, idbGetHistory, idbGetHistoryEntry, ...(io || {}) }
  // ⭐ THE ON-DEVICE COPY (data/deviceStore). A key with no mem record is also looked up in the device
  // store: synchronously in its recently-read cache (hydrateMem), else one worker read started BESIDE
  // the IndexedDB read (hydrate), dispatched the moment it lands. It is a LOCAL copy (DEVICE_HIT:
  // provisional / context, never persisted, the server's answer replaces or joins it under the
  // reducer's rules), so a symbol nobody opened in this browser paints without waiting on the server.
  const DEV = device === undefined ? _defaultDeviceSource() : device
  // ⛔ THE ONE GATE EVERY DEVICE READ OF THE STORE GOES THROUGH (hydrateMem, hydrate, refreshDevice, _deviceAgain): a
  // key whose cache-tf the device serves (deviceStore/tfs.SERVED_TFS: D and the intraday session grid). Never W or M
  // (review of #2537, H1: derived from the device's D window they lacked the period in progress and the depth): such a
  // key is never asked of the device, whatever source this store holds, and behaves exactly as with the store off.
  // (2026-12-10) ...or, with the extended-hours packs on, the copy of both sessions an extended view reads (extHours.js)
  // ⛔ `key`: WHOSE SESSION. The read is the one the chart that asks shows, taken when it asks (never at the end of a wait:
  // another chart may have asked the same key meanwhile).
  const _devTf = (p, key = null) => (!!DEV && !p.window ? deviceTfOf(p.cacheTf, key) : null)
  const _devKey = (p) => _devTf(p) != null
  /** Does the entry carry a stamp a save wrote (persist's envelope: identity, a seal, a completeness claim)? A
   *  saved answer of the BarStore's always does (the server sends cache_key, bar_contract.py). */
  const _stamped = (s) => s.cacheKey != null || s.historyRev != null || s.completeThrough != null
    || !!(s.sealedSpans && s.sealedSpans.length)
  const _empty = (s) => !s.bars.length && !s.developing
  /** A held LOCAL copy with no stamp and no forming bar: the store can read no claim off it. ⚠️ That is WIDER
   *  than "the pack's rows": it is the universe pack's rows read back from IndexedDB, the lake's newest bars,
   *  AND a full server answer a legacy writer saved without an envelope (utils/prefetchBars, useLegacyChartBars;
   *  barsIDB drops the envelope when another writer touches a record). Nothing here can tell those apart, so the
   *  join below is held to rules that are safe for all three (`_joinRefused`), not to a guess at which it is. */
  const _claimless = (s) => !s.restSeen && !s.developing && !_stamped(s)
  /** ⛔ (2026-12-21, the A/B rig's pre-market "stub": 16 charts on 12-21 07:00-10:00Z, `{why:'forming', tail:None, dev:09:00Z,
   *  last:Fri 20:30Z}`, painted from the server 1.8-3.8 s late) AN ENTRY HOLDING ONLY A LIVE FORMING BAR IS NOT A COPY. From
   *  04:00 ET the stream opens a pre-market bucket (a push, or a tick: reducer applyPush / applyTick) on a key subscribed
   *  before any history landed; with no closed row and no stamp, the entry holds nothing the device copy could contradict.
   *  Read as a saved copy's forming bar ('forming', below) it shut every device copy out, and the regular-hours chart, all
   *  of it on the device, waited for the server. The device copy seeds beneath it like an empty entry's, and the live bar
   *  stays the live feed's (reducer _applyLocal: a device copy never drops a live bar). A LOCAL forming bar (a save's) is
   *  still refused as before. */
  const _liveStub = (s) => !!s && !s.restSeen && !s.bars.length && !!s.developing && !_stamped(s)
    && (s.developing.src === DEV_SRC.PUSH || s.developing.src === DEV_SRC.TICK)
  /** One device read of `p`'s key. `urgent` (the member's own ask: a key press, the chart on screen) goes ahead of
   *  every background read (deviceStore/client.js, TWO LANES); a warm passes nothing and waits its turn. */
  // `newerThan` (review of #2558, P4-L2): the `through` of the copy the entry holds, when the read is to bring it FORWARD:
  // the device client then never answers it from its recently-read cache with a copy no newer than that one.
  const _devRead = (p, tf, urgent, newerThan = null) => {
    const r = !Number.isFinite(newerThan) ? (urgent === true ? DEV.read(p.sym, tf, { urgent: true }) : DEV.read(p.sym, tf))
      : DEV.read(p.sym, tf, urgent === true ? { urgent: true, newerThan } : { newerThan })
    // (2026-12-12, `dWaits`) the device has answered for this daily key, a copy or none
    if (String(tf) === 'D') { const done = () => _dAnswer(p.sym); try { r?.then?.(done, done) } catch { done() } }
    return r
  }
  /**
   * ⭐ (2026-12-12, the extended-hours sweep: SF's daily chart drew a copy saved in this browser, then the device's copy joined
   * and changed 77 candles by half-cents: the saved copy predated the server's 4-decimal history) A SAVED DAILY COPY WAITS
   * FOR THE DEVICE'S ANSWER, the D twin of `_savedWm`. Where the device serves D and will be asked beside the saved copy
   * (`_deviceMay`), the chart (useBarSnapshotBars) and the switch (prefetch.dailyCopyRefused) do not paint the saved copy
   * until the device has answered for the symbol (a copy, which joins or replaces it by the rules below, or none): the
   * device's copy is the server's own rows, proven that night, and a read is a few ms. ⛔ Never for a symbol the device names
   * absent, a copy a chart already shows (the chart's rule), or a key released (`releaseWm`: NO ANSWER NEVER MEANS NO CHART).
   */
  const _dAnswered = new Set()
  // (TERM-033, lib/swallowedFetch.census) A read for `wholeStart` that FAILED: a miss, and COUNTED, so a page whose device reads
  // fail says so instead of reading like a device that holds no whole copy.
  let _startReadFailures = 0
  const _startReadFailed = () => { _startReadFailures += 1; return null }
  const _dAnswer = (sym) => {
    const S = String(sym || '').toUpperCase()
    if (!S || _dAnswered.has(S)) return
    _dAnswered.add(S)
    if (_dAnswered.size > 5000) _dAnswered.delete(_dAnswered.values().next().value)
  }
  const _dWaits = (key) => {
    const p = parseKey(key)
    if (!DEV || !p || p.window || p.tf !== 'D' || !_devKey(p) || deviceStoreKillSeen()) return false
    if (_dAnswered.has(String(p.sym).toUpperCase())) return false
    const s = registry.peek(key)
    if (!s || s.restSeen || s.source === 'device' || s.deviceRows === true || _empty(s) || !_deviceMay(s)) return false
    try { if (DEV.isAbsent?.(p.sym, 'D') === true) return false } catch { /* asked as any other */ }
    const at = _wmReleased.get(key)
    return !(at != null && now() - at < WM_RELEASE_MS)
  }
  /** Is a device READ worth making for this entry? Nothing held, only a device copy (it moves its own copy
   *  FORWARD: review of #2189, a copy warmed at 09:35 must not paint its 09:35 bars at 15:55), or a copy with no
   *  claim, which a FRESH device copy may join (`_joinRefused` decides when the copy is in hand). */
  const _deviceMay = (s) => !s || (!s.restSeen && (_empty(s) || s.source === 'device' || _claimless(s) || _liveStub(s) || _savedWm(s)))
  /**
   * ⭐ (2026-12-10) A SAVED W / M COPY NEVER KEEPS THE DEVICE'S OUT. A weekly or monthly copy saved in this browser has no
   * currentness rule of its own (the daily's is prefetch.dailyCopyRefused): it painted at once however old, and the server's
   * answer then changed the candles (a sweep: weeks frozen as their first day). The device's W / M copy is the server's own
   * rows, proven that night and carried through the last minutes (deviceStore/resample.composeServed). So it is read
   * beside a saved copy NO CHART SHOWS, and joins or replaces it by the rules below. Reads of W / M off (tfs.js): the
   * device is never asked, and nothing here changes.
   * ⛔ ...OR ONE A CHART IS ON AND REFUSES TO PAINT (deviceStore/fresh.savedWmBehind, the chart's own rule): on a timeframe
   * press or a page load the chart has the key before any copy lands, and the refused copy kept the device's out.
   */
  const _savedWm = (s) => {
    if (!s || !(s.tf === 'W' || s.tf === 'M') || s.restSeen || s.source === 'device' || _empty(s)) return false
    if (savedWmBehind(savedAt.get(s.key) ?? null, now())) return true
    return !_seen(s.key)
  }
  /**
   * ⭐ (2026-12-11, a sweep after hours with the W / M packs on: 85 switches painted partly from the device and were still
   * slow, 27 of them because the device's good copy was never ASKED, a saved copy holding the key) "A CHART SHOWS IT" MEANS
   * A MEMBER CAN SEE IT. The rule exists so a copy on screen is never replaced under the member (a second paint). A hidden
   * double-buffer layer holds the row ahead (set on a row's press, or as a ticker is typed) and is seen by nobody, so it
   * shuts no device read out: its subscribe's own read (index.js `_start`, urgent) joins the copy while the layer is
   * hidden, long before the press; the layer draws the joined copy at once, its feed marking a saved copy turned the
   * device's as PROMPT (useBarSnapshot `promptChange`, boardVisibility.forwardWhileCurrent), and the press flips to it. A key
   * a shown chart holds too is seen (index.js counts `shown` per key, the hidden layers' subscriptions left out).
   * (Every other "a chart holds it" rule here, `_joinWaits` and the answer's own, still counts hidden layers: `onScreen`.)
   */
  const _seen = (key) => { try { return !!(shown && shown(key) !== false) } catch { return true } }
  /**
   * ⛔⛔ (2026-12-30, ZNB; reducer `_disputes`, pressSwitch `priceDispute`) WHERE THE DEVICE'S COPY AND A SAVED ONE DISAGREE ON THE
   * PRICES, NEITHER IS DRAWN BEFORE THE SERVER HAS ANSWERED. What the payload of either says a dispute does: 'wait' (that), or, on a
   * key a member sees, 'keep': what is drawn stays and the newcomer is refused. Nothing with the switch off: the entry is then the one
   * it was before the rule existed.
   */
  const _disputeOf = (key) => (pressPriceDisputeOn() ? { on_dispute: _seen(key) ? 'keep' : 'wait' } : null)
  /** Does a copy that a rule below holds back disagree with the entry's rows of the other kind? Then the reducer is given it all the
   *  same: those rules read which of the two is the newer, and that says nothing of the prices. Never on a key a member sees. */
  const _apart = (key, held, rows, tf) => !!held && !held.restSeen && pressPriceDisputeOn() && !_seen(key) && copiesDisagree(rows, held.bars, tf)
  /**
   * ⭐ (2026-12-09, the whole-feed ledger's biggest miss bucket, "local copy held", 29 records: `LATE MWG 60 idb ... 5
   * commit+92ms rest/ext:ok pre=held:idb gate=route:prepare`) A SAVED COPY THE SWITCH VOUCHES IS BEHIND. A stamped saved
   * answer, or one holding its own forming bar, shuts the device read out (`_deviceMay`), so the device's good copy was
   * never in hand and the switch waited for the server. The member's own ask (`urgent`) whose caller says the copy is
   * BEHIND THE CLOCK (`behind`: prefetch's `_behindClock`, the handoff's measure, on the session grid; persist never
   * judges the clock itself) reads it now. Whether the copy joins is still `_joinRefused`'s (fresh, newer) and the
   * reducer's (one price basis over the shared rows), and the switch judges the result by every paint rule.
   * An intraday saved copy (no server answer this life, not the device's, not empty) that NO CHART SHOWS (`onScreen`:
   * there a join would be a second paint over the first). Asked at the read's start AND again when the copy lands.
   */
  const _savedHeld = (s) => {
    if (!s || s.restSeen || s.source === 'device' || _empty(s) || !isIntradayTf(s.tf)) return false
    return !_seen(s.key)
  }
  /** (2026-12-13) Does saved W / M copy `tail` (a decoded payload) end on an older period than the entry `held` (its newest
   *  bar or forming bar)? The device copy's rule for superseding a saved one (reducer `_deviceOverSaved` 'wm'), asked the
   *  other way round: a saved copy behind the device's never overwrites it. */
  const _wmEndsBefore = (tail, held, tf) => {
    const raw = tail?.bars?.length ? tail.bars[tail.bars.length - 1] : null
    const last = raw ? normT(raw.t ?? raw.time, tf) : NaN
    const top = Math.max(held.bars.length ? held.bars[held.bars.length - 1].t : -Infinity, held.developing ? held.developing.t : -Infinity)
    return Number.isFinite(last) && last < top
  }
  /** (2026-12-10) does this browser run the device store, serve W / M from it, and hold their packs? */
  const _wmHere = (p) => {
    if (!DEV || !p || !(p.tf === 'W' || p.tf === 'M') || !_devKey(p) || deviceStoreKillSeen()) return false
    try { return DEV.packsHere?.(p.tf) !== false } catch { return false }
  }
  // the keys whose old saved W / M copy is shown after all, for a while: `releaseWm` (below)
  const _wmReleased = new Map()
  const WM_RELEASE_MS = 60_000
  const _devEq = (a, b) => !!a && !!b && a.t === b.t && a.o === b.o && a.h === b.h && a.l === b.l && a.c === b.c && a.v === b.v
  /** Does the device's copy `got` decide about its own span (reducer `own_span`)? One of both sessions: `uct.press.deviceSpan`. One of regular hours:
   *  `uct.press.deviceRegular`, where the nightly files write rows (5m, 1h, D); the other timeframes of a day: `uct.press.deviceSaved`. */
  const _ownSpan = (got, p) => (got.eth === true ? pressDeviceSpanOn() : _FILE_TFS.has(String(p.tf)) ? pressDeviceRegularOn() : isIntradayTf(p.tf) && pressDeviceSavedOn())
  /** The rows of `before` that `got` is asked about: without the intraday ones only the nightly file has in the copy's span (reducer `withoutFileAlone`). */
  function _heldFor(before, got, p) {
    if (before.developing || !isIntradayTf(p.tf) || !namesNoAnswer(before) || !_ownSpan(got, p)) return before.bars
    const span = ownSpanOf(normT(got.rows[0].t, p.tf), got.through, got.builtAt)
    return span ? withoutFileAlone(before.bars, got.rows, span, before, got.eth !== true) : before.bars
  }
  /**
   * ⭐ (2026-11-21) THE JOIN: a device copy landing on a held copy that is not its own. Every universe symbol holds
   * the daily pack's ~300 rows in IndexedDB once the pack is ingested, and that read answers in a few ms: it took
   * the key first (or joined the device copy a moment later, making the entry 'idb'), and the device copy was then
   * never consulted (devgates 2026-11-21: 3 of 14 typed switches painted from the device, the three made while the
   * pack was still being written). A device copy now joins such a copy under the reducer's bulk rules (applyLocal:
   * only where the rows they share prove one price basis, never across a hole), and the key is the device's.
   * Returns null when it may, else the rule that refuses (seeding an empty entry and the device moving its own
   * copy forward are not joins: null). ⛔ In the reducer an incoming local row REPLACES a held one of the same
   * bucket, and the merged entry is judged under the device's stamp, so a join is refused unless ALL of:
   *   answered  no server answer holds the key
   *   stamped   the held copy carries no stamp (a saved answer of the BarStore's: its own paint rule, may be deeper)
   *   forming   it holds no forming bar, or only the device's own (`ownDev`: a saved copy that joined a device
   *             copy mid-session leaves the device's forming bar in place); a saved copy's own forming bar is as
   *             old as its save
   *   not-fresh the device copy is fresh by its stamp (deviceStore/fresh.js): only then are its rows the ones to
   *             overwrite a held bucket with. A seed that stops short of its as-of close (engine 'seed-short') is
   *             never fresh, so its last row, caught while forming, can never replace a complete bucket the lake
   *             or the pack holds (review of #2407)
   *   held-newer the held copy's tail is not newer than the device copy's last row, so the merged tail IS the
   *             device's and every rule that reads the entry as the device's (status, fresh.js, the handoff's
   *             behind-the-clock rule) is reading the copy its stamp describes
   */
  function _joinRefused(before, p, got, ownDev, vouched = false) {
    if (!before) return null
    if (before.restSeen) return 'answered'
    if (_empty(before) || before.source === 'device') return null
    if (_liveStub(before)) return null                   // only a live forming bar: seeded beneath it (`_liveStub`)
    // ⭐ (2026-12-05) ...UNLESS THE SAVED ANSWER IS BEHIND THE DEVICE COPY. A returning member's browser holds a saved
    // answer for every ticker they opened on an earlier day, and it took the key: the device's fresh copy was refused
    // ('stamped'), the saved one did not paint (behind the session), and the switch waited for the server (measured on a
    // returning profile: 6 of 20 late first visits, 73-369 ms). A saved answer whose newest row is OLDER than the device
    // copy's is joined like any other local copy: only by a fresh device copy, only with no forming bar of its own, and
    // the reducer joins them only where the rows they share prove one price basis. One that is as new stays its own.
    const stamped = _stamped(before)
    // ⭐ (2026-12-10) ...AND ONE ALREADY HOLDING THE DEVICE'S ROWS (`deviceRows`: the lake or a saved copy joined them and gave
    // the entry its name) is the device moving its own rows forward, on a read the switch vouched: the saved copy's stamp and
    // depth were judged at that join. Its forming bar goes only to a copy complete at least to when that bar was read.
    const own = vouched === true && before.deviceRows === true
    if (!deviceCopyFresh(got.through, p.tf, now(), { extended: got.eth === true })) return stamped ? 'stamped' : 'not-fresh'
    const last = normT(got.rows[got.rows.length - 1].t, p.tf)
    // ⭐ (2026-12-09) A SAVED COPY'S OWN FORMING BAR IS AS OLD AS ITS SAVE: on a copy the switch vouched is behind
    // (`vouched`, _savedHeld) it is REPLACED where the fresh device copy holds that bucket CLOSED (its last closed row at or
    // past it: the device's own word that the bucket ended), and only a bar the save left (LOCAL, never ticked by a live
    // trade): the reducer drops such a bar on a device copy (applyLocal) and the device's complete bucket stands. Any other
    // forming bar refuses, as before (the device's own, `ownDev`, is not this case).
    if (before.developing && !_devEq(before.developing, ownDev)) {
      const dv = before.developing
      const closedLast = Number.isFinite(got.formingT) && normT(got.formingT, p.tf) === last
        ? (got.rows.length > 1 ? normT(got.rows[got.rows.length - 2].t, p.tf) : -Infinity) : last
      const replaced = (vouched === true && isIntradayTf(p.tf) && dv.src === 'local' && !dv.ticked && closedLast >= dv.t)
        // (2026-12-10) ...and a saved W / M copy's week or month in progress, as old as its save, by the FRESH device copy's own
        // (`last`: built from today's minutes, the same bucket or a newer one)
        || (_savedWm(before) && dv.src === 'local' && !dv.ticked && last >= dv.t)
        || (own && dv.src === 'local' && !dv.ticked && last >= dv.t && Number.isFinite(dv.seenAt) && got.through >= dv.seenAt)
      if (!replaced) return stamped ? 'stamped' : 'forming'
    }
    // ⭐ (2026-12-05) THE TAIL THE DEVICE COPY IS HELD TO IS THE HELD COPY'S NEWEST REGULAR-SESSION ROW. The device packs
    // hold the regular session only; a held intraday copy (the lake's rows, a saved answer) ends with that day's
    // after-hours rows, so its tail read "newer" than a device copy complete through the same close and every such key
    // refused it ('held-newer' / 'stamped', measured: held 17 rows 12-04 09:00..12-05 00:00 UTC against a device copy
    // ending 12-04 20:30). Rows after the close are not rows the device copy could hold or replace: the join keeps them.
    // Only where the device copy vouches past them (`through`), and never a forming bar.
    // (2027-01-02, `uct.press.deviceSpan` / `deviceRegular`) ...nor is a candle that only the nightly file has in the copy's span, after the name's last trade
    let held = before.bars
    const newest = () => Math.max(held.length ? held[held.length - 1].t : -Infinity, before.developing ? before.developing.t : -Infinity)
    let tail = newest()
    if (tail > last) { held = _heldFor(before, got, p); tail = newest() }
    // ⛔ (2026-12-13, the 12-13 sweeps: 318 'held-newer' and 291 'stamped' refusals in three 15-minute runs) ...AND THE POST-MARKET
    // OF THE DEVICE COPY'S OWN LAST SESSION IS ALWAYS AFTER ITS CLOSE. A regular-hours copy's stamp is UTC midnight after its
    // as-of day (deviceStore/engine.js `_serve`): 20:00 ET in summer, but 19:00 ET in winter, so a saved extended answer of
    // that evening, its last hour 19:00-19:55 ET, read past the stamp and refused the device copy every winter night.
    // Rows of the device copy's last session at or after its 16:00 ET close are not rows it could hold, whatever the season.
    const postClose = (t) => etDateOf(t) === etDateOf(last) && etMinuteOfDay(t) >= RTH_CLOSE_MIN
    // (a copy of both sessions could hold them: one that lacks a row the held copy has is not joined)
    if (isIntradayTf(p.tf) && got.eth !== true && !before.developing && tail > last && Number.isFinite(got.through) && (tail < got.through || postClose(tail))) {
      let i = held.length - 1
      while (i >= 0 && held[i].t > last && !isRthBar(held[i].t)) i--
      if (i < 0 || held[i].t <= last) tail = i < 0 ? -Infinity : held[i].t
    }
    // ⭐ (2026-12-05) ...OR AS NEW AND NO DEEPER. A ticker opened earlier the same evening leaves a saved answer that ends on
    // the device copy's own last row and holds the answer's first page only (measured on a returning profile: 16, 77, 104
    // and 144 rows on keys whose device copy held 616 to 1,138). It took the key, was short of the view, and the switch
    // waited for the server with the whole view on the device (5 of 10 late first visits, 105-280 ms). A saved answer that
    // ends where the device copy ends and starts no earlier holds nothing the device copy lacks: joined like one behind it.
    // One that is deeper stays its own (its own paint rule).
    if (stamped && !own) {
      if (last > tail) return null
      const first = before.bars.length ? before.bars[0].t : Infinity
      if (last === tail && normT(got.rows[0].t, p.tf) <= first) return null
      // ⭐ (2026-12-13, the 12-13 sweep: ~12 charts painted a saved copy of 3,000 rows ending on the device copy's own last row,
      // and the server's answer then changed bars the device copy held right: mostly volume rewritten since the save) ...OR
      // AS NEW, DEEPER, AND OF AN OLDER HISTORY THAN THE DEVICE PACK'S BUILD (reducer `deviceBuiltSince`: the saved copy's
      // history_rev, 0.7-5.5 days old there, against the build's time). The device's rows are the server's as of the build:
      // they REPLACE the bars the two share and the deeper saved rows stay (reducer `_deviceOverSaved` 'built', only where
      // the shared rows prove one basis). In hand within the hydrate's own wait: no request before the paint.
      return last === tail && (deviceBuiltSince(got.builtAt, before) || _builtAfterSave(before.key, got, p.tf)) ? null : 'stamped'
    }
    if (!(last >= tail)) return 'held-newer'
    return null
  }
  /**
   * ⭐ A JOIN ONTO A CHART ALREADY SHOWING THE LAKE'S ROWS, WITH ITS ANSWER ON THE WAY, WAITS FOR IDLE (2026-11-23, the
   * live-session read of the device store). The key press asks the device for the new symbol at once (prefetch.deviceWarm),
   * and the chart's subscribe asks again (index.js _start -> hydrate). For a key holding only the history lake's rows the
   * copy lands 1-20 ms later and JOINS them: its rows built (deviceStore/source.js) and merged over thousands of lake rows
   * (DEVICE_HIT), and when the switch has already committed on the lake's rows that work re-renders the chart inside the
   * press-to-frame window, moments before the server's answer, already on its way, refuses or replaces the device's rows
   * anyway (`_joinRefused` 'answered'). So exactly that case runs at idle: the entry is the LAKE's, no answer holds it, a
   * chart shows the key (`onScreen`) and a server request for it is in flight (`answerPending`). At idle the copy is
   * judged again on the entry then (an answer that landed first refuses it). Never a seed of an empty entry (a cold
   * key's device copy is its first frame, at once, as always), never a key no chart shows yet (a switch waiting on it
   * may paint the device copy), never the device moving its own copy forward or re-joining a saved copy (_deviceAgain:
   * the source is not the lake). Only with a device source: never with the store off.
   */
  function _joinWaits(key, before) {
    if (!before || before.restSeen || before.source !== 'lake') return false
    try { return onScreen?.(key) === true && answerPending?.(key) === true } catch { return false }
  }
  /** key → the device copies whose join waits for idle (_joinWaits), in arrival order. Bounded by the keys a chart shows
   *  with a request in flight: each is run at idle or, when the key's answer can keep some of it, by `flushJoins` just
   *  before that answer. */
  const joinsWaiting = new Map()
  function _runWaiting(key, job) {
    const list = joinsWaiting.get(key)
    const i = list ? list.indexOf(job) : -1
    if (i < 0) return                                    // already run (the answer's flush came first)
    list.splice(i, 1)
    if (!list.length) joinsWaiting.delete(key)
    try { _deviceHit(key, job.p, job.gen, job.got, job.ownDev, true) } catch { /* a device copy is optional */ }
  }
  /**
   * ⭐ A WAITING JOIN GOES RIGHT BEFORE ITS KEY'S ANSWER WHEN THAT ANSWER CAN KEEP SOME OF IT (review of #2615, item 1). An
   * answer that LAGS the device copy (its tail older than the copy's newest complete bucket: seal lag at a bucket roll, a
   * stale-while-revalidate serve) landing before idle made the waiting join refuse ('answered'), so the device's vouched
   * newer candle was lost until the stream or the next poll: the hole of seconds #2558 P4-L3 closed (reducer applyRest: the
   * first answer keeps the device rows newer than itself whose bucket ends by the copy's stamp). The network calls this
   * just before it dispatches the key's answer, with the answer (index.js `beforeAnswer`), in the same task, so such a
   * join and the answer reach the chart together and P4-L3 applies as on master.
   * ⛔ ONLY A JOIN THE ANSWER CAN KEEP SOME OF (J2, J10). A CURRENT answer (the common case: its forming bar is the
   * clock's bucket) keeps nothing of the copy, and joining it first spent exactly the join #2615 moved off the key path,
   * plus a device render the answer overwrote in the same task. A job the answer cannot keep stays queued and is judged
   * again at idle (refused 'answered' once the answer holds the key; joined if the answer never landed).
   * A key with nothing waiting: one Map lookup. With the store off this function does not exist (J0).
   */
  function flushJoins(key, answer) {
    const list = joinsWaiting.get(key)
    if (!list) return
    const st = registry.peek(key)
    if (!st) return
    for (const job of list.slice()) if (_answerKeeps(answer, job.got, st)) _runWaiting(key, job)
  }
  const _rowT = (r, tf) => { const t = r ? normT(r.t ?? r.time, tf) : NaN; return Number.isFinite(t) ? t : -Infinity }
  /**
   * Can the first answer `answer` keep a row of the waiting copy `got` (reducer applyRest P4-L3: a device row newer than
   * the answer's newest row whose bucket ends by the copy's stamp)? Read without the copy's rows (deviceStore/source.js
   * builds them lazily, and a copy the answer cannot keep should cost none): every row newer than the answer's newest
   * starts at or after the end of that row's bucket, and `bucketEnd` is monotone, so a kept row needs the bucket right
   * after the answer's newest to end by the stamp. A NECESSARY condition: which rows stay is still the reducer's call.
   * The answer's newest row is its last bar or its forming bar, whichever is later (applyRest `newestIn`), in the frame
   * applyRest reads the answer in (`answerFrame`: the server's grid when it names one). An answer with no rows, or a copy
   * with no stamp (it vouches for nothing), is not flushed.
   * ⛔ AND THE COPY MUST HOLD A ROW NEWER THAN THE ANSWER'S NEWEST (review of #2620, J11). Outside the session the copy's
   * stamp is the FEED's (the device applied minutes up to the evening), not the key's session, so the stamp test alone
   * passes for every answer and the flush spent the join #2615 moved off the key path on a copy with nothing newer to
   * keep. `lastT` (deviceStore/source.js) names the copy's newest row without building its rows; a hit without it
   * (none from the device source) keeps the stamp test alone.
   */
  function _answerKeeps(answer, got, st) {
    const frame = answerFrame(st, answer || {})
    const rows = Array.isArray(answer?.bars) ? answer.bars : null
    const newest = Math.max(_rowT(rows?.length ? rows[rows.length - 1] : null, frame.tf), _rowT(answer?.developing, frame.tf))
    if (!Number.isFinite(newest) || !Number.isFinite(got?.through)) return false
    if (got.lastT != null && !(_rowT({ t: got.lastT }, frame.tf) > newest)) return false
    return bucketEnd(bucketEnd(newest, frame), frame) <= got.through
  }
  /**
   * (2026-12-10, diagnostics) WHY THE DEVICE'S COPY DID NOT TAKE A KEY: what became of each of the last few copies offered to
   * it, oldest first: {at, why, vouched, through, last, tail, dev}. why: 'joined' | a rule of _joinRefused ('answered' |
   * 'stamped' | 'not-fresh' | 'forming' | 'held-newer') | 'shown' | 'idle' | 'same' | 'killed' | 'not-whole' | 'reducer' (it
   * changed nothing) | 'gen' (the reducer refused it: a read begun in an earlier generation of the key) | 'kept:<source>' (it changed the entry, which stayed another's) | 'no-copy' (the device has none) |
   * 'not-asked' (the copy held shuts the read out) | 'evicted' (the key was dropped while the read was out) |
   * 'disputed' (2026-12-30: it and a saved copy, `saved`, disagree on the prices; also every copy offered until the server has answered) |
   * 'replaced:<source>/<invalidatedFor>' (2026-12-13: a saved copy's dispatch took the key from the device copy; `saved`, _savedOf). `through` / `last`: the device copy's; `tail` / `dev`: the held copy's
   * newest closed and forming bar. Decides nothing. Kept only for a tester (deviceStore/diag.js deviceDiagOn, read once).
   */
  const trail = DEV && deviceDiagOn() ? new Map() : null
  const _note = (key, why, got = null, before = null, vouched = false, saved = null) => {
    if (!trail) return
    const list = trail.get(key) || []
    trail.delete(key)
    list.push({ at: _nowMs(), why, vouched, through: got?.through ?? null, last: got?.lastT ?? null, tail: before?.bars?.length ? before.bars[before.bars.length - 1].t : null, dev: before?.developing?.t ?? null, ...(saved ? { saved } : {}) })
    if (list.length > 6) list.shift()
    trail.set(key, list)
    if (trail.size > 300) trail.delete(trail.keys().next().value)
  }
  /**
   * (2026-12-13, diagnostics) WHAT A SAVED COPY IS, on the note that names it (`saved`): where its rows start and end, how
   * many, its stamp (cacheKey / historyRev / completeThrough), its sealed spans ([count, first start, last end]) and its own
   * forming bar ({t, src}), its source, and whether the device's rows are still in it (`deviceRows`: a join keeps them). The 12-12 extended-hours sweeps: 54 typed switches whose device copy joined,
   * then lost the key to a saved copy ('stamped') that ended on the same row; no rail made from what the trail said
   * reproduces it. Null without a tester's trail. Decides nothing.
   */
  const _savedOf = (s) => {
    if (!trail || !s) return null
    const sp = s.sealedSpans && s.sealedSpans.length ? s.sealedSpans : null
    return { source: s.source ?? null, deviceRows: s.deviceRows === true, first: s.bars?.length ? s.bars[0].t : null, last: s.bars?.length ? s.bars[s.bars.length - 1].t : null,
      n: s.bars?.length ?? 0, cacheKey: s.cacheKey ?? null, historyRev: s.historyRev ?? null, completeThrough: s.completeThrough ?? null,
      sealed: sp ? [sp.length, sp[0][0], sp[sp.length - 1][1]] : null, forming: s.developing ? { t: s.developing.t, src: s.developing.src ?? null } : null }
  }
  /** (diagnostics) A saved copy's dispatch (`kind`: 'mem' | 'idb') took away a key the DEVICE copy held: noted as
   *  `replaced:<source>/<invalidatedFor>`, with what the key holds now (`saved`). */
  const _noteReplaced = (key, before, kind, landed = null) => {
    if (!trail || !before || before.source !== 'device' || before.restSeen) return
    const after = registry.peek(key)
    if (!after || after === before || after.source === 'device') return
    // (a dispute over the prices leaves no row to describe: `saved` is then the copy as it landed)
    const l = after.priceDispute && landed?.bars?.length ? landed : null
    const rowT = (i) => normT(l.bars[i].t ?? l.bars[i].time, after.tf)
    _note(key, `replaced:${after.source ?? kind}/${after.invalidatedFor ?? '-'}`, null, before, false, !l ? _savedOf(after)
      : { source: kind, deviceRows: false, first: rowT(0), last: rowT(l.bars.length - 1), n: l.bars.length, cacheKey: l.cache_key ?? null, historyRev: l.history_rev ?? null })
  }
  /** key → `through` (unix s) of the device copy the entry holds: how far it is complete (deviceStore
   *  fresh.js / prefetch.devicePaints read it). Bounded, oldest out. */
  const devThrough = new Map()
  /** ⭐ (zero-network PR 3.2) key → the first bar's time of a device copy that is the symbol's WHOLE served series
   *  (deviceStore/source.js `wholeFrom`: the full-depth daily pack). `deviceWhole` reads it against the entry as it is NOW,
   *  so an entry rebuilt since (another basis, an eviction) that no longer starts there is due its history again. Bounded. */
  const wholeFirst = new Map()
  /** (2026-12-07) key → the first bar's time of a device copy that is EVERY regular-session bar the server can serve of
   *  the symbol (deviceStore/source.js `rthWholeFrom`). `deviceRthWhole` reads it against the entry as it is NOW. Bounded. */
  const rthFirst = new Map()
  /** ⭐ (2026-12-30) key → the first regular-session bar of the symbol's series, as the pack names it, for a symbol LISTED on that
   *  bar's day (deviceStore/source.js `rthListed`): nothing older exists. Noted from every copy the device offers, one the
   *  server's answer refused included, and taken back when a newer one names the series without the listing (a night's pack whose
   *  daily series begins earlier). `heldFromListing` reads it. Bounded. */
  const listedFirst = new Map()
  /** (2027-01-01) symbol → the first day ('YYYY-MM-DD') of its whole daily series, by the newest device copy offered. Bounded. */
  const firstDay = new Map()
  /**
   * ⭐ A NEWER RE-READ THAT FOUND NOTHING IS NOT ASKED AGAIN AT ONCE (review of #2565, P6-L1). key → {through, at}: the held
   * copy's stamp a `newer` read was asked against, and when it answered "nothing newer". The device applies a minute's frame
   * on the feed's schedule (lib/minuteFrames/consumer: the minute's end + 7 s + up to 3 s, then every 2 s until it is
   * there), so its copy changes at most about every 2 s while a frame is landing; a held arrow asked every press. The same
   * key against the same held stamp is not asked newer again within NEWER_RETRY_MS; a newer held copy or another key asks at
   * once. Bounded, oldest out. Nothing reaches the device client for a skipped ask (its lanes are untouched).
   */
  const newerMiss = new Map()
  const _noteMiss = (key, through) => {
    newerMiss.delete(key)
    newerMiss.set(key, { through, at: steady() })
    if (newerMiss.size > 1000) newerMiss.delete(newerMiss.keys().next().value)
  }
  /** ⛔ (2026-12-30) THE EXTENDED COPIES' OWN OFF SEEN ON THIS PAGE (deviceStore/ethSwitch.onEthOff, told once by the device
   *  client's beat): what a kill does below, for the entries that hold THEIR rows alone (`deviceExt`). Nothing is blanked,
   *  and every other device copy goes on. */
  const offEth = DEV ? onEthOff(() => {
    const keys = registry.keys().filter((k) => { const s = registry.peek(k); return !!s?.deviceRows && s.deviceExt === true })
    for (const k of keys) registry.dispatch(k, { type: ACTION.DEVICE_KILLED, key: k })
    try { onDeviceKill?.(keys) } catch { /* a re-ask is a speed-up only */ }
  }) : null
  /** ⛔ A KILL SEEN ON THIS PAGE (review of #2565, P6-L2; lib/chartSpeed.onDeviceStoreKill, told once by the device client's
   *  beat). Every entry holding device rows: its stamp vouches for nothing (DEVICE_KILLED: a first answer keeps none of
   *  them newer than itself), and the store re-asks the server for it now (`onDeviceKill`: the network's kick, which only a
   *  key a chart is on takes), so a chart already showing a device copy gets the answer's rows instead of waiting for its
   *  next poll. Nothing is blanked. Only with a device source: never with the store off. */
  const offKill = DEV ? onDeviceStoreKill(() => {
    const keys = []
    for (const k of registry.keys()) {
      const s = registry.peek(k)
      if (!s?.deviceRows) continue
      registry.dispatch(k, { type: ACTION.DEVICE_KILLED, key: k })
      keys.push(k)
    }
    try { onDeviceKill?.(keys) } catch { /* a re-ask is a speed-up only */ }
  }) : null
  /** (2026-12-29) key → the day the device said the server holds no row of for the ticker (`noDayRow`), of the copy the entry holds:
   *  written and given back with its `through`, never without it (`_noteDev`). */
  const devNoDay = new Map()
  const _noteDev = (key, through, noDay = null) => {
    if (typeof noDay === 'string') devNoDay.set(key, noDay); else devNoDay.delete(key)
    devThrough.delete(key)
    devThrough.set(key, Number.isFinite(through) ? through : null)
    if (devThrough.size > 1000) { const old = devThrough.keys().next().value; devThrough.delete(old); devNoDay.delete(old) }
  }
  /** (2026-12-23) key → when the pack of the device copy the entry holds was BUILT (epoch ms, deviceStore/source.js
   *  `builtAt`), or null: what `_savedBeforeBuild` holds a saved W / M copy to. Written once a whole copy is the entry's
   *  (`_deviceHit`: every W / M copy says `wholeFrom`), and read only while the entry still holds the device's rows.
   *  (2027-01-02, `uct.press.deviceSaved`) ...and of every other copy: `_beforeBuild`. */
  const devBuilt = new Map()
  const _skewKnown = () => { try { return skewKnown() === true } catch { return false } }
  /** The margin a saved copy's stamp is held to: SAVE_BUILD_MARGIN_MS when its record was stamped on the server's clock */
  const _marginOf = (server) => (server === true ? SAVE_BUILD_MARGIN_MS : SAVE_BUILD_MARGIN_UNSTAMPED_MS)
  const _noteBuilt = (key, at) => {
    devBuilt.delete(key)
    devBuilt.set(key, Number.isFinite(at) ? at : null)
    if (devBuilt.size > 1000) devBuilt.delete(devBuilt.keys().next().value)
  }
  /**
   * ⛔⛔ (2026-12-23, CLEAN1222 "stale saved W / M copy": QPUX W painted the device's week of 12-11, 2,197,407 shares, the
   * server's; 1.2 s later a copy saved in this browser landed and the week read 2,113,753, as the server had it before a
   * correction the build had already read) A SAVED W / M COPY WRITTEN BEFORE THE DEVICE COPY'S PACK WAS BUILT IS AN OLDER
   * LOOK AT THE SERVER. The device's W / M is the server's own rows as of its build (ffseed_wm_exceptions proves daily +
   * exceptions against bars-api that night) carried through the minutes since; the saved copy is the server's answer at
   * its `savedAt`. Its rows carry the answer's `rev` and the device's none, so wherever the two share a bucket the saved
   * row won (reducer `_wins`), and a saved history_rev read as newer (an epoch-summed number) replaced the device's whole
   * series: a closed week the server had corrected since the save came back on screen. The TIME the copy was written is
   * the fact (never its history_rev): saved before the build, it never lands on an entry holding the device's W / M rows
   * and no server answer; saved after it (a correction since the build), it lands as before. A save time or a build
   * time that is unknown: as before (only a proven-older copy is held back). Pure over the maps. `tf` the key's.
   */
  // ⛔ (2026-12-23, reviews of #6224 F1 and #6230) ...BY A MARGIN THAT FITS HOW THE SAVE WAS STAMPED. The guard is always
  // on: the skew starts unknown on every page load, and the device copy paints (~+239 ms) before any answer sets it, so a
  // guard that stood aside then let the QPUX overwrite back on every cold load. A save is stamped on the server's clock when
  // the page knew its skew at the write (lib/serverClock serverStampNow; its record says `serverStamped`), the raw device
  // clock otherwise: the first is held to SAVE_BUILD_MARGIN_MS, the second to SAVE_BUILD_MARGIN_UNSTAMPED_MS. The pack's
  // build stamp is its name, floored to the minute (`YYYYMMDDTHHMMZ`) and taken at the START of the build, BEFORE any pack
  // reads the store (api/services/ffseed.py:1061 build_id, called at :1684): the floor only makes a save look later, so the
  // margin has only clock error to absorb.
  // ONE comparison for both orders (`_builtAfterSave` too): a save stamped `at` (`server`: on the server's clock) is older
  // than a build stamped `built`
  const _olderThanBuild = (at, built, server) => Number.isFinite(at) && at + _marginOf(server) < built
  const _savedBeforeBuild = (key, held, at, tf, server) => (tf === 'W' || tf === 'M') && !!held && held.deviceRows === true
    && !held.restSeen && _olderThanBuild(at, devBuilt.get(key), server)
  /** (2027-01-02, `uct.press.deviceSaved`) ...AND THE SAME OF AN INTRADAY OR DAILY COPY, told to the reducer (`before_build`): there the saved copy may reach
   *  further back than the device's, so it still lands, but brings nothing into the span the device's speaks for (`_applyLocal` `aged`). */
  const _beforeBuild = (key, held, at, tf, server) => (tf !== 'W' && tf !== 'M' && !!held && held.deviceRows === true && !held.restSeen
    && pressDeviceSavedOn() && _olderThanBuild(at, devBuilt.get(key), server) ? { before_build: true } : null)
  /** ...and the other order (2026-12-23): a device W / M copy whose pack was built after the saved copy the entry holds was
   *  written (`savedAt` of the key: the saved copy's, read before the device copy's stamps are noted) supersedes it like
   *  one built after the saved copy's history (reducer `_deviceOverSaved` 'built', told by the payload's `built_after_save`). */
  const _builtAfterSave = (key, got, tf) => (tf === 'W' || tf === 'M') && _olderThanBuild(savedAt.get(key), got.builtAt, savedServer.has(key))
  // key -> the entry (frozen state) and the device copy the reducer last answered with that same entry. Both held WEAKLY
  // (a memo never keeps the store's rows or the device's columns alive, persist.reuse R5); bounded like `devThrough`.
  const _sameAnswer = new Map()
  const _WR = typeof WeakRef === 'function' ? WeakRef : null
  /** Dispatch a device copy; true when it changed the entry. Its saved time is the moment it is complete
   *  up to (`savedAt`, from `through`): what every local-copy age rule reads, the daily gate included.
   *  ⛔ THE STAMPS ARE WRITTEN BEFORE THE DISPATCH (2026-11-21). The registry wakes the key's subscribers INSIDE
   *  the dispatch, and the symbol handoff's waiter is one of them (prefetch.watch, the cold gates): it asks the
   *  device rule in that wake, the only one a switch gets before the server answers. Written after the dispatch,
   *  the rule read `through` as unknown, answered 'stale', and the copy that had just landed was never painted
   *  (devgates 2026-11-21, 0 of 28 with the watcher against 3 of 28 with the 25 ms poll it replaced). A copy the
   *  reducer refuses, or one that does not leave the key the device's, puts both stamps back as they were. */
  /** The entry already holds the device's copy and `got` is not newer (`_deviceHit`'s first refusal, read before any row).
   *  (not newer; but a regular-hours chart's copy still joins an extended-hours one, which holds too few of the rows it draws)
   *  ⛔⛔ RULE 3 (2026-12-26, extBand.js) ...ONLY FOR A REGULAR-HOURS ASKER. Joined for an extended chart, the main pack's rows
   *  below the x-slot copy's oldest were the only rows of their days (the band the lake can never fill), and they took the
   *  entry's `deviceExt` away after the extended chart had painted it. */
  function _deviceCopyHeld(key, before, got) {
    const held = devThrough.get(key)
    const deeper = before?.deviceExt === true && got.eth !== true && !askerExtended(key)
    return before?.source === 'device' && held != null && !(got.through > held) && !deeper
  }
  function _deviceHit(key, p, gen, got, ownDev = null, atIdle = false, vouched = false) {
    // (`n`: the copy's row count without building its rows, deviceStore/source.js; a copy with no `n` has rows)
    if (!got || !(got.n ?? got.rows?.length)) return false
    if (p.tf === 'D') _dAnswer(p.sym)   // (`dWaits`: a copy in hand, peeked or read, is the device's answer)
    // ⛔ A DEVICE W / M COPY IS ONLY EVER A WHOLE ONE (zero-network PR 3.3; the source derives them only from a whole D
    // copy whose period in progress is known, deviceStore/resample.deriveServed). Held here too, by the copy's own
    // `wholeFrom`: a W / M copy that does not say it is whole is never applied (the H1 behaviour of #2537).
    if ((p.cacheTf === 'W' || p.cacheTf === 'M') && !Number.isFinite(got.wholeFrom)) { _note(key, 'not-whole', got); return false }
    // ⛔ NOTHING JOINS ONCE THE PAGE HAS SEEN A KILL (review of #2615, item 2). The kill marks only the entries holding
    // device rows at that moment (onDeviceStoreKill above); a copy read before it whose join waited for idle would join
    // after it, unmarked, and its rows would read as vouched.
    // (2026-12-30) The extended copies' own OFF: nothing of theirs joins, and no other copy joins rows of theirs that no
    // server answer has replaced yet: the join would take their mark away, and with it the refusal.
    const before = registry.peek(key)
    if (deviceStoreKillSeen() || (ethOffSeen() && (got.eth === true || (before?.deviceExt === true && !before.restSeen)))) { _note(key, 'killed', got); return false }
    // ⛔⛔ (2026-12-12, the 12-11 production sweep: 340 device copies in 280 of 1,605 switches landed `kept:null`) A COPY READ
    // FOR A KEY THE REGISTRY HAS SINCE DROPPED IS NEVER DISPATCHED. Every caller made the entry before its read left
    // (`getSnapshot`, the gen it carries), so no entry now means the LRU / bar budget evicted it while the read was out. The
    // dispatch made a NEW, EMPTY entry (a new life, registry `_lifeGen`) that refused the copy for its old gen, and that empty
    // entry: (1) evicted another idle key to make room for itself (`_evict`), (2) read as "already looked at" to the switch's
    // first looks (prefetch peekDisplayable / noDataNow / deviceWarm: `if (!peek(key)) _hydrate(key)`), which then read mem
    // alone, never IndexedDB (review of #2407: an empty entry made ahead of the first look hides the saved copy), and (3) took the
    // later offers of the same copy as 'same' (#4962). Nothing is made: the key's next look hydrates it whole, exactly as
    // for a key never held. The same rule as the network's answer for a dropped key (network.js E1: `!registry.has`).
    if (!before) { _note(key, 'evicted', got); return false }
    if (before.priceDispute && !before.restSeen) { _note(key, 'disputed', got, before); return false }   // (`_disputeOf`: only the server's answer ends it)
    if (got.rthListed === true) _noteListed(key, got.rthWholeFrom)
    else if (Number.isFinite(got.rthWholeFrom)) listedFirst.delete(key)
    if (got.listedOn !== undefined) _noteDay(p.sym, got.listedOn)
    const held = devThrough.get(key)
    // What nearly every warm of a device-held key ends in. It reads no row: the count above is `got.n`, and for an
    // entry the device already holds `_joinRefused` returns before it reads one either. (The saving is the lazy
    // `rows` of deviceStore/source.js, not this check's place in the order.)
    if (_deviceCopyHeld(key, before, got)) return false
    // a join onto the lake's rows on a chart already showing them, its answer on the way: at idle (_joinWaits)
    if (!atIdle && _joinWaits(key, before)) {
      const job = { p, gen, got, ownDev }
      if (!joinsWaiting.has(key)) joinsWaiting.set(key, [])
      joinsWaiting.get(key).push(job)
      idle(() => _runWaiting(key, job))
      _note(key, 'idle', got, before, vouched)
      return false
    }
    // (2026-12-09, review of #4419) a read the switch vouched for joins only a copy that is still a saved one NO CHART SHOWS
    // (_savedHeld), asked again now: a chart that subscribed while the read was out keeps its first paint
    if (vouched && !_deviceMay(before) && !_savedHeld(before)) { _note(key, 'shown', got, before, vouched); return false }
    const refused = _joinRefused(before, p, got, ownDev, vouched)
    // (`_apart`: only a fresh copy is a witness, and only of rows that are not its own or the lake's alone)
    const apart = !!refused && !before.deviceRows && !before.lakeOnly && deviceCopyFresh(got.through, p.tf, now(), { extended: got.eth === true })
      && _apart(key, before, got.rows, p.tf)
    if (refused && !apart) { _note(key, refused, got, before, vouched, refused === 'stamped' ? _savedOf(before) : null); return false }
    // ⚡ (2026-12-06, the device-hit counter on /charts: 3,604 of 21,524 calls in one 166-press run dispatched a copy the
    // reducer answered with the SAME entry, each one building every row and ingesting it, up to 113 ms in one task beside
    // a press) THE SAME COPY ON THE SAME ENTRY IN THE SAME MINUTE IS NOT DISPATCHED AGAIN. The reducer's answer is a
    // function of the entry, the copy and the clock, and the clock only at a bucket's end (a minute's edge). So: the same
    // entry OBJECT (states are frozen and replaced on any change), the same frozen columns (`got.of`), the same symbol and
    // forming bar, the same minute. ⛔ FAIL CLOSED: a copy that does not name its columns, or any difference, dispatches.
    // ⛔⛔ (2026-12-11, the 12-11 production sweep: JBHT D 361 ms, UGI D 200 ms, and their arrow neighbours, every device copy
    // offered to an EMPTY entry answered 'same' and the chart waited for the saved copy) ...AND THE SAME `gen`. The reducer's
    // answer is a function of the action's generation too (staleReason 'gen'). A read begun before its key was evicted and
    // re-created (registry: a new life, a new generation) lands on the new, empty entry, is refused for its old `gen`, and
    // that refusal was remembered for the entry: every later offer of the same copy with the entry's own `gen` was skipped
    // for the rest of the minute, never dispatched. A refusal is remembered only for the generation it was answered for.
    const minute = Math.floor(now() / 60_000)
    const same = before && got.of ? _sameAnswer.get(key) : null
    if (same && same.entry.deref() === before && same.of.deref() === got.of && same.minute === minute && same.sym === p.sym && same.ownDev === ownDev && same.gen === gen) { _note(key, 'same', got, before, vouched); return false }
    const was = { dev: devThrough.has(key), through: held, noDay: devNoDay.get(key) ?? null, saved: savedAt.has(key), savedAt: savedAt.get(key), server: savedServer.has(key), rth: rthFirst.get(key) }
    // (read before the device copy's own saved time is noted below: the saved copy's, `_builtAfterSave`)
    const afterSave = _builtAfterSave(key, got, p.tf)
    _noteDev(key, got.through ?? null, got.noDayRow ?? null)
    _noteSaved(key, got.savedAt ?? null)
    // ⛔ ...AND THE RTH_WHOLE NAME (typed-gap, 2026-12-09). The waiter woken inside the dispatch asks the short-copy rule
    // (prefetch._viewRows -> deviceRthWhole) in that same wake. Noted after the dispatch, a named short copy read as SHORT
    // there, nothing woke the waiter again before the server's answer, and the typed switch waited on the network for rows
    // that do not exist (2026-12-08 abl runs: 36 of 192 typed misses; 41-43% of named-whole typed charts late against 2-4%
    // of deep ones). deviceRthWhole still checks the entry as it is when asked (the device's, starting at this first bar).
    _noteRth(key, got.rthWholeFrom)
    // ⛔ ...AND THE WHOLE-SERIES MARK (2026-12-28, first seen in review of #5761; behind pressSwitch `wholeCopy`). The daily hold's
    // watcher, woken inside the dispatch, asks whether the copy is the whole series (useSymbolHandoff `ready` ->
    // prefetch.deviceWhole). Noted after the dispatch, a whole W / M copy's FIRST landing read as not whole in that wake,
    // nothing woke the watcher again, and the switch waited out DAILY_HOLD_MAX_MS with the whole series in hand. deviceWhole
    // still checks the entry as it is when asked. A copy the reducer refuses gives the mark back (below).
    const wholeEarly = pressWholeCopyOn() && Number.isFinite(got.wholeFrom)
    const wholeWas = wholeEarly ? (wholeFirst.get(key) ?? null) : null
    if (wholeEarly) _noteWhole(key, got.wholeFrom)
    // `forming_t`: the copy's last row is the bucket in progress (deviceStore/source.js `formingT`): the reducer files
    // it as the developing bar whatever the clock says, never as a closed bar (review of #2537, M1)
    const formingT = Number.isFinite(got.formingT) ? { forming_t: got.formingT } : null
    // `through`: the copy's stamp rides on the entry with its marker (reducer `deviceThrough`): what the first answer may
    // keep of the device's rows is what it vouches for (review of #2558, P4-L3)
    // `whole_from` (2026-12-09): the server's stated oldest row of the series (the pack's `series_from`, deviceStore/source.js):
    // the reducer's one rule for it (applyLocal `wholeFrom`), held there to a seed or a join its shared rows prove
    const wholeFrom = Number.isSafeInteger(got.seriesFrom) ? { whole_from: got.seriesFrom } : null
    const eth = got.eth === true ? { eth: true, ...(pressDeviceWordOn() ? { gaps_known: true } : null) } : null   // (2026-12-10) both sessions' rows (reducer `deviceExt`; `gaps_known`: 2027-01-01)
    const ownSpan = _ownSpan(got, p) ? { own_span: true } : null   // (2027-01-02)
    // `built_at` (2026-12-13): when the copy's pack was built (epoch ms, deviceStore/source.js `builtAt`): the reducer's
    // `_deviceOverSaved` 'built' rule (a saved copy of an older history gives the device its shared bars)
    // (2026-12-23) ...and `built_after_save`: a W / M pack built after the saved copy the entry holds was WRITTEN (`_builtAfterSave`)
    const builtAt = Number.isFinite(got.builtAt) ? { built_at: got.builtAt, ...(afterSave ? { built_after_save: true } : null) } : null
    registry.dispatch(key, { type: ACTION.DEVICE_HIT, key, gen, payload: { sym: p.sym, bars: got.rows, saved_at: got.savedAt ?? null, through: got.through ?? null, ...formingT, ...wholeFrom, ...eth, ...ownSpan, ...builtAt,
      // (2026-12-29) `day_ok`: a D copy the build named the server's whole daily (deviceStore/source.js `dayOk`; reducer `deviceDayOk`).
      // ⛔ Not taken in at all with its switch off (pressSwitch pressDayMarkOn: this browser's key, the chart-speed kill): the entry is then
      // the one it was before the mark existed, field for field
      ...(p.tf === 'D' && got.dayOk != null && pressDayMarkOn() ? { day_ok: got.dayOk } : null),
      // (2026-12-10) a W / M copy's own history (deviceStore/source.js `historyRev`)
      ...(Number.isSafeInteger(got.historyRev) ? { history_rev: got.historyRev } : null), ..._disputeOf(key) } })
    const after = registry.peek(key)
    // ('gen': the reducer refused a read begun in an earlier generation of the key, diagnostics only)
    const stale = !!before && gen != null && gen !== before.gen
    _note(key, after === before ? (stale ? 'gen' : 'reducer') : after?.priceDispute ? 'disputed' : after?.source !== 'device' ? `kept:${after?.source}` : 'joined', got, before, vouched, after?.priceDispute ? _savedOf(before) : null)
    if (after === before && before && got.of && _WR) {
      _sameAnswer.delete(key)
      _sameAnswer.set(key, { entry: new _WR(before), of: new _WR(got.of), minute, sym: p.sym, ownDev, gen })
      if (_sameAnswer.size > 1000) _sameAnswer.delete(_sameAnswer.keys().next().value)
    } else if (after !== before) _sameAnswer.delete(key)
    if (after === before || after?.source !== 'device') {
      if (was.dev) _noteDev(key, was.through, was.noDay); else { devThrough.delete(key); devNoDay.delete(key) }
      if (was.saved) _noteSaved(key, was.savedAt, was.server); else { savedAt.delete(key); savedServer.delete(key) }
      _noteRth(key, was.rth)
      if (wholeEarly) _noteWhole(key, wholeWas)
    } else {
      if (Number.isFinite(got.wholeFrom) || pressDeviceSavedOn()) _noteBuilt(key, got.builtAt)
      if (Number.isFinite(got.wholeFrom)) _noteWhole(key, got.wholeFrom)
    }
    return after !== before
  }
  /** (whole series) the first bar of the device copy the entry holds when the copy is the symbol's whole series; `first` not a
   *  number: forgotten. */
  function _noteWhole(key, first) {
    wholeFirst.delete(key)
    if (Number.isFinite(first)) {
      wholeFirst.set(key, first)
      if (wholeFirst.size > 1000) wholeFirst.delete(wholeFirst.keys().next().value)
    }
  }
  /** (rth_listed) the first regular-session bar of a symbol listed on that bar's day (`listedFirst`). */
  function _noteListed(key, first) {
    if (!Number.isFinite(first) || listedFirst.get(key) === first) return
    listedFirst.delete(key)
    listedFirst.set(key, first)
    if (listedFirst.size > 1000) listedFirst.delete(listedFirst.keys().next().value)
  }
  function _noteDay(sym, day) {
    firstDay.delete(sym)
    if (day) firstDay.set(sym, day)
    if (firstDay.size > 2000) firstDay.delete(firstDay.keys().next().value)
  }
  /** (rth_whole) the first bar of the copy the entry holds when the pack names it whole; forgotten for one it does not. */
  function _noteRth(key, first) {
    rthFirst.delete(key)
    if (Number.isFinite(first)) {
      rthFirst.set(key, first)
      if (rthFirst.size > 1000) rthFirst.delete(rthFirst.keys().next().value)
    }
  }
  /**
   * (2026-12-06) THE BUILD PROVED `p.sym` HAS NO INTRADAY BARS: the entry says "no data" now, ahead of the server's answer
   * (ACTION.DEVICE_ABSENT, reducer applyAbsent: provisional, never `restSeen`, never saved; the request still leaves).
   * Asked of the device source SYNCHRONOUSLY (`absent`: the list the page already holds; deviceStore/client.isAbsent), at
   * the two doors a switch looks through (hydrateMem, refreshDevice), after the device copy had its turn.
   * ⛔ FAIL CLOSED: only a key the device serves (`_devKey`: never W / M, a window or the extended 60m grid), only an
   * entry the device may answer that holds nothing and no error, never once this page saw a kill, and only on the
   * source's own yes (which holds the list to its build, its day and its timeframes). Anything else: nothing happens.
   */
  function _deviceAbsent(key, p, gen) {
    if (!_devKey(p) || deviceStoreKillSeen()) return false
    const s = registry.peek(key)
    if (!_deviceMay(s) || (s && (!_empty(s) || s.error != null))) return false
    let absent = false
    try { absent = DEV.absent?.(p.sym, p.cacheTf) === true } catch { absent = false }
    if (!absent) return false
    // (2026-12-08) the server's own reason when the list names one (`delisted`: the chart's delisted sentence, not the
    // provider one); none, or any doubt: the plain claim
    let reason = null
    try { const r = DEV.absentReason?.(p.sym, p.cacheTf); reason = typeof r === 'string' && r ? r : null } catch { reason = null }
    registry.dispatch(key, { type: ACTION.DEVICE_ABSENT, key, gen, ...(reason ? { reason } : {}) })
    return registry.peek(key) !== s
  }
  /** A saved copy just landed on a key the device copy held: when it JOINED it (the entry is now 'idb' / 'mem'),
   *  the device copy is applied again, as a join (`_joinRefused`), so the key and its saved time stay the
   *  device's: synchronously from the device's recent-read cache, else by one read. `ownDev`: the forming bar the
   *  device copy had put there (mid-session), which is not the saved copy's. ⛔ Without this the chart's daily gate
   *  read the PACK's saved time for an entry the handoff had just committed as the device's, and refused it: a
   *  blank chart (review of #2407). A saved copy that REPLACED the device's rows (another price basis: reducer
   *  applyLocal) refuses the device copy again there, and the key stays the saved copy's. */
  function _deviceAgain(key, p, gen, ownDev, urgent = false, peeked = null) {
    const cur = registry.peek(key)
    if (!cur || cur.source === 'device' || !_devKey(p)) return
    let got = null
    const tf = _devTf(p, key)
    try { got = DEV.peek(p.sym, tf) } catch { got = null }
    // (2026-12-11) the hit peeked before the saved copy's dispatch (`_deviceAgainPeek`), while the cache still holds the same
    // columns: the same copy, whose rows were built ahead
    if (got && peeked && peeked.of != null && peeked.of === got.of && peeked.eth === got.eth) got = peeked
    if (got) { _deviceHit(key, p, gen, got, ownDev); return }
    Promise.resolve().then(() => _devRead(p, tf, urgent)).then((g) => _deviceHit(key, p, gen, g, ownDev)).catch(() => {})
  }
  /** (2027-01-02, `uct.press.deviceRegular`) Did the device's daily copy keep its newest candle when a saved copy landed on it (the nightly file's rows, none of
   *  them taken in its span: reducer `deviceUntil`)? Then the key's saved time stays the copy's: the file's is older than today's candle, and the
   *  chart's daily gate refused the very picture it was showing (`_deviceAgain`'s blank chart). `was`: the entry before the landing. */
  const _copyKept = (key, p, was) => {
    if (p.tf !== 'D' || !was || was.restSeen || was.deviceRows !== true || was.deviceUntil == null) return false
    const s = registry.peek(key)
    return !!s && !s.restSeen && s.deviceRows === true && _devEq(s.developing ?? s.bars[s.bars.length - 1], was.developing ?? was.bars[was.bars.length - 1])
  }
  /** key → {first, last} of the deep-history segment last written / read (bounded). */
  const hist = new Map()
  const _noteHist = (key, rows) => {
    hist.delete(key)
    if (rows?.length) hist.set(key, { first: rows[0].t, last: rows[rows.length - 1].t })
    if (hist.size > 1000) hist.delete(hist.keys().next().value)
  }
  /** key → { refs, unsub, written (baseRev), timer, writing, again, changedAt } */
  const watched = new Map()
  // ⚡ (2026-12-30, saveLine.js; pressSwitch `leftWork`) the IndexedDB halves of the saves: two at a time, the others in a bounded line.
  // Last, and let go first: a series the device's own copy was read for on this page. Never let go: one a chart is on.
  const line = createSaveLine({ now: stamp, hold: (key) => gate.hold(`w:${key}`), shown: (key) => watched.has(key), spare: (key) => devThrough.has(key) })
  registerBarHolder('saveLine', () => { const l = line.stats(); return { bars: l.rows, entries: l.waiting, budget: SAVE_WAIT_MAX_ROWS, ...l } })
  /** key → { s (the frozen snapshot, by reference), startedAt, timer }: a warm answer's write waiting (writeSoon) */
  const soon = new Map()
  /** key → savedAt of the record the last hydrate read (bounded, oldest out). */
  const savedAt = new Map()
  /** ...and the keys whose noted savedAt was stamped on the server's clock (its record's `serverStamped`: `_marginOf`) */
  const savedServer = new Set()
  const _noteSaved = (key, at, server = false) => {
    savedAt.delete(key)
    savedAt.set(key, Number.isFinite(at) ? at : null)
    if (server === true) savedServer.add(key); else savedServer.delete(key)
    if (savedAt.size > 1000) { const old = savedAt.keys().next().value; savedAt.delete(old); savedServer.delete(old) }
  }

  /** May this snapshot be saved as the server's: one it answered, holding rows, none of them kept above an answer that lacked
   *  them (reducer `keptFrom`, 2026-12-10: P3-L1's reason, a copy's rows never come back as the server's). Saved once the
   *  server has sent those bars, or proved there are none. */
  const _saveable = (s) => !!s && s.restSeen && s.bars.length > 0 && s.keptFrom == null

  function _changed(key, s) {
    const w = watched.get(key)
    if (!w || !_saveable(s) || s.baseRev === w.written) return
    w.changedAt = stamp()
    if (w.writing) { w.again = true; return }
    if (w.timer != null) clearTimer(w.timer)
    w.timer = setTimer(() => { w.timer = null; idle(() => { _write(key) }) }, debounceMs)
  }

  /** THE write of one server-backed snapshot: mem, then IDB (monotonic both), once the page is input-quiet. */
  async function _put(key, s, startedAt, { sync = false } = {}) {
    const p = parseKey(key)
    // ⚡ (2026-12-02) THE SAVE WAITS FOR INPUT QUIET (the gate above). Nothing waits on it (the mem copy is read only for a key
    // the registry no longer holds, the IndexedDB one is the next session's), and its read-merge-write was 5,191 ms of the
    // profiled run's main thread, wherever it landed. `startedAt` still names when the answer changed, so the one write rule
    // judges a record another writer put meanwhile exactly as before. Never held for a flush (`sync`: the page is going
    // away) or on a hidden page; `flush` ends every hold. ONE hold for the whole save, the tail record and the `@hist`
    // segment (review of #3721, F4): held twice, a save could wait out the bound twice. Until it lands, a page killed
    // without a flush (a crash) loses this save: derived data, refetched on the next open, exactly as a crash inside the
    // write's debounce always did.
    // ⭐ (2026-12-17, the slow-PC typed sweeps: the main thread busy 425-550 ms of the 700 before a typed Enter, the store's
    // encode among it, between the keys) ...AND SO DOES ITS ENCODE, and with it the mem half: the hold now starts before
    // `encodeForPersist`, so a member typing (or pressing) pays none of it until the page is quiet (the bound unchanged).
    const held = (sync || _pageHidden()) ? null : gate.hold(`w:${key}`)
    const ticket = held ? await held : null
    try {
      // ⚡ (2026-11-30) sliced: the encode of a deep series yields to the page every ~PERSIST_SLICE_MS (encodeForPersist);
      // a flush (the page going away) encodes at once, so its writes start before the page is gone; so does a write while
      // the page is HIDDEN (2026-11-30): no input can arrive to yield to, and each yield is a timer a hidden tab throttles
      const { rows, meta } = (sync || _pageHidden()) ? _encodeSync(s) : await encodeForPersist(s)
      // (2026-12-23, review of #6230) a record written while the page knows its server-clock skew is stamped on the
      // server's clock (barsMemCache / barsIDB serverStampNow), and says so: `_savedBeforeBuild` holds it to the narrow margin
      const opts = { startedAt, meta: meta && _skewKnown() ? { ...meta, serverStamped: true } : meta }
      IO.memPutMonotonic(p.sym, p.cacheTf, rows, opts)
      const stamp = _deepStampOf(s, p, rows)
      if (!pressLeftWorkOn()) await _putDevice(key, stamp, p, rows, opts)
      else await line.put(key, rows, _deviceSave(key, stamp, p, rows, opts), { since: startedAt, atOnce: _pageHidden() })   // (null: it waits its turn, and this save is over)
    } finally { ticket?.done() }
  }
  /** (its own function: what the line keeps must never hold the store's snapshot, only the written rows.) `floor`: when the last
   *  older save of the series ended here: this one's `startedAt` is no earlier, or it would lose to it (saveLine.js) */
  const _deviceSave = (key, stamp, p, rows, opts) => (floor) =>
    _putDevice(key, stamp, p, rows, floor > opts.startedAt ? { ...opts, startedAt: floor } : opts)
  /** The deep segment's stamp, for a series that has one: longer than the tail record. */
  const _deepStampOf = (s, p, rows) => (isIntradayTf(p.tf) && rows.length > TAIL_ENTRY_MAX_BARS ? histStamp(s) : null)
  /** The IndexedDB half of `_put`: the tail record, then the deep-history segment when it is due (`stamp`: `_deepStampOf`). */
  async function _putDevice(key, stamp, p, rows, opts) {
    // `returnRows: false`: nothing here reads the stored series back, so a chunked write reads only what its merge needs
    await IO.idbPutMonotonic(p.sym, p.cacheTf, rows, { ...opts, returnRows: false })
    // The deep-history segment: only for a series deeper than the capped tail record, and only
    // when its history grew past the segment or the tail is about to outrun it.
    // (2026-12-22, a reused ticker: reducer `seriesStart`) A segment stored before the entry dropped the earlier company's
    // rows is NOT written again here (a series the tail holds whole writes no segment: barsIDB idbPutHistory). It cannot
    // bring those rows back: a page that knows the statement takes no row before it from any copy (reducer `_admitted`),
    // the server's per-symbol history term makes it another history than the tail's (refused whole, applyLocal), and it
    // ages out (barsIDB HISTORY_SEGMENT_MAX_AGE_MS). Rail: persist.seriesStart.test.js P4.
    if (stamp) {
      const h = hist.get(key)
      // At most the newest HIST_PERSIST_MAX_BARS: deeper rows (the lake's) come back from the HTTP
      // cache, and a whole 20,000-row series is a large structured clone on every growth.
      const seg = rows.length > HIST_PERSIST_MAX_BARS ? rows.slice(-HIST_PERSIST_MAX_BARS) : rows
      if (!h || seg[0].t < h.first || historyLagsTail(h.last, rows)) {
        // (2026-11-30) `returnRows: false`: only the stored bounds come back (a chunked segment reads no stored row)
        const out = await IO.idbPutHistory(p.sym, p.cacheTf, seg, { meta: stamp, returnRows: false })
        if (out?.length) _noteHist(key, out)
      }
    }
  }

  async function _write(key, wIn = null, sIn = null, putOpts = undefined) {
    const w = wIn || watched.get(key)
    const s = sIn || registry.peek(key)
    if (!w || !_saveable(s) || s.baseRev === w.written) return
    w.writing = true
    const rev = s.baseRev
    try {
      await _put(key, s, w.changedAt ?? stamp(), putOpts)
      w.written = rev
    } catch { /* best-effort: the caches are derived data */ }
    w.writing = false
    if (w.again) { w.again = false; const cur = registry.peek(key); if (cur) _changed(key, cur) }
  }

  /** Write the warm answer waiting for `key` now (the newest server-backed snapshot of it). */
  function _writeSoonNow(key, putOpts = undefined) {
    const e = soon.get(key)
    if (!e) return Promise.resolve(false)
    soon.delete(key)
    if (e.timer != null) { clearTimer(e.timer); e.timer = null }
    if (watched.has(key)) return Promise.resolve(false)            // a chart took the key meanwhile: its watcher writes
    // ⛔ THE ANSWER'S OWN SNAPSHOT, never the registry's at write time (review of #2630, MEDIUM-1). Inside the debounce the
    // neighbour hold's deepening (NEIGHBOR_DEEP_MS after the press) or a lake join prepends history WITHOUT moving the
    // generation; written now, that deep series (and an @hist record) would land for rows the member never opened, under
    // the older answer's stamp. `writeOnce` wrote the answer-time snapshot: so does this. Only WHEN changes.
    return _put(key, e.s, e.startedAt, putOpts).then(() => true, () => false)
  }

  function detach(key) {
    const w = watched.get(key)
    if (!w) return
    if (--w.refs > 0) return
    // A pending write still lands (the snapshot is server-backed); nothing new is watched.
    // ⛔ IN IDLE TIME, NEVER AT THE DETACH (2026-11-20, instant charts). A detach IS a symbol switch: the chart
    // leaving this key is the chart drawing the next one. Written here, the save (an IDB read, a merge of
    // thousands of rows in its onsuccess, a put that clones them: ~33 ms on a 60m series, measured) ran inside
    // that switch on every flip of a scan, because a scan flips faster than the debounce. The snapshot is taken
    // now, so the write is the same one; only when it runs moved.
    if (w.timer != null) {
      clearTimer(w.timer); w.timer = null
      const snap = registry.peek(key)
      idle(() => { _write(key, w, snap) })
    }
    w.unsub?.()
    watched.delete(key)
  }

  // ── a local copy's rows, built ahead of its dispatch ──
  /**
   * ⚡ (2026-12-11, the heap profile of 78 typed presses on production: 17.5 MB of each press's allocations, and the task
   * they ran in, were `_toBars` inside a saved or device copy's dispatch) A LOCAL COPY'S ROWS ARE BUILT BEFORE ITS DISPATCH,
   * PRE_INGEST_CHUNK rows a task (reducer `preIngestLocal`, as the lake's background join does): the dispatch in the press
   * only merges them. Only copies whose rows add something to the entry as it is now (`localCopyAddsNothing`: those are
   * dispatched empty) and only when together they are more than one chunk: a smaller copy is built in its dispatch as
   * before, with no task added before the paint. Whether a dispatch USES the rows is the reducer's call (the entry's
   * series, grid and the copy's stamps must still be the ones they were built for); rows it does not use are built again
   * there, exactly as before. Resolves to the raw arrays built for (the caller forgets them once its dispatches ran).
   */
  /** (review of #6538, F4) Was `payload` decoded for the session the chart asking for `key` shows now (decodeEntry
   *  `decoded_ext`; a payload whose decode did not depend on it says nothing)? */
  function _sameSession(key, payload) {
    return payload.decoded_ext == null || payload.decoded_ext === (askerExtended(key) === true)
  }
  async function _buildAhead(key, payloads) {
    const cur = registry.peek(key)
    const todo = payloads.filter((pl) => Array.isArray(pl?.bars) && pl.bars.length && !localCopyAddsNothing(cur, pl.bars))
    let n = 0
    for (const pl of todo) n += pl.bars.length
    if (n <= PRE_INGEST_CHUNK) return []
    const built = []
    try {
      const state = cur ?? initialState(key)
      for (const pl of todo) {
        await yieldTask()
        // (a device copy's rows are built as the device's: their `dv` mark is part of the build, reducer `_localIngest`)
        if (await preIngestLocal(pl.bars, state, yieldTask, pl, pl._device ? 'device' : null)) built.push(pl.bars)
      }
    } catch { /* built in the dispatch instead */ }
    return built
  }
  /** A local copy that provably adds nothing to the entry is dispatched EMPTY (the reducer would return the entry itself
   *  whatever else the payload carries: reducer `localCopyAddsNothing`; hydrateMem does the same for a mem record). */
  function _addsNothingEmpty(key, payload) {
    return localCopyAddsNothing(registry.peek(key), payload.bars) ? { bars: [] } : payload
  }
  /** The device copy `_deviceAgain` will apply after `tail` joins a key the device holds (the device's recently-read cache:
   *  the copy it will find there), peeked now so its rows are built ahead with the saved copy's. A guess at what is to
   *  come, never a rule: `_deviceAgain` uses it only while the cache still holds the same columns, a copy built for
   *  nothing is forgotten, and one not built is built in its dispatch. */
  function _deviceAgainPeek(key, p, tail) {
    const held = tail ? registry.peek(key) : null
    if (!held || held.source !== 'device' || held.restSeen || !_devKey(p)) return null
    let got = null
    try { got = DEV.peek(p.sym, _devTf(p, key)) } catch { got = null }
    return got && (got.n ?? 0) > 0 ? got : null
  }
  /** `_deviceHit` for a copy read off the device (the hydrate's own read): its rows built ahead first. */
  async function _deviceHitAhead(key, p, gen, got) {
    const before = registry.peek(key)
    const go = !!got && (got.n ?? got.rows?.length ?? 0) > PRE_INGEST_CHUNK && !deviceStoreKillSeen() && !_deviceCopyHeld(key, before, got)
    const ahead = go ? await _buildAhead(key, [{ bars: got.rows, _device: true, ...(got.eth === true ? { eth: true } : null) }]) : []
    try { return _deviceHit(key, p, gen, got) } finally { for (const raw of ahead) dropPreIngested(raw) }
  }

  // ── the two halves of a hydrate (the public `hydrateMem` / `hydrate` below wrap them: the quiet gate's doors) ──
  /** key -> { tok: the IDENTITY of the mem record a hydrate last dispatched with its rows (`_memTok`), n: how many times } (a
   *  background build skips a record applied meanwhile; bounded, oldest out). A Map by KEY, never one keyed by rows
   *  (persist.reuse R1), and ⛔ NEVER THE RECORD ITSELF (review of #4777, MEDIUM): an evicted or replaced record of thousands
   *  of rows would stay alive here, past the mem cache's own budget. */
  const _memApplied = new Map()
  /** A mem record's identity without its rows: when it was saved, how many rows, its newest row's time. */
  const _memTok = (m) => `${m?.savedAt ?? ''}|${m?.bars?.length ?? 0}|${m?.bars?.length ? m.bars[m.bars.length - 1]?.t : ''}`
  const _memAppliedOf = (key, m) => { const a = _memApplied.get(key); return a && a.tok === _memTok(m) ? a.n : 0 }
  /** `ahead` (`_hydrateMemAhead`): the mem record and its decoded payload, and the device hit, read before their rows were
   *  built; used only while they are still the ones to apply (the same record object, the same device columns). */
  function _hydrateMem(key, ahead = null, read = undefined) {
    const p = parseKey(key)
    if (!p || p.window) return null
    const gen = registry.getSnapshot(key).gen
    // (`read`: the record `_hydrateMemAhead` read in this same task: the record is read once a hydrate, persist.warmQuiet R5)
    const m = read !== undefined ? read : IO.memPeekEntry(p.sym, p.cacheTf)
    let olderThanDevice = false
    if (m?.bars?.length) {
      const was0 = registry.peek(key)
      // ⭐ (2026-11-25, next-row key task) A COPY THAT PROVABLY CHANGES NOTHING IS NOT DECODED. A chart's switch onto a
      // row the list warmed (the entry holds the server's answer) re-reads this record in the switch's own task
      // (index.js _start: the first subscriber hydrates), and there it can only add rows older than everything held.
      // Holding none (reducer.localCopyAddsNothing), the reducer would return the entry itself: decoding the envelope
      // (row hashes), ingesting every row and proving the basis (~1.3 ms a press, both charts) bought nothing. The
      // dispatch stays, empty, for the registry's own bookkeeping (the entry marked used, the eviction check), and
      // `_noteSaved` as before. A copy that can add a row is applied exactly as before.
      if (localCopyAddsNothing(registry.peek(key), m.bars)) {
        registry.dispatch(key, { type: ACTION.MEM_HIT, key, gen, payload: { bars: [] } })
      } else {
        const repair = isIntradayTf(p.tf) ? _intradayGapStart(m.bars, p.cacheTf) : null
        // (review of #4777) a background build whose record a chart's own hydrate applied meanwhile (it took the build over,
        // reducer ingestRows): applied once, not again
        if (!(ahead?.m === m && _memAppliedOf(key, m) > (ahead.applied0 || 0))) {
          // ⛔⛔ (2026-12-23) a saved W / M copy written before the device copy's pack was built never lands on its rows
          // (`_savedBeforeBuild`: the mem door had no guard at all), nor gives the key its saved time
          const held = registry.peek(key)
          if (_savedBeforeBuild(key, held, m.savedAt, p.tf, m.meta?.serverStamped) && !_apart(key, held, m.bars, p.tf)) olderThanDevice = true
          else {
            const decoded = ahead?.m === m && ahead.payload && _sameSession(key, ahead.payload) ? ahead.payload : decodeEntry(key, m)
            const was = trail ? registry.peek(key) : null
            registry.dispatch(key, { type: ACTION.MEM_HIT, key, gen, payload: { ...decoded, saved_at: m.savedAt ?? null, repair_from: repair, ..._beforeBuild(key, held, m.savedAt, p.tf, m.meta?.serverStamped), ..._disputeOf(key) } })
            _noteReplaced(key, was, 'mem', decoded)
            const n = _memAppliedOf(key, m) + 1
            _memApplied.delete(key)
            _memApplied.set(key, { tok: _memTok(m), n })
            if (_memApplied.size > 1000) _memApplied.delete(_memApplied.keys().next().value)
          }
        }
      }
      if (!olderThanDevice && !_copyKept(key, p, was0)) _noteSaved(key, m.savedAt, m.meta?.serverStamped)
    }
    // (after a mem record too: one that makes no claim, the pack's rows promoted from IndexedDB, is joined)
    if (_devKey(p) && _deviceMay(registry.peek(key))) {
      try {
        let got = DEV.peek(p.sym, _devTf(p, key))
        // the hit peeked before the rows were built (`_hydrateMemAhead`), while the cache still holds the same columns
        const pk = ahead?.dev
        if (got && pk && pk.of != null && pk.of === got.of && pk.eth === got.eth) got = pk
        _deviceHit(key, p, gen, got)
      } catch { /* a device copy is optional */ }
    }
    // (2026-12-06) nothing held after both: a symbol the build proved has no intraday bars says so now (_deviceAbsent)
    try { _deviceAbsent(key, p, gen) } catch { /* the server's answer says it */ }
    return m?.bars?.length ? m : null
  }
  /**
   * ⛔ (review of #4777) ONLY A BACKGROUND HYDRATE (`hydrate`'s held warm read: no chart shows the key, and its reads wait
   * for input quiet anyway). Every other caller, a prepare's ensure, peekDisplayable, peekBars, holdsBars, noDataNow, reads the
   * entry in the same call or waits on it: theirs stays synchronous, exactly as before.
   * ⚡ (2026-12-11, the heap rig with per-source counters: ~48k rows a press were still built INSIDE a local copy's dispatch
   * after #4772, 23.5k of them a mem record's and 20.7k a device copy's, through this path; the heap profile put most of the
   * mem share in the warms' and the prepare's hydrates, not the chart's own subscribe) `_hydrateMem` FOR A HYDRATE NO CHART
   * PAINTS FROM IN ITS OWN TASK (not `urgent`: a warm, a prepare's ensure): the mem record's rows and the device copy's are
   * built first, a chunk a task (`_buildAhead`), then the same dispatches run in one task, finding them built. A chart's own
   * subscribe (`urgent`) reads the entry in the task it subscribes in, so it stays synchronous: no task before its paint.
   * ⛔ SYNCHRONOUS WHEN THERE IS NOTHING TO BUILD (a copy of one chunk or less, none, or one that adds nothing): it returns
   * `_hydrateMem`'s own answer, not a promise, so the reads after it still leave in the task that asked (a read a display
   * waits on is never held: persist.warmQuiet A1). Only a copy worth building ahead returns a promise.
   */
  function _hydrateMemAhead(key) {
    const p = parseKey(key)
    if (!p || p.window) return _hydrateMem(key)
    const cur = registry.peek(key)
    // (a record that cannot be read throws, as `_hydrateMem`'s own read did: the hydrate fails, persist.warmQuiet R9)
    const m = IO.memPeekEntry(p.sym, p.cacheTf)
    const payload = m?.bars?.length && !localCopyAddsNothing(cur, m.bars) ? decodeEntry(key, m) : null
    let dev = null
    if (_devKey(p) && _deviceMay(cur)) {
      try { dev = DEV.peek(p.sym, _devTf(p, key)) } catch { dev = null }
      if (dev && (!((dev.n ?? 0) > PRE_INGEST_CHUNK) || deviceStoreKillSeen() || _deviceCopyHeld(key, cur, dev))) dev = null
    }
    if ((payload?.bars?.length ?? 0) + (dev ? dev.n : 0) <= PRE_INGEST_CHUNK) return _hydrateMem(key, null, m)
    const applied0 = m ? _memAppliedOf(key, m) : 0
    return _buildAhead(key, [payload, dev ? { bars: dev.rows, _device: true, ...(dev.eth === true ? { eth: true } : null) } : null]).then((ahead) => {
      try { return _hydrateMem(key, { m, payload, dev, applied0 }) } finally { for (const raw of ahead) dropPreIngested(raw) }
    })
  }
  /** `hydrate`'s reads. `holdable`: a warm read no chart shows (its IndexedDB reads wait for input quiet). */
  async function _hydrate(key, { urgent = false, holdable = false, onRead = null, background = false } = {}) {
    const p = parseKey(key)
    if (!p || p.window) { _told(onRead); return registry.getSnapshot(key) }
    const gen = registry.getSnapshot(key).gen
    // ⚡ a warm read waits for input quiet (asked before anything is read, so a read that is NOT held tells its caller
    // at once: `onRead`, the caller's pin)
    const held = holdable ? gate.hold(key) : null
    if (!held) _told(onRead)
    let m
    try {
      m = background ? _hydrateMemAhead(key) : _hydrateMem(key)
      if (m && typeof m.then === 'function') m = await m   // (only a copy worth building ahead: see _hydrateMemAhead)
    } catch (err) {
      // (review of #3721) the wait just queued has no consumer now: hand its ticket straight back when it is released,
      // or the work held behind it would wait out the give-up bound
      if (held) held.then((t) => t.done())
      throw err
    }
    // The on-device read leaves NOW, beside the IndexedDB read below, and lands when it lands (a
    // busy IndexedDB can take hundreds of ms; the device answers in ~1). Only for an entry that
    // holds no server answer and nothing but (at most) an older device copy.
    // (`_deviceMay` is the whole rule: a mem record that makes no claim is joined, any other shuts the read out)
    const dtf = _devTf(p, key)
    const dev = dtf != null && _deviceMay(registry.peek(key))
      ? Promise.resolve().then(() => _devRead(p, dtf, urgent)).then((got) => _deviceHitAhead(key, p, gen, got)).catch(() => false)
      : null
    // Woken by a hydrate something waits on, a held read JOINS that one (the same two records, read once) and reads
    // nothing itself; woken any other way, or released, it reads now. `ticket.done()` when its IndexedDB reads have
    // answered: the gate releases the next held work only then.
    let joined = false
    let ticket = null
    if (held) {
      ticket = await held
      _told(onRead)
      const others = awaitedReads.get(key)
      if (others && others.size) { await Promise.allSettled([...others]); joined = true }
    }
    try {
      return await _hydrateDevice(key, p, gen, m, dev, urgent, joined, ticket)
    } finally { ticket?.done() }
  }
  const _told = (fn) => { if (fn) { try { fn() } catch { /* the caller's bookkeeping */ } } }
  /** key -> the reads of its saved deep history in progress (`_whileWanted`): { n, ctl, away, timer } */
  const deepReads = new Map()
  /**
   * ⚡ (2026-12-30, lib/leftWork.js; pressSwitch `leftWork`) THE LIFE OF A READ OF THE SAVED DEEP HISTORY (up to 20,000 rows, a chunk
   * a task, a pause between two): its `signal` aborts once nothing has wanted `key` at two looks DEEP_READ_LOOK_MS apart. Such
   * a read is over in well under a second; on a slow PC whose member keeps clicking it stood still for minutes, holding
   * the rows read so far (55 of them, 37 MB), for tickers long left. It ends with the tail record alone, as for a series
   * that has no segment, and the key's next open reads both again, as every open does (index.js `_start`).
   * WANTED: a chart is on the key; or something holds it (a list's rows ahead, a kept timeframe): a registry pin more than
   * the reads' own (prefetch `_hydrate` pins its key once while it reads); or it was asked again since the last look. A
   * member who stops to read so has them whole as before. Null with the switch off: the read runs to its end, as before.
   */
  function _whileWanted(key) {
    if (!onScreen || typeof AbortController !== 'function' || !pressLeftWorkOn()) return null
    let r = deepReads.get(key)
    if (!r) {
      const mine = r = { n: 0, ctl: new AbortController(), away: 0, timer: null }
      const wanted = () => {
        try { return onScreen(key) === true || (registry.refs?.(key) ?? 0) > mine.n } catch { return true }
      }
      const look = () => {
        mine.away = wanted() ? 0 : mine.away + 1
        if (mine.away < 2) { mine.timer = setTimer(look, DEEP_READ_LOOK_MS); return }
        mine.timer = null
        deepReads.delete(key)
        mine.ctl.abort()
      }
      mine.timer = setTimer(look, DEEP_READ_LOOK_MS)
      deepReads.set(key, mine)
    }
    r.n += 1
    r.away = 0
    return {
      signal: r.ctl.signal,
      done() {
        r.n -= 1
        if (r.n > 0 || r.timer == null) return
        clearTimer(r.timer)
        r.timer = null
        if (deepReads.get(key) === r) deepReads.delete(key)
      },
    }
  }
  /** `_hydrate`'s IndexedDB reads (skipped when `joined`), then the bounded wait for the on-device read. */
  async function _hydrateDevice(key, p, gen, m, dev, urgent, joined, ticket) {
    let e = null
    // ONE PAINT (2026-12-06): the deep-history read leaves WITH the tail read and both are applied in one task. Read
    // one after the other, a chart drew the short tail, then the deep rows ~70 ms later (measured on production: a
    // hidden next chart 1,275 bars, then 10,986), and that second draw landed after the member's click.
    const histRead = !joined && isIntradayTf(p.tf)
      ? (async () => {
          const look = _whileWanted(key)
          try {
            return IO.idbGetHistoryEntry ? await (look ? IO.idbGetHistoryEntry(p.sym, p.cacheTf, { signal: look.signal }) : IO.idbGetHistoryEntry(p.sym, p.cacheTf))
              : { bars: await IO.idbGetHistory?.(p.sym, p.cacheTf), meta: null }
          } catch { return null } finally { look?.done() }
        })()
      : null
    if (!joined) { try { e = await IO.idbGet(p.sym, p.cacheTf) } catch { e = null } }
    const h = histRead ? await histRead : null
    const tailOf = () => (e?.bars?.length ? { ...decodeEntry(key, e), saved_at: e.savedAt ?? null, repair_from: e.repairFromT ?? null } : null)
    let tail = tailOf()
    // The deep-history segment, after the tail (prepend-only; the reducer judges reach,
    // identity — cache_key / history_rev / adj_basis from its stamp — and basis). An interior
    // hole is cut here: only the run after the NEWEST hole (the one reaching the tail) goes in.
    const all = histRead ? h?.bars : null
    const cut = all?.length ? _newestInteriorHoleEnd(all, p.cacheTf) : 0
    const deepRows = all?.length ? (cut > 0 ? all.slice(cut) : all) : null
    const deep = deepRows ? { bars: deepRows, history: true, ...decodeHistStamp(key, h.meta) } : null
    // ⚡ (2026-12-11) THE ROWS ARE BUILT BEFORE THE TWO DISPATCHES, IN SHORT TASKS (`_buildAhead`): the press's dispatch then
    // only merges. Still ONE PAINT: the tail and the history are applied together, in the task after the last chunk.
    const again = _deviceAgainPeek(key, p, tail)
    const ahead = await _buildAhead(key, [tail, deep, again ? { bars: again.rows, _device: true, ...(again.eth === true ? { eth: true } : null) } : null])
    // (F4) the chart asking may have changed session while the rows were built: the tail is decoded for the one asking now
    if (tail && !_sameSession(key, tail)) tail = tailOf()
    try {
      if (tail) {
        const held0 = registry.peek(key)
        const deviceHeld = !!held0 && held0.source === 'device' && !held0.restSeen
        // ⛔ (2026-12-10) A CURRENT DEVICE W / M COPY IS NOT OVERWRITTEN BY A SAVED ONE. It is the whole series (_deviceHit); the
        // saved rows replaced its own, bucket by bucket, and on a key a chart is on nothing put them back: the week as it was
        // when it was saved, under the device copy's stamp. One of a newer history (a split since the build) still lands.
        // (held0 is read after the rows were built ahead: the entry as the dispatch would find it)
        // ⛔ (2026-12-13) ...AND ONE OF A "NEWER" HISTORY THAT ENDS BEFORE THE DEVICE COPY DOES IS NOT ONE EITHER: a history_rev
        // is an epoch-summed number (bar_contract), so a copy saved in November read newer than December's build, replaced
        // the device's whole series and painted until the device copy took the key back (reducer `_deviceOverSaved` 'wm').
        // ⛔⛔ (2026-12-23) ...AND ONE WRITTEN BEFORE THE DEVICE COPY'S PACK WAS BUILT NEVER LANDS ON ITS ROWS (`_savedBeforeBuild`)
        const olderThanBuild = _savedBeforeBuild(key, held0, e.savedAt, p.tf, e.meta?.serverStamped)
        const overWm = (deviceHeld && (p.tf === 'W' || p.tf === 'M') && !savedWmBehind(savedAt.get(key) ?? null, now())
          && (!(tail.history_rev > held0.historyRev) || _wmEndsBefore(tail, held0, p.tf)))
          || olderThanBuild
        if (!overWm || (held0.deviceRows === true && _apart(key, held0, tail.bars, p.tf))) {
          registry.dispatch(key, { type: ACTION.IDB_HIT, key, gen, payload: { ..._addsNothingEmpty(key, tail), ..._beforeBuild(key, held0, e.savedAt, p.tf, e.meta?.serverStamped), ..._disputeOf(key) } })
          _noteReplaced(key, held0, 'idb', tail)
        }
        // (`_disputeOf`) neither copy holds the key now: this one goes to no other reader, and the device's is not offered again
        const disputed = registry.peek(key)?.priceDispute === true
        // IDB → mem promotion (the legacy warmers' `_promote`): the synchronous readers (the
        // handoff's mem fast path, useDayFacts) see a disk copy once it is hydrated. With its
        // OWN stamp and envelope, never now (every age rule still judges it by its write
        // time), and only when mem held nothing for the key.
        // ⛔ (2026-12-23, review of #6224 F3) ...never a copy held back as older than the device copy's build (`_savedBeforeBuild`):
        // promoted, the synchronous readers read it, and after an eviction the next visit painted it before the device's
        if (!m?.bars?.length && !olderThanBuild && !disputed) {
          try { IO.memPutMonotonic(p.sym, p.cacheTf, e.bars, { savedAt: e.savedAt ?? null, meta: e.meta ?? null }) } catch { /* derived */ }
          if (!overWm && !_copyKept(key, p, held0)) _noteSaved(key, e.savedAt, e.meta?.serverStamped)
        }
        // the device copy held the key and this saved copy joined it: the key stays the device's (_deviceAgain)
        if (deviceHeld && !disputed) _deviceAgain(key, p, gen, held0.developing, urgent, again)
      }
      if (deep) {
        const before = registry.peek(key)
        registry.dispatch(key, { type: ACTION.IDB_HIT, key, gen, payload: _addsNothingEmpty(key, deep) })
        // Accepted ⇒ remember what the segment holds; refused (another history / basis, no
        // reach, a hole) ⇒ forget it, so the next write of a deep series re-writes it.
        if (registry.peek(key) !== before && cut === 0) _noteHist(key, all)
        else hist.delete(key)
      }
    } finally { for (const raw of ahead) dropPreIngested(raw) }
    ticket?.done()   // (the IndexedDB reads have answered: the bounded wait below is not theirs)
    if (dev) await Promise.race([dev, new Promise((resolve) => setTimer(resolve, DEVICE_HYDRATE_WAIT_MS))])
    return registry.peek(key)
  }

  return {
    /** Tests: what the applied-record ledger holds (identity tokens and counts, never a record). */
    __memAppliedForTests() { return [..._memApplied.values()].map((a) => ({ ...a })) },
    /** Start persisting `key` (refcounted). Returns its detach function. */
    attach(key) {
      const p = parseKey(key)
      if (!p || p.window) return () => {}
      let w = watched.get(key)
      if (!w) {
        w = { refs: 0, unsub: null, written: null, timer: null, writing: false, again: false, changedAt: null }
        watched.set(key, w)
        w.unsub = registry.subscribe(key, (s) => _changed(key, s))
        _changed(key, registry.getSnapshot(key))
      }
      w.refs++
      let done = false
      return () => { if (done) return; done = true; detach(key) }
    },
    detach,
    /** The saves' line (saveLine.js `stats`): what waits, what was replaced or let go. The page's account carries it too (`__uctBarBudget`). */
    saveLine() { return line.stats() },
    /**
     * Write `key` once, now, when no subscriber's watcher owns it (an ensure / prefetch nobody
     * is subscribed to). The watcher's rule: server-backed snapshots only (restSeen, rows
     * held), never a windowed key. The mem half lands before this returns; the IDB half is
     * the returned promise. A watched key is left to its watcher (no double write).
     */
    writeOnce(key, { startedAt = null } = {}) {
      const p = parseKey(key)
      const s = registry.peek(key)
      if (!p || p.window || watched.has(key) || !_saveable(s)) return Promise.resolve(false)
      return _put(key, s, startedAt ?? stamp()).then(() => true, () => false)
    },
    /**
     * ⭐ (2026-11-23, live-session CPU profile) `writeOnce`, AFTER THE DEBOUNCE AND AT IDLE, like a watched key's write: what
     * the store does with a warm's answer (store.ensure for a key nobody subscribes to). Written at once, its mem merge and
     * the IDB read-modify-write of the whole stored record ran 75-200 ms after the press that sent the warm, in the window
     * the charts draw in. Coalesced per key (a second answer inside the debounce moves it, and the newest ANSWER's own
     * snapshot is written: never the registry's at write time, see _writeSoonNow), at most WRITE_SOON_MAX waiting (past it
     * the oldest is written at once), and written at once by `flush` (the app's store flushes on pagehide and when the app
     * is hidden: index.js). The write is the same `_put` of the same snapshot: the cache's contents, caps and eviction are
     * what `writeOnce` makes. Known limit: on `pagehide` the flush's IndexedDB read-modify-write (and the @hist write after
     * it) may not finish before the page goes; a warm answer of the last ~1-3 s is then missing from the cache (derived
     * data, fetched again next session; nothing is corrupted). Returns whether it was scheduled.
     */
    writeSoon(key, { startedAt = null } = {}) {
      const p = parseKey(key)
      const s = registry.peek(key)
      if (!p || p.window || watched.has(key) || !_saveable(s)) return false
      const prev = soon.get(key)
      if (prev) { soon.delete(key); if (prev.timer != null) clearTimer(prev.timer) }
      const e = { s, startedAt: startedAt ?? stamp(), timer: null }
      soon.set(key, e)                                              // (newest last: the oldest is first out)
      while (soon.size > WRITE_SOON_MAX) _writeSoonNow(soon.keys().next().value)
      e.timer = setTimer(() => { e.timer = null; idle(() => { if (soon.get(key) === e) _writeSoonNow(key) }) }, debounceMs)
      return true
    },
    /** savedAt of the cache record the last hydrate of `key` read (mem, else IDB; the device copy's
     *  `through` for a device hit), or null. */
    savedAtOf(key) { return savedAt.get(key) ?? null },
    /** `through` (unix s) of the device copy `key` holds, or null. */
    deviceThroughOf(key) { return devThrough.get(key) ?? null },
    /** The day (ISO) the device said the server holds no row of, with the copy `key` holds, or null (barStore/quietDaily). */
    deviceNoDayOf(key) { return devNoDay.get(key) ?? null },
    /**
     * Bring a held DEVICE copy (no server answer yet) forward to the device's newest: synchronously
     * from the device's recent-read cache, else one worker read. The switch calls it on every peek of
     * such an entry (prefetch), so a copy warmed long ago is re-read before it is shown. Resolves true
     * when the entry moved. `urgent`: the member's own ask (`_devRead`). `newer`: the device rule REFUSED the copy held
     * ('stale'): the read asks for one newer than it (`_devRead` newerThan), so the client's recently-read cache does not
     * answer with the copy just refused (review of #2558, P4-L2). One read per key in flight, whatever asks (the client).
     */
    /**
     * ⭐ (2026-12-10) MAY AN OLD LOCAL W / M COPY OF `key` BE KEPT OFF THE SCREEN (deviceStore/fresh.savedWmBehind), for the chart
     * (useBarSnapshotBars) and the switch (prefetch.dailyCopyRefused)? Only where the device's copy can take its place: this
     * browser runs the device store and it serves W / M (a phone, a tablet, a killed store, packs not here: never, so
     * those show their saved copy as they always did). ⛔ Never for a key RELEASED: its wait ran out (`releaseWm`).
     */
    wmRefuses(key) {
      if (!_wmHere(parseKey(key))) return false
      const at = _wmReleased.get(key)
      return !(at != null && now() - at < WM_RELEASE_MS)
    },
    /** Does this browser's device serve the W / M `key`? */
    wmHere(key) { return _wmHere(parseKey(key)) },
    /** (2026-12-12) Must a saved daily copy of `key` wait for the device's answer before it is painted (`_dWaits`)? */
    dWaits(key) { try { return _dWaits(key) } catch { return false } },
    /** Did a wait for a better copy of the D / W / M `key` run out just now (`releaseWm`)? What is held is shown until then. */
    releasedNow(key) { const at = _wmReleased.get(key); return at != null && now() - at < WM_RELEASE_MS },
    /** ⛔ NO ANSWER NEVER MEANS NO CHART: the wait for a better W / M copy of `key` ran to its bound, so the saved one is shown
     *  (for WM_RELEASE_MS; a chart that has painted it keeps it). Any other key: nothing. */
    releaseWm(key) {
      const p = parseKey(key)
      if (!p || !(p.tf === 'W' || p.tf === 'M' || p.tf === 'D')) return   // (D: `dWaits`)
      _wmReleased.delete(key)
      _wmReleased.set(key, now())
      if (_wmReleased.size > 200) _wmReleased.delete(_wmReleased.keys().next().value)
    },
    refreshDevice(key, { urgent = false, newer = false, behind = false } = {}) {
      const p = parseKey(key)
      _wakeRead(key)   // the switch's own look at the key: a held warm read of it goes now
      // `behind` (2026-12-09): the member's own ask says the saved copy held is behind the clock (_savedHeld above)
      const s0 = registry.peek(key)
      const vouched = urgent === true && behind === true && !_deviceMay(s0) && _savedHeld(s0)
      if (!p || p.window || !_devKey(p) || !(vouched || _deviceMay(s0))) {
        if (s0 && !s0.restSeen) _note(key, 'not-asked', null, s0, behind === true)
        return Promise.resolve(false)
      }
      const gen = registry.getSnapshot(key).gen
      const dtf = _devTf(p, key)
      try { if (_deviceHit(key, p, gen, DEV.peek(p.sym, dtf), null, false, vouched)) return Promise.resolve(true) } catch { /* optional */ }
      // (2026-12-06) a symbol the build proved absent (_deviceAbsent): the entry moved; the read below still goes
      let claimed = false
      try { claimed = _deviceAbsent(key, p, gen) } catch { claimed = false }
      const held = newer === true ? devThrough.get(key) : null
      if (Number.isFinite(held)) {
        const m = newerMiss.get(key)
        if (m && m.through === held && steady() - m.at < NEWER_RETRY_MS) return Promise.resolve(false)
      }
      return Promise.resolve().then(() => _devRead(p, dtf, urgent, held)).then((got) => {
        if (!got) _note(key, 'no-copy', null, registry.peek(key), vouched)
        const moved = _deviceHit(key, p, gen, got, null, false, vouched)
        if (Number.isFinite(held)) { if (moved) newerMiss.delete(key); else _noteMiss(key, held) }
        return moved || claimed
      }).catch(() => claimed)
    },
    /** (diagnostics) `trail` for `key`, its times as ages (ms), the last 5 s only; null where none is kept or none is there */
    deviceTrailOf(key) {
      const now = _nowMs()
      const list = (trail?.get(key) || []).filter((e) => now - e.at < 5000)
      return list.length ? list.map(({ at, ...e }) => ({ ago: Math.round(now - at), ...e })) : null
    },
    /** Stop listening for a kill (the store's dispose). */
    dispose() {
      try { offKill?.() } catch { /* gone */ }
      try { offEth?.() } catch { /* gone */ }
      try { offSubscribe?.() } catch { /* gone */ }
      try { offAcquire?.() } catch { /* gone */ }
      try { gate.wakeAll() } catch { /* nothing held */ }
    },
    /** Run the device joins waiting for idle on `key` now: the network calls it just before the key's answer (index.js).
     *  Only with a device source: with the store off it is not there at all, so the network's call reads one missing
     *  property and stops (index.js `beforeAnswer`). */
    ...(DEV ? { flushJoins } : {}),
    /**
     * ⭐ (zero-network PR 3.2) Does `key`'s entry start at the first bar of its symbol's WHOLE served series, as a device
     * copy said it (wholeFirst)? Then nothing older exists and the deep history join is not due (network `wholeHistory`).
     * Read against the entry NOW: rebuilt on another basis, or trimmed, it no longer starts there and the join is due.
     * False whenever it cannot say (no device source, no whole copy seen for the key, an empty entry).
     */
    deviceWhole(key) {
      const f = wholeFirst.get(key)
      if (!Number.isFinite(f)) return false
      const bars = registry.peek(key)?.bars
      return !!bars?.length && bars[0].t <= f
    },
    /**
     * ⭐ (2026-12-30) WHERE DOES `key`'s SERIES START, AS THE DEVICE'S COPY SAYS IT? The first bar (unix s) of its D / W / M copy when
     * that copy is the WHOLE series (`wholeFrom`) and last night's (deviceStore/fresh `deviceCopyOfLastNight`); else null. A
     * number or null where the copy is in memory, a promise of one where it must be read. For a key the SERVER filled first: the
     * copy never joins it (`_joinRefused` 'answered'), so `deviceWhole` above cannot speak for it. Only the copy's word is
     * used here, none of its rows (network `_askCopyStart`). Changes nothing; never throws, never
     * rejects: a read that FAILS is counted (`wholeStartFailures`) and states no start, so the history is waited for as before.
     */
    wholeStart(key, { urgent = false } = {}) {
      const p = parseKey(key)
      const tf = p && isDateTf(p.tf) ? _devTf(p, key) : null
      if (tf == null || deviceStoreKillSeen()) return null
      const word = (got) => (got && !deviceStoreKillSeen() && Number.isFinite(got.wholeFrom) && deviceCopyOfLastNight(got.through, now()) ? got.wholeFrom : null)
      let got = null
      try { got = DEV.peek(p.sym, tf) } catch { got = null }
      if (got) return word(got)
      return Promise.resolve().then(() => _devRead(p, tf, urgent)).then(word).catch(_startReadFailed)
    },
    /** Diagnostics: how many reads for `wholeStart` failed on this page. */
    wholeStartFailures: () => _startReadFailures,
    /**
     * (2026-12-07) Is `key`'s entry a device copy that holds EVERY regular-session bar the server can serve of its
     * symbol (rthFirst)? Then a regular-hours view of it has nothing more to wait for: it paints at once however few
     * rows it holds (prefetch `_viewRows`). Read against the entry NOW: still the device's copy, still starting at that
     * first bar. False whenever it cannot say.
     */
    deviceRthWhole(key) {
      const f = rthFirst.get(key)
      if (!Number.isFinite(f)) return false
      const s = registry.peek(key)
      return s?.source === 'device' && !!s.bars?.length && s.bars[0].t === f
    },
    /**
     * ⭐ (2026-12-30, the chart-speed sprint) DOES `key`'s ENTRY, WHOEVER'S ROWS IT HOLDS, REACH BACK TO THE SYMBOL'S LISTING? The pack
     * names the first regular-session bar of the series and the symbol was listed on that day (`listedFirst`), so a copy whose
     * first regular-session row IS that bar lacks nothing: a regular-hours view of it paints at once (prefetch `_viewRows`).
     * `deviceRthWhole` says it of the device's own copy only. Once the server's answer held the key (on a thin ticker it had by
     * the press) the name no longer counted, and the switch waited 90 to 490 ms for the history lake to say there is nothing
     * older (29 of the 6,082 presses of the four goal runs of 2026-12-28 and 29 were held by nothing else).
     * ⛔ EXACTLY that bar. A first row that is LATER is an answer cut short (JUDO 15m: 23 rows from 2026-11-30, the series starts
     * 2026-03-26). A regular-session row that is EARLIER: the name is out of date, and more may come. Rows of the pre-market in
     * front of the bar are not looked at. Nor a copy with a hole marked in it (`localHoleFrom`: the reducer's rule for the mark
     * `whole_from` too). Never once this page has seen the device store's kill. Switch `uct.press.wholeName`.
     * ⭐ (2027-01-01: five wide clicks of 69 waited for it) THE PACK NEED NOT NAME THE SERIES: 'day' when the first regular-session row
     * is of the day the daily series begins AND the lake's index in this page names nothing older than the first row held. ⛔ BOTH: for
     * 189 of 5,128 tickers listed since June 2023 the lake holds an earlier company's bars, which would join under the picture.
     * Switch `uct.press.listingDay`.
     */
    heldFromListing(key) {
      if (deviceStoreKillSeen()) return false
      const f = pressWholeNameOn() ? listedFirst.get(key) : undefined
      const day = pressListingDayOn() ? firstDay.get(parseKey(key)?.sym) : undefined
      const s = f === undefined && day === undefined ? null : registry.peek(key)
      const first = s && s.localHoleFrom == null ? s.bars.find((b) => isRthBar(b.t))?.t : undefined
      if (first === undefined) return false
      return first === f || (day !== undefined && etDateOf(first) === day && lakeFrom?.(key) >= s.bars[0].t && 'day')
    },
    /** Write every pending key now (page hide / the app hidden / tests): the watched keys' and the warm answers' (writeSoon). */
    async flush() {
      try { gate.wakeAll() } catch { /* nothing held */ }   // a save held for input quiet goes now: the page may not come back
      const keys = [...watched.keys()]
      for (const k of keys) { const w = watched.get(k); if (w?.timer != null) { clearTimer(w.timer); w.timer = null } }
      // (the line LAST: it starts what the writes made here left waiting, and those have taken the places of the older ones)
      await Promise.all([...keys.map((k) => _write(k, null, null, { sync: true })), ...[...soon.keys()].map((k) => _writeSoonNow(k, { sync: true })), line.flush()])
    },
    /**
     * Hydrate `key` from the caches: the mem record first (same frame), then IDB. Each hit is
     * dispatched with the gen it was read under, so a hit that lands after an invalidate is
     * dropped by the reducer.
     */
    /**
     * The SYNCHRONOUS half of `hydrate`: the mem record only. For a reader that already has an
     * entry holding no rows (a peek made it before a warmer promoted the key to the mem cache)
     * and must not start another pair of IDB reads to look again. Returns the mem entry or null.
     * With no mem record, an entry holding nothing also takes the on-device store's copy when its
     * recently-read cache has it (synchronous: a neighbour the warm already read paints this tick).
     */
    hydrateMem(key) {
      // (a caller's own second look at a key whose entry holds nothing: a held warm read of it goes now)
      _wakeRead(key)
      return _hydrateMem(key)
    },
    /** The end of the reads of `key` something waits on now (`hydrate`), or null: none is running. */
    reading(key) { const set = awaitedReads.get(key); return set?.size ? Promise.allSettled([...set]) : null },
    /**
     * ⚡ (2026-12-02) `warm: true`: NOTHING WAITS ON THIS READ (a list's warm, a warm from the edge). Its IndexedDB reads
     * (the tail record and the `@hist` segment: the structured clone of the stored rows, about 6 s of main-thread time
     * in the profiled run, the worst single task 190 ms) are held until input is quiet (the gate above). The mem half
     * and the on-device read are not held. ⛔ THE DEFAULT IS NOT WARM: a caller that does not say so is never delayed,
     * and `urgent` (the device store's lane) says nothing about waiting either way. A warm read is not held when a chart
     * shows the key (`onScreen`), and a held one goes at once when anything starts waiting on the key: a hydrate that
     * is not warm (the held read then JOINS it: one read of the record, not two), `hydrateMem`, `refreshDevice`, a
     * subscriber or a display pin of the key (the registry), `flush`.
     * `onRead()`: called once, when the read is about to be made: at once for a read that is not held, at the release
     * for a held one. A caller that pins the key while it reads pins THERE (review of #3721, F2: a pin held through the
     * wait read as "something holds this key" to network.js for up to 2 s, on every row a scan passed).
     */
    hydrate(key, { urgent = false, warm = false, onRead = null } = {}) {
      let shown = false
      try { shown = onScreen?.(key) === true } catch { shown = false }
      const holdable = warm === true && !shown
      // (review of #4777) the mem and device rows are built ahead only for a held warm read: nothing waits on it in its call
      const run = _hydrate(key, { urgent, holdable, onRead, background: holdable })
      if (!holdable) {
        let set = awaitedReads.get(key)
        if (!set) { set = new Set(); awaitedReads.set(key, set) }
        set.add(run)
        const done = () => { set.delete(run); if (!set.size && awaitedReads.get(key) === set) awaitedReads.delete(key) }
        run.then(done, done)
        _wakeRead(key)
      }
      return run
    },
    /** A caller is looking at `key` now and starts no read of its own (a synchronous look at an entry that exists): a
     *  held warm read of it goes at once. */
    wakeRead(key) { _wakeRead(key) },
    /** Test / diagnostics: the quiet gate's counters ({ held, released, woken, bound, waiting }). */
    quietStats() { return gate.stats() },
    /**
     * Pack import facade: the universe/intraday pack lands through barsIDB.idbImportPack
     * (its keep-local rule unchanged); every entry whose key the registry holds is also
     * seeded into its store (`seed-from-pack`).
     */
    async importPack(entries, opts) {
      const res = await IO.idbImportPack(entries, opts)
      for (const e of entries || []) {
        if (!e?.sym || !e?.tf || !e?.bars?.length) continue
        let key
        try { key = keyOf({ sym: e.sym, tf: e.tf, session: String(e.tf) === '60e' ? 'eth' : 'rth' }) } catch { continue }
        if (registry.has(key)) registry.dispatch(key, { type: ACTION.SEED_FROM_PACK, key, payload: { bars: e.bars, ..._disputeOf(key) } })
      }
      return res
    },
    /** Test / diagnostics. */
    stats() { return { watched: watched.size, writing: [...watched.values()].filter((w) => w.writing).length, soon: soon.size } },
  }
}
