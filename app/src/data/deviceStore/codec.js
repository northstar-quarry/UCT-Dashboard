// app/src/data/deviceStore/codec.js — the first-frame seed pack, as the device store reads it.
//
// ⭐ THE CONTRACT IS docs/charts/first-frame-seed-format.md (`UFFSEED1`, version 1; the server's encoder is
// api/services/ffseed_format.py). One file per timeframe:
//
//     blob 0 | blob 1 | ... | trailer (ASCII JSON) | u64 LE trailer length | "UFFSEED1"
//
// trailer = {v:1, kind:"ffseed", tf, tunit, comp:"gzip"|"raw", build, asof, depth, fields:[10 names],
//            symbols:{SYM:[off,len,bars,first,last,asof,crc,body,pscale,vscale]}}
// Read ONCE when a timeframe file is opened: the worker keeps it as an index in memory (one Map from
// symbol to row, Float64Array columns). A symbol read is ONE positioned read of [off, off+len), the
// blob inflated (comp) to exactly `body` bytes, then historyLake/piece.js `decodeBody`: ONE owner of
// the column rule, whose column CRC proves every decoded value. price = int / pscale, volume = int /
// vscale. A failed check of any kind is a corrupt entry: never painted.
//
// ⭐ PLUGGABLE where the format says it may vary: the blob compression (`registerComp`), and the version
// (the magic's trailing digit: a `UFFSEED2` is refused until a reader for it exists).
// ⭐ TRAILER VERSION 2 (2026-12-19) = version 1 + `t_base` (tBaseOf): a D / W / M symbol whose series starts before 1970
// holds its times as `t - SEED_T_BASE`; decodeRecord adds the base back after the record is proven. Same framing and
// magic; a version-1-only reader refuses the trailer whole, so a stored time is never read as a true one.
// The inflate is SYNCHRONOUS (fflate, already an app dependency): the worker's read path is a sync
// positioned read, and the format doc measured a sync gunzip at 0.04-0.10 ms a symbol.

import { decodeBody } from '../historyLake/piece'
import { gunzipSync } from 'fflate'

export class DeviceFormatError extends Error {
  constructor(message) { super(message); this.name = 'DeviceFormatError' }
}
const fail = (m) => { throw new DeviceFormatError(m) }

export const SEED_MAGIC = 'UFFSEED1'
/** u64 trailer length + 8-byte magic. */
export const PACK_TAIL_BYTES = 16
/** A symbol entry's 10 numbers, in order (fixed in version 1; a change is a new version). */
export const SEED_FIELDS = Object.freeze(['off', 'len', 'bars', 'first', 'last', 'asof', 'crc', 'body', 'pscale', 'vscale'])
/** tf → tunit (seconds), format section 1. */
export const SEED_TUNIT = Object.freeze({ 1: 60, 5: 300, 15: 900, 30: 1800, 60: 1800, D: 86400, W: 86400, M: 86400 })
/** The one time base a record may be stored at (1800-01-01 UTC, unix s; api/services/ffseed_format.py `T_BASE`). */
export const SEED_T_BASE = -5364662400
const DATE_TFS = new Set(['D', 'W', 'M'])
const MAGIC_BYTES = new TextEncoder().encode(SEED_MAGIC)
const POWERS_OF_TEN = [1, 10, 100, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9]
const _utf8 = new TextDecoder('utf-8', { fatal: true })

// ── blob compression ─────────────────────────────────────────────────────────

/** comp → (blob, bodyLength) => body bytes. fflate's `out` is sized one past the body: a gzip member that
 *  inflates SHORT or LONG comes back at the wrong length (fflate truncates silently into a too-small
 *  buffer, measured), and the length check below refuses it. */
