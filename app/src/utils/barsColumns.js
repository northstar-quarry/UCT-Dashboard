// app/src/utils/barsColumns.js
//
// ⚡ THE COLUMNAR BAR CHUNK (record layout 3): one typed array per column instead of one object per row.
//
// Why (2026-12-02, the /charts profile at 4x CPU): the device bar store's time on the page is the self time of the
// IndexedDB `onsuccess` handlers, which is reading `req.result`, which is the structured-clone deserialisation of row
// OBJECTS; on the write side it is their serialisation at `put`. Chunks of 512 rows (layout 2, barsIDBChunks.js) bound
// the rows per task, not the cost per row. A chunk stored as six Float64Array columns deserialises as six buffer copies.
//
// This module is the CODEC ONLY: pure, no IndexedDB, no DOM, no import. Every store that keeps bars on the device in
// chunks uses it, so they share one record shape.
//
// THE RECORD
//   { layout: 3, n, tk, t, o, h, l, c, v }      (+ the owner's `key`, which this module never reads)
//   n   rows in the chunk (>= 1)
//   tk  how to read `t`: 's' = unix seconds (intraday), 'd' = days since 1970-01-01 UTC (D / W / M)
//   t o h l c v   one typed array each, length n; `t` strictly ascending
//
// ⛔ LOSSLESS OR NOT COLUMNAR. `encodeColumns` returns null unless the rows can be rebuilt EXACTLY: every row holds the
// six keys t o h l c v and nothing else, o h l c v are numbers (NaN, the infinities and -0 keep their bits in a
// Float64Array), and `t` is a finite number ('s') or a 'YYYY-MM-DD' label of a real calendar day ('d'). A null volume,
// an extra vendor field, a time out of order: the caller stores that chunk as rows, as before. A wrong chart is worse
// than a slow one.
// ⛔ A 'd' TIME COLUMN IS THE DAY NUMBER, NOT SECONDS. The on-device pack store (data/deviceStore/codec.js) also hands the
// page six Float64Array columns, but its D / W / M `t` is UTC-midnight SECONDS (day = t / 86400). Anything that writes
// device rows into a chunk goes through `encodeColumns` with rows carrying the 'YYYY-MM-DD' label; that `t` column is
// never copied as it is. `encodeColumns` refuses a 'd' row whose time is a number: that guard is total. `decodeColumns`
// refuses a 'd' column holding seconds only by MAGNITUDE (as day numbers they fall past the year 9999): midnight seconds
// within about 40 days of the epoch are also valid day numbers, so a record is trusted to be what its writer encoded.
// A WRITER writes Float64Array for every column. A READER reads each column by index and accepts any typed-array class
// there, so a later writer can tighten a column without a new layout.

export const COLUMNAR_LAYOUT = 3
/** The columns, in the key order a row is rebuilt with. */
export const COLUMNS = Object.freeze(['t', 'o', 'h', 'l', 'c', 'v'])
export const TIME_SECONDS = 's'
export const TIME_DAYS = 'd'

const DAY_MS = 86400000
const INTRADAY_TFS = new Set(['1', '5', '15', '30', '60', '60e'])
const DATE_TFS = new Set(['D', 'W', 'M'])

/** How a timeframe's cached rows carry their time: 's' (unix seconds), 'd' (a 'YYYY-MM-DD' label), or null (not a
 *  timeframe this codec knows: store rows). */
export function timeKindOf(tf) {
  const s = String(tf)
  if (INTRADAY_TFS.has(s)) return TIME_SECONDS
  if (DATE_TFS.has(s)) return TIME_DAYS
  return null
}

// one string per day, shared by every series decoded on the page (the same trading days repeat in every symbol)
const LABEL_CACHE_MAX = 60000
const _labels = new Map()
/** Day number (an integer, days since 1970-01-01 UTC) -> 'YYYY-MM-DD'; null outside the years 0000-9999. */
export function dayLabelOf(day) {
  if (!Number.isInteger(day)) return null
  const hit = _labels.get(day)
  if (hit !== undefined) return hit
  const d = new Date(day * DAY_MS)
  const y = d.getUTCFullYear()
  if (!(y >= 0 && y <= 9999)) return null
  const m = d.getUTCMonth() + 1, dd = d.getUTCDate()
  const label = `${String(y).padStart(4, '0')}-${m < 10 ? '0' : ''}${m}-${dd < 10 ? '0' : ''}${dd}`
  if (_labels.size >= LABEL_CACHE_MAX) _labels.clear()
  _labels.set(day, label)
  return label
}

