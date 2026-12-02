// ⚡ THE CHUNKED INTRADAY TAIL RECORD (2026-11-30, the 40 ms scoreboard; record layout 2).
//
// Run 46516651324 (production, source-mapped): `idbPutMonotonic`'s read-modify-write spent 1,784 ms of the score sweep
// inside ONE IndexedDB `onsuccess` (barsIDB.js:481), 1,550 ms of it the onsuccess's own time: reading `req.result`
// deserialises the WHOLE stored series (up to 3,000 row objects) before the merge can look at it. Each write landed as
// one 46-103 ms task inside a keystroke or a hover. The write then merged in that onsuccess (81 ms) and put the whole
// series back (a structured clone of every row, 128 ms).
//
// Layout 2 stores an intraday tail as a MANIFEST under the series key plus CHUNK records under `<key>#<id>`. A chunk
// holds the rows whose time falls in one fixed window of CHUNK_ROWS bar slots (`chunkIdOf`: a pure function of `t` and
// the timeframe, so a row always lands in the same chunk). The manifest lists every chunk ({ id, n, t0, t1, h, og, sg })
// and carries the record's own fields (v, lastT, firstT, n, savedAt, meta, wseq). A write:
//   1. reads the manifest alone (a few hundred bytes), and only the chunks the merge rule needs (`chunksNeeded`): none
//      when the answer covers what is stored, which is the persist layer's normal write;
//   2. merges OUTSIDE any transaction (barsMerge `mergeMonotonic`, the one write rule, on that region alone);
//   3. in one readwrite transaction, checks that the manifest is still the one it read (`wseq`), then puts only the
//      chunks whose content changed (`h`, a hash of their rows) and the manifest, and deletes the chunks that left.
// A reader (idbGet) gets the manifest and its chunks in ONE readonly transaction, so it always sees one write whole.
//
// ⛔ The validity rules (`_entryReadable`) run on the WHOLE rows at read time, as before. The write side asks
// `manifestReadable` instead, from per-chunk flags computed over EVERY row of each chunk when it was written: never
// looser than the reader (the 60m grid flag `og` checks every row, the reader probes the ends; the splice flag `sg` and
// the gaps between chunks are the reader's own 7-day rule), so a write can never keep alive what a read refuses.
// ⛔ Intraday TAIL records and the intraday `@hist` segment are chunked (`chunkable`). Every pack IMPORT still writes
// layout 1 (one record holding `bars`), which every reader still reads.
// ⚡ (2026-12-02, no record read whole) A D / W / M record of more than CHUNK_ROWS rows is chunked too (`dailyChunkable`).
// Its rows carry `t` as a 'YYYY-MM-DD' label, so its chunk windows are counted in DAYS: CHUNK_ROWS days for D, 7 times
// that for W, 28 times that for M (a window can never hold more than CHUNK_ROWS rows: one row a day, a week, a month at
// most). The label's day number is barsColumns `dayNumberOf` (the one owner of "which day is this label"). A daily
// manifest is judged by the reader's own daily rule, its age since `savedAt` (barsIDB DAILY_MAX_AGE_MS), and carries no
// grid or splice flag (neither rule is asked of D / W / M rows).
// ⚡ A write's cost is the region it touches: a chunk whose rows are the very row objects of the last write of the same
// key (the persist layer's encoder reuses them) takes its meta from `metaCache` (no hash, no grid check); only new or
// changed chunks are hashed and checked.
import { logicTfOf, isOnSixtyMinGrid } from '../components/chart/barTime'
import { dayNumberOf } from './barsColumns'

export const RECORD_LAYOUT_CHUNKED = 2
/** ⚡ (2026-12-02) layout 3: the same manifest and chunk keys, a chunk record holding COLUMNS (barsColumns.js) where its
 *  rows can be rebuilt exactly, rows where they cannot. A manifest that lists even one columnar chunk says 3, so code
 *  that knows only layout 2 reads it as absent (and replaces it whole) and never meets a chunk it cannot read. */
export const RECORD_LAYOUT_COLUMNAR = 3
/** Is `layout` one of the chunked layouts (a manifest plus chunk records)? */
export const isChunkedLayout = (layout) => layout === RECORD_LAYOUT_CHUNKED || layout === RECORD_LAYOUT_COLUMNAR
/** Bar slots per chunk window: a chunk holds at most this many rows (one per slot). */
export const CHUNK_ROWS = 512
/** The interior gap that makes a series a splice (barsIDB SPLICE_GAP_S, the server's BARS_SPLICE_GAP_DAYS). */
export const CHUNK_SPLICE_GAP_S = 7 * 86400

const TF_SEC = { '1': 60, '5': 300, '15': 900, '30': 1800, '60': 3600 }