const COMPS = new Map([
  ['raw', (blob) => blob],
  ['gzip', (blob, n) => gunzipSync(blob, { out: new Uint8Array(n + 1) })],
])
/** Add a blob compression: `fn(blob: Uint8Array, bodyLength: number) -> Uint8Array`, synchronous. */
export function registerComp(name, fn) {
  if (typeof name !== 'string' || !name || typeof fn !== 'function') throw new TypeError('registerComp(name, fn)')
  COMPS.set(name, fn)
}
/** Is `comp` a blob compression this reader can inflate? */
export const hasComp = (comp) => COMPS.has(comp)
/** A blob → its body (`n` = the entry's decompressed length; a record's body of another length is refused
 *  by decodeBody's own length check). Throws DeviceFormatError. The ONE inflate of a blob: the daily delta
 *  (delta.js) inflates through it too. */
export function inflateBlob(comp, blob, n) {
  const fn = COMPS.get(comp)
  if (!fn) fail(`record: unknown comp ${JSON.stringify(comp)}`)
  try { return fn(blob, n) } catch (e) { fail(`record: inflate: ${e?.message || e}`) }
}

// ── the container ────────────────────────────────────────────────────────────

/** The trailer length from the file's last PACK_TAIL_BYTES bytes (magic checked). */
export function trailerLengthOf(tail, fileSize) {
  if (!(tail instanceof Uint8Array) || tail.length !== PACK_TAIL_BYTES) fail('pack: tail truncated')
  for (let i = 0; i < 8; i++) if (tail[8 + i] !== MAGIC_BYTES[i]) fail('pack: not a UFFSEED1 file')
  const dv = new DataView(tail.buffer, tail.byteOffset, 16)
  const len = dv.getUint32(0, true) + dv.getUint32(4, true) * 4294967296
  if (!Number.isSafeInteger(len) || len < 2 || len + PACK_TAIL_BYTES > fileSize) fail('pack: bad trailer length')
  return len
}

/**
 * Parse a trailer into the in-memory index. `dataEnd` = where the trailer starts (every blob must lie
 * inside [0, dataEnd)); `tf` = the timeframe this file was downloaded as (must be the trailer's).
 */
export function parseTrailer(bytes, dataEnd, { tf = null } = {}) {
  let tr
  try { tr = JSON.parse(_utf8.decode(bytes)) } catch { fail('pack: trailer is not JSON') }
  if (!tr || typeof tr !== 'object' || (tr.v !== 1 && tr.v !== 2) || tr.kind !== 'ffseed') fail('pack: not an ffseed v1 / v2 trailer')
  if (!Array.isArray(tr.fields) || tr.fields.length !== SEED_FIELDS.length || tr.fields.some((f, i) => f !== SEED_FIELDS[i])) {
    fail('pack: unknown entry fields')
  }
  const T = String(tr.tf)
  if (!Object.hasOwn(SEED_TUNIT, T) || tr.tunit !== SEED_TUNIT[T]) fail('pack: tf / tunit')
  if (tf != null && String(tf) !== T) fail(`pack: holds tf ${T}, expected ${tf}`)
  if (!COMPS.has(tr.comp)) fail(`pack: unknown comp ${JSON.stringify(tr.comp)}`)
  if (!tr.symbols || typeof tr.symbols !== 'object') fail('pack: no symbols')
  const syms = Object.keys(tr.symbols)
  const n = syms.length
  const cols = {}
  for (const f of SEED_FIELDS) cols[f] = new Float64Array(n)
  const row = new Map()
  for (let i = 0; i < n; i++) {
    const e = tr.symbols[syms[i]]
    if (!Array.isArray(e) || e.length !== SEED_FIELDS.length || !e.every((x) => Number.isSafeInteger(x) && x >= 0)) fail(`pack: entry ${syms[i]}`)
    const [off, len, bars, , , , , , pscale, vscale] = e
    if (len < 1 || off + len > dataEnd || bars < 1) fail(`pack: entry ${syms[i]} out of range`)
    if (!POWERS_OF_TEN.includes(pscale) || !POWERS_OF_TEN.includes(vscale)) fail(`pack: entry ${syms[i]} scales`)
    for (let k = 0; k < SEED_FIELDS.length; k++) cols[SEED_FIELDS[k]][i] = e[k]
    row.set(syms[i], i)
  }
  return { tf: T, tunit: tr.tunit, comp: tr.comp, build: tr.build ?? null, asof: tr.asof ?? null, count: n, row, ...cols,
    ...wholeOf(tr, 'pack'), ...rthWholeOf(tr, 'pack', row), ...seriesFromOf(tr, 'pack', row), ...endedOf(tr, 'pack', row),
    ...withRowBase(tBaseOf(tr, 'pack', row, tr.v === 2), row, n) }
}