const LABEL_RE = /^(\d{4})-(\d{2})-(\d{2})$/
/** 'YYYY-MM-DD' -> its day number, or null when the string is not exactly the label of a real day ('2026-02-30', a
 *  time-of-day suffix, one-digit fields: all null). */
export function dayNumberOf(label) {
  if (typeof label !== 'string') return null
  const m = LABEL_RE.exec(label)
  if (!m) return null
  const y = +m[1]
  const d = new Date(0)
  d.setUTCFullYear(y, +m[2] - 1, +m[3])          // (Date.UTC reads a year below 100 as 19xx)
  const day = d.getTime() / DAY_MS
  return Number.isInteger(day) && dayLabelOf(day) === label ? day : null
}

// ⛔ THE SIX KEYS IN THE ORDER t o h l c v, AND NOTHING ELSE (review of #3714). The order is part of "rebuilt exactly":
// barsIDBChunks `hashRows` mixes a row's values in the row's own key order, and a decoded row is always t o h l c v. A
// row keyed {o,h,l,c,v,t} stored as columns would decode to rows whose hash is not the one its manifest recorded, and
// the chunk would read as corrupt. Such a row is stored as a row.
function _plainSix(r) {
  if (r === null || typeof r !== 'object' || Array.isArray(r)) return false
  let k = 0
  for (const key in r) {
    if (k >= 6 || key !== COLUMNS[k] || !Object.prototype.hasOwnProperty.call(r, key)) return false
    k++
  }
  return k === 6
}

/**
 * Rows ({t,o,h,l,c,v}, ascending) -> the columnar record's fields, or null when they cannot be stored losslessly (the
 * caller stores them as rows). `tk`: 's' or 'd' (timeKindOf of the series' timeframe).
 */
export function encodeColumns(rows, tk) {
  if ((tk !== TIME_SECONDS && tk !== TIME_DAYS) || !Array.isArray(rows) || rows.length < 1) return null
  const n = rows.length
  const t = new Float64Array(n), o = new Float64Array(n), h = new Float64Array(n)
  const l = new Float64Array(n), c = new Float64Array(n), v = new Float64Array(n)
  let prev = -Infinity
  for (let i = 0; i < n; i++) {
    const r = rows[i]
    if (!_plainSix(r)) return null
    if (typeof r.o !== 'number' || typeof r.h !== 'number' || typeof r.l !== 'number' || typeof r.c !== 'number' || typeof r.v !== 'number') return null
    let time
    if (tk === TIME_SECONDS) {
      time = r.t
      if (typeof time !== 'number' || !Number.isFinite(time)) return null
    } else {
      time = dayNumberOf(r.t)
      if (time === null) return null
    }
    if (!(time > prev)) return null
    prev = time
    t[i] = time; o[i] = r.o; h[i] = r.h; l[i] = r.l; c[i] = r.c; v[i] = r.v
  }
  return { layout: COLUMNAR_LAYOUT, n, tk, t, o, h, l, c, v }
}

// (a 64-bit integer array holds bigints: no row value is one, and mixing one into a number throws)
const _BIG = [typeof BigInt64Array === 'function' ? BigInt64Array : null, typeof BigUint64Array === 'function' ? BigUint64Array : null].filter(Boolean)
const _isBigArray = (a) => _BIG.some((C) => a instanceof C)
const _isColumn = (a, n) => ArrayBuffer.isView(a) && !(a instanceof DataView) && !_isBigArray(a) && a.length === n