/** Is `tf` a timeframe whose tail record is chunked? (the cache tf: '60e' too) */
export function chunkable(tf) {
  return Object.prototype.hasOwnProperty.call(TF_SEC, logicTfOf(String(tf)))
}

/** Days per bar slot of the date-labelled timeframes (M: the shortest month). */
const TF_DAYS = { D: 1, W: 7, M: 28 }
/** Is `tf` a date-labelled timeframe whose record is chunked once it holds more than CHUNK_ROWS rows? */
export function dailyChunkable(tf) {
  return Object.prototype.hasOwnProperty.call(TF_DAYS, String(tf))
}
// label -> day number (the same trading days repeat in every symbol; null for a string that is no day's label)
const DAY_CACHE_MAX = 60000
const _days = new Map()
function _dayOf(label) {
  if (typeof label !== 'string') return null
  let d = _days.get(label)
  if (d === undefined) {
    d = dayNumberOf(label)
    if (_days.size >= DAY_CACHE_MAX) _days.clear()
    _days.set(label, d)
  }
  return d
}

export function chunkSpanSec(tf) {
  return TF_SEC[logicTfOf(String(tf))] * CHUNK_ROWS
}

/** The chunk a row of time `t` belongs to (NaN for a time the timeframe cannot place). */
export function chunkIdOf(t, tf) {
  if (dailyChunkable(tf)) {
    const d = _dayOf(t)
    return d == null ? NaN : Math.floor(d / (TF_DAYS[String(tf)] * CHUNK_ROWS))
  }
  return Math.floor(t / chunkSpanSec(tf))
}

/** The chunk record's key. Zero-padded, so the store's key order is the chunks' time order. `g`: the write that put it
 *  (a chunk is staged under its own key before the manifest that lists it commits, so a reader never sees it early). */
export function chunkKey(key, id, g) {
  return `${key}#${String(id).padStart(9, '0')}${g ? `.${g}` : ''}`
}
/** Every chunk key of `key` sorts inside [chunkRangeLo, chunkRangeHi]. */
export const chunkRangeLo = (key) => `${key}#`
export const chunkRangeHi = (key) => `${key}#￿`

/** Can these rows be chunked at all? (every `t` a finite number, strictly ascending; with a date-labelled `tf`, every
 *  `t` the label of a real day, strictly ascending) */
export function rowsChunkable(rows, tf = null) {
  if (!Array.isArray(rows) || !rows.length) return false
  if (tf != null && dailyChunkable(tf)) {
    let prevDay = -Infinity
    for (let i = 0; i < rows.length; i++) {
      const d = _dayOf(rows[i]?.t)
      if (d == null || d <= prevDay) return false
      prevDay = d
    }
    return true
  }
  let prev = -Infinity
  for (let i = 0; i < rows.length; i++) {
    const t = rows[i]?.t
    if (typeof t !== 'number' || !Number.isFinite(t) || t <= prev) return false
    prev = t
  }
  return true
}

// ── the content hash of a chunk's rows (every own field value of every row, in order; the fields' names are the same
// shape for every row of a series, so only the values are mixed) ──
const _f64 = new Float64Array(1)
const _u32 = new Uint32Array(_f64.buffer)
function _mixStr(h, s) {
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h
}
function _mixVal(h, v) {
  if (typeof v === 'number') { _f64[0] = v; h = Math.imul(h ^ _u32[0], 16777619); return Math.imul(h ^ _u32[1], 16777619) }
  if (typeof v === 'string') return _mixStr(Math.imul(h ^ 0x73, 16777619), v)
  if (v === null || v === undefined) return Math.imul(h ^ (v === null ? 0x6e : 0x75), 16777619)
  if (typeof v === 'boolean') return Math.imul(h ^ (v ? 0x74 : 0x66), 16777619)
  // anything else (an object a vendor row may carry): its JSON
  let j
  try { j = JSON.stringify(v) } catch { j = String(v) }
  return _mixStr(Math.imul(h ^ 0x6f, 16777619), j ?? '')
}
export function hashRows(rows) {
  let h = 2166136261
  for (const r of rows) {
    h = Math.imul(h ^ 0x7c, 16777619)
    if (!r || typeof r !== 'object') { h = _mixVal(h, r); continue }
    let n = 0
    for (const k in r) { h = _mixVal(h, r[k]); n++ }
    h = Math.imul(h ^ n, 16777619)
  }
  return `${(h >>> 0).toString(36)}.${rows.length}`
}