/** {tBase, rowBase}: `rowBase` the time base of each row (Float64Array), or null when no row has one. */
function withRowBase({ tBase }, row, n) {
  if (!tBase.size) return { tBase, rowBase: null }
  const rowBase = new Float64Array(n)
  for (const [s, b] of tBase) rowBase[row.get(s)] = b
  return { tBase, rowBase }
}

/**
 * T_BASE (2026-12-19; the server's `ffseed_format.time_base_for`): symbol -> the time base its record is stored at (always
 * SEED_T_BASE), for a D / W / M series that starts before 1970. Every number of the record (body, first / last, column CRC) is
 * of stored times; decodeRecord adds the base. `required`: the trailer's version says the key is there (pack v2, delta v3);
 * it is there exactly then, else the file is refused, as it is for a malformed key or a name the file does not hold.
 * Returns {tBase: Map} for an index.
 */
export function tBaseOf(tr, what, row = null, required = false) {
  const has = Object.hasOwn(tr, 't_base')
  if (has !== required) fail(`${what}: version and t_base disagree`)
  if (!has) return { tBase: new Map() }
  const m = tr.t_base
  if (!m || typeof m !== 'object' || Array.isArray(m) || !DATE_TFS.has(String(tr.tf))) fail(`${what}: t_base`)
  const out = new Map()
  for (const [k, v] of Object.entries(m)) {
    if ((row && !row.has(k)) || v !== SEED_T_BASE) fail(`${what}: t_base`)
    out.set(k, v)
  }
  if (!out.size) fail(`${what}: t_base`)
  return { tBase: out }
}

/**
 * ENDED (2026-12-15, the W / M exceptions packs; the server's `ffseed_format.PackBuilder.mark_ended`, api/services/wm_served.py
 * `ended_on`): symbol -> the LAST SESSION (unix s, 00:00 UTC of its date) of a series whose stored daily ended before the
 * pack's as-of session; its W / M are composed through that session (resample.composeServed). One optional key: absent,
 * none is named (every older pack). Malformed, a name the file does not hold, or a session not before the as-of one: the
 * file is refused. Returns {ended: Map} for an index.
 */
export function endedOf(tr, what, row = null) {
  if (!Object.hasOwn(tr, 'ended')) return { ended: new Map() }
  const m = tr.ended
  const a = typeof tr.asof === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(tr.asof)
    ? Date.UTC(+tr.asof.slice(0, 4), +tr.asof.slice(5, 7) - 1, +tr.asof.slice(8, 10)) / 1000 : NaN
  if (!m || typeof m !== 'object' || Array.isArray(m) || !Number.isFinite(a)) fail(`${what}: ended`)
  const out = new Map()
  for (const [k, v] of Object.entries(m)) {
    if ((row && !row.has(k)) || !Number.isSafeInteger(v) || v < 0 || v % 86400 !== 0 || v >= a) fail(`${what}: ended`)
    out.set(k, v)
  }
  if (!out.size) fail(`${what}: ended`)
  return { ended: out }
}

/**
 * SERIES_FROM (2026-12-09, intraday packs; the server's `ffseed_format.PackBuilder.mark_series_from`, stated through
 * bars_fetch.series_from, the SAME authority as the /api/bars full answer's `series_from`): symbol -> the oldest row
 * (unix s) the server holds or would fetch of the stored series. One optional key: absent, none is named (every older
 * pack). Malformed, or a name the file does not hold: the file is refused. Returns {seriesFrom: Map} for an index.
 */
export function seriesFromOf(tr, what, row = null) {
  if (!Object.hasOwn(tr, 'series_from')) return { seriesFrom: new Map() }
  const m = tr.series_from
  if (!m || typeof m !== 'object' || Array.isArray(m)) fail(`${what}: series_from`)
  const out = new Map()
  for (const [k, v] of Object.entries(m)) {
    if ((row && !row.has(k)) || !Number.isSafeInteger(v) || v < 0) fail(`${what}: series_from`)
    out.set(k, v)
  }
  if (!out.size) fail(`${what}: series_from`)
  return { seriesFrom: out }
}