/** Is `rec` a well-formed columnar record? (the layout, a row count, a known time kind, six columns of that length) */
export function isColumnar(rec) {
  if (!rec || rec.layout !== COLUMNAR_LAYOUT) return false
  const n = rec.n
  if (!Number.isInteger(n) || n < 1) return false
  if (rec.tk !== TIME_SECONDS && rec.tk !== TIME_DAYS) return false
  return _isColumn(rec.t, n) && _isColumn(rec.o, n) && _isColumn(rec.h, n) && _isColumn(rec.l, n) && _isColumn(rec.c, n) && _isColumn(rec.v, n)
}

/** A columnar record -> its rows ({t,o,h,l,c,v}, new plain objects; a 'd' time as its 'YYYY-MM-DD' label), or null when
 *  the record is not a well-formed columnar one (a 'd' time that is no day number, a time out of order included). */
export function decodeColumns(rec) {
  if (!isColumnar(rec)) return null
  const { n, t, o, h, l, c, v } = rec
  const days = rec.tk === TIME_DAYS
  const out = new Array(n)
  let prev = -Infinity
  for (let i = 0; i < n; i++) {
    const raw = t[i]
    if (!(raw > prev)) return null
    prev = raw
    let time = raw
    if (days) { time = dayLabelOf(raw); if (time === null) return null }
    else if (!Number.isFinite(raw)) return null
    out[i] = { t: time, o: o[i], h: h[i], l: l[i], c: c[i], v: v[i] }
  }
  return out
}

// ── the content hash, straight from the columns: the value barsIDBChunks `hashRows` gives for the decoded rows (that
// hash mixes every own value of every row in key order; here the key order is always t o h l c v). The rail
// (barsColumns.test.js) holds the two equal on random chunks: it is the owner of that agreement, not this comment. ──
const _f64 = new Float64Array(1)
const _u32 = new Uint32Array(_f64.buffer)
function _mixNum(hh, x) {
  _f64[0] = x
  hh = Math.imul(hh ^ _u32[0], 16777619)
  return Math.imul(hh ^ _u32[1], 16777619)
}
function _mixStr(hh, s) {
  hh = Math.imul(hh ^ 0x73, 16777619)
  for (let i = 0; i < s.length; i++) hh = Math.imul(hh ^ s.charCodeAt(i), 16777619)
  return hh
}
/** The content hash of the rows `decodeColumns(rec)` gives, with no row built; null exactly when `decodeColumns` gives
 *  null (the same checks: the record's shape, every time in order, a finite time or a real day). */
export function hashCols(rec) {
  if (!isColumnar(rec)) return null
  const { n, t, o, h, l, c, v } = rec
  const days = rec.tk === TIME_DAYS
  let hh = 2166136261
  let prev = -Infinity
  for (let i = 0; i < n; i++) {
    const raw = t[i]
    if (!(raw > prev)) return null
    prev = raw
    hh = Math.imul(hh ^ 0x7c, 16777619)
    if (days) { const label = dayLabelOf(raw); if (label === null) return null; hh = _mixStr(hh, label) }
    else { if (!Number.isFinite(raw)) return null; hh = _mixNum(hh, raw) }
    hh = _mixNum(hh, o[i]); hh = _mixNum(hh, h[i]); hh = _mixNum(hh, l[i]); hh = _mixNum(hh, c[i]); hh = _mixNum(hh, v[i])
    hh = Math.imul(hh ^ 6, 16777619)
  }
  return `${(hh >>> 0).toString(36)}.${n}`
}

/**
 * The record's column buffers, each once: the transfer list of a `postMessage` that hands the chunk to another thread.
 * ⛔ A transfer DETACHES the whole buffer. A column that is a view of part of a buffer (a subarray: another offset, or
 * fewer bytes than the buffer holds) shares it with data this record does not own, so a record holding one names NO
 * buffer at all: the message then copies it. A SharedArrayBuffer is never transferable and is left out.
 */
export function columnBuffers(rec) {
  const out = []
  if (!isColumnar(rec)) return out
  const shared = typeof SharedArrayBuffer === 'function' ? SharedArrayBuffer : null
  for (const k of COLUMNS) {
    const a = rec[k]
    const b = a.buffer
    if (shared && b instanceof shared) continue
    if (a.byteOffset !== 0 || a.byteLength !== b.byteLength) return []
    if (!out.includes(b)) out.push(b)
  }
  return out
}