// rows (the very objects) -> the meta computed for them, keyed by the chunk's first row: a chunk written again with the
// same row objects (an unchanged stretch of a re-written series) reuses it
const metaCache = new WeakMap()
function _cachedMeta(id, rows, tf) {
  const first = rows[0]
  if (!first || typeof first !== 'object') return null
  const c = metaCache.get(first)
  if (!c || c.id !== id || c.tf !== tf || c.rows.length !== rows.length) return null
  // the same objects, and frozen (a row that can still change proves nothing by its identity)
  for (let i = 0; i < rows.length; i++) if (c.rows[i] !== rows[i] || !Object.isFrozen(rows[i])) return null
  return c.meta
}
/** The chunk's manifest entry: its id, row count, first and last time, content hash, and the two validity flags. */
export function chunkMeta(id, rows, tf) {
  const hit = _cachedMeta(id, rows, tf)
  if (hit) return hit
  const meta = _chunkMeta(id, rows, tf)
  if (rows[0] && typeof rows[0] === 'object' && Object.isFrozen(rows[0])) metaCache.set(rows[0], { id, tf, rows: rows.slice(), meta })
  return meta
}
function _chunkMeta(id, rows, tf) {
  // D / W / M: neither the 60m grid nor the 7-day splice rule is asked of a date-labelled series
  if (dailyChunkable(tf)) return { id, n: rows.length, t0: rows[0].t, t1: rows[rows.length - 1].t, h: hashRows(rows), og: false, sg: false }
  const sixty = String(tf) === '60' || String(tf) === '60e'
  const ext = String(tf) === '60e'
  let og = false, sg = false, prev = null
  for (const r of rows) {
    const t = r.t
    if (sixty && !og && !isOnSixtyMinGrid(t, ext)) og = true
    if (prev !== null && t - prev > CHUNK_SPLICE_GAP_S) sg = true
    prev = t
  }
  return { id, n: rows.length, t0: rows[0].t, t1: rows[rows.length - 1].t, h: hashRows(rows), og, sg }
}

/** Rows (ascending) grouped by chunk id: [[id, rows], ...] ascending. */
export function groupByChunk(rows, tf) {
  const out = []
  let curId = null, cur = null
  for (const r of rows) {
    const id = chunkIdOf(r.t, tf)
    if (id !== curId) { cur = []; out.push([id, cur]); curId = id }
    cur.push(r)
  }
  return out
}

/** Would the reader's rules accept what this manifest describes? (the write side's question; see the header) */
/** `history`: the `@hist` segment's rule instead of the tail's (barsIDB _entryReadable): it expires `maxAgeMs` after its
 *  `createdAt`, and the tail's currentness is not its question. */
/** `daily`: a D / W / M manifest: the reader's daily rule instead (its age since `savedAt`, `dailyMaxAgeMs`). */
export function manifestReadable(m, { version, tailGapped, history = false, nowMs = Date.now(), maxAgeMs = Infinity, daily = false, dailyMaxAgeMs = Infinity }) {
  if (!m || !isChunkedLayout(m.layout) || !Array.isArray(m.chunks) || !m.chunks.length || !(m.n > 0)) return false
  if (m.v !== version) return false
  if (daily) return !history && (nowMs - (m.savedAt || 0)) <= dailyMaxAgeMs
  if (history) {
    const born = Number.isFinite(m.createdAt) ? m.createdAt : (m.savedAt || 0)
    if (nowMs - born > maxAgeMs) return false
  } else if (tailGapped(m.lastT)) return false
  let prevT1 = null
  for (const c of m.chunks) {
    if (c.og || c.sg) return false
    if (prevT1 !== null && c.t0 - prevT1 > CHUNK_SPLICE_GAP_S) return false
    prevT1 = c.t1
  }
  return true
}

/**
 * Which stored chunks the one write rule (barsMerge mergeMonotonic) needs to see for this answer, given the manifest:
 *   - curIsNewer: every chunk (the stored rows win every overlap: mergeDelta(answer, stored));
 *   - delta: the chunks from the answer's first chunk on (rows before it are kept as they are);
 *   - full: the chunk holding the answer's first time when stored rows lie before it (the seam row, and the rows before
 *     it in that chunk), and the chunks from the answer's last chunk on when stored rows lie after it.
 * Returns the ids (ascending).
 */
export function chunksNeeded(m, incoming, tf, { delta = false, curIsNewer = false } = {}) {
  const ids = m.chunks.map((c) => c.id)
  if (curIsNewer) return ids
  const firstId = chunkIdOf(incoming[0].t, tf)
  const lastId = chunkIdOf(incoming[incoming.length - 1].t, tf)
  if (delta) return ids.filter((id) => id >= firstId)
  const need = new Set()
  if (m.firstT < incoming[0].t) for (const id of ids) if (id === firstId) need.add(id)
  if (m.lastT > incoming[incoming.length - 1].t) for (const id of ids) if (id >= lastId) need.add(id)
  return ids.filter((id) => need.has(id))
}