/**
 * RTH_WHOLE (2026-12-07, intraday packs; the server's `ffseed_format.PackBuilder.mark_rth_whole`): the symbols whose
 * window is EVERY regular-session bar the server can serve of them at this timeframe (a thin or young series: nothing
 * older exists). One optional key: absent, none is (every older pack). Malformed, or a name the file does not hold:
 * the file is refused. It is not `whole`: the copy holds the regular session only, so nothing skips a join on it; it
 * lets a regular-hours view paint a short copy at once (barStore/prefetch `_viewRows`).
 * Returns {rthWhole: Set} for an index. `row`: the file's symbols (a Map), when the caller has them.
 */
export function rthWholeOf(tr, what, row = null) {
  if (!Object.hasOwn(tr, 'rth_whole')) return { rthWhole: new Set() }
  const l = tr.rth_whole
  if (!Array.isArray(l) || !l.length || !l.every((x) => typeof x === 'string' && (!row || row.has(x)))) fail(`${what}: rth_whole`)
  return { rthWhole: new Set(l) }
}

/**
 * ⭐ WHOLE (2026-11-28, the full-depth daily pack; format doc section 3): `whole: true` says every symbol's window is
 * its WHOLE served series as of `asof` (nothing older exists on the server) except the symbols in `partial`. Two
 * optional keys: absent, nothing is whole (every older pack, every intraday pack). Malformed: the file is refused.
 * Returns {whole: boolean, partial: Set} for an index.
 */
export function wholeOf(tr, what) {
  if (!Object.hasOwn(tr, 'whole')) return { whole: false, partial: new Set() }
  if (tr.whole !== true || !Array.isArray(tr.partial) || !tr.partial.every((x) => typeof x === 'string')) fail(`${what}: whole / partial`)
  return { whole: true, partial: new Set(tr.partial) }
}

/** Is row `sym` of `index` its whole served series (see wholeOf)? */
export function isWhole(index, sym) {
  return index?.whole === true && !index.partial?.has(sym)
}

/** One index row as a plain object (diagnostics / tests). */
export function indexEntry(index, sym) {
  const i = index?.row.get(sym)
  if (i == null) return null
  const out = {}
  for (const f of SEED_FIELDS) out[f] = index[f][i]
  return out
}

/** Divide an exact-integer column by its scale, in place. */
function _scaleInPlace(col, scale) {
  if (scale !== 1) for (let i = 0; i < col.length; i++) col[i] /= scale
  return col
}

/**
 * Decode row `i` of `index` from its blob (exactly bytes [off, off+len) of the file). Returns
 * {t, o, h, l, c, v} Float64Arrays (t unix seconds; D: 00:00 UTC of the session date), or throws
 * DeviceFormatError. Never keeps a reference to `blob` (the caller reuses that buffer).
 */
export function decodeRecord(index, i, blob) {
  const n = index.body[i]
  const body = inflateBlob(index.comp, blob, n)
  // (a body of any length but `body` is refused by decodeBody's own length check: ONE copy of that guard)
  const header = { bars: index.bars[i], first: index.first[i], last: index.last[i], tunit: index.tunit,
    vscale: index.vscale[i], body: n, crc: index.crc[i] }
  let d
  try { d = decodeBody(header, body) } catch (e) { fail(`record: ${e?.message || e}`) }
  const ps = index.pscale[i]
  // the record is proven (decodeBody: first / last / column CRC, all of STORED times): its true times now
  const base = index.rowBase ? index.rowBase[i] : 0
  if (base) for (let k = 0; k < d.t.length; k++) d.t[k] += base
  return {
    t: d.t,
    o: _scaleInPlace(d.o, ps), h: _scaleInPlace(d.h, ps), l: _scaleInPlace(d.l, ps), c: _scaleInPlace(d.c, ps),
    v: _scaleInPlace(d.v, header.vscale),
  }
}
