// app/src/data/derive/columns.js
//
// ─── ⭐ A BARS ARRAY AS TYPED COLUMNS, AND BACK (2026-12-01, A1a: the derive worker's input) ──────────────────────────
//
// The derive worker (derive.worker.js) is handed a symbol's bars as COLUMNS, not objects: one Float64Array per field, so
// they cross the worker boundary as transferred buffers (no structured clone of 16,000 objects) and the derivations walk
// numbers, not properties. No SharedArrayBuffer: the site is not cross-origin isolated (YouTube iframes, cross-origin
// logos, OAuth popups would break), so a column is COPIED once and its copy transferred.
//
// ⛔ A COLUMN KEEPS EVERY VALUE THE OBJECT HELD, null AND undefined INCLUDED. The chart's derivations hand a bar's own
// values through (`open: b.o`, `value: b.v`): a candle of a bar whose `o` is null has `open: null`, a volume point of a
// bar with no `v` has `value: undefined`. A Float64Array cannot hold either, so a numeric column is
//   { f: Float64Array, k: Uint8Array | null }      k[i]: 0 a number (f[i]), 1 null, 2 undefined
// (`k` null when every value is a number: the common case costs nothing), and a column holding anything else (a string
// price, an object) is kept as the plain array it was ({ a: [...] }): never coerced.
// `t` is a Float64Array when every bar time is a number (intraday unix seconds), else the plain array (D/W/M dates).
//
//   barsToColumns(bars)             the columns (a FROZEN bars array is converted once: WeakMap memo)
//   columnsDelta(prevBars, bars)    { from, cols }: the rows from the first one that differs, as columns, or null
//   applyColumnsDelta(base, delta)  base's rows before `from`, then the delta's: the columns of the new array
//   columnsToBars(cols, a, b)       rows [a, b) as {t,o,h,l,c,v} objects (what the chart's derivations read)

export const NUM_FIELDS = Object.freeze(['o', 'h', 'l', 'c', 'v'])
const K_NUM = 0, K_NULL = 1, K_UNDEF = 2

/** One numeric column of values read by `at(i)`, i in [0, n). */
function numCol(n, at) {
  const f = new Float64Array(n)
  let k = null
  for (let i = 0; i < n; i++) {
    const x = at(i)
    if (typeof x === 'number') { f[i] = x; continue }
    if (x === null || x === undefined) {
      if (!k) k = new Uint8Array(n)
      k[i] = x === null ? K_NULL : K_UNDEF
      f[i] = NaN
      continue
    }
    // anything else: the plain values, never coerced
    const a = new Array(n)
    for (let j = 0; j < n; j++) a[j] = at(j)
    return { a }
  }
  return { f, k }
}
function timeCol(n, at) {
  const f = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const t = at(i)
    if (typeof t !== 'number') { const a = new Array(n); for (let j = 0; j < n; j++) a[j] = at(j); return a }
    f[i] = t
  }
  return f
}

/** The value at row i of a numeric column (exactly the object's value). */
export function valAt(col, i) {
  if (col.a) return col.a[i]
  if (col.k) { const k = col.k[i]; if (k === K_NULL) return null; if (k === K_UNDEF) return undefined }
  return col.f[i]
}
/** The column's value as `x || 0` reads it (the volume sums). */
export function numOr0(col, i) { return valAt(col, i) || 0 }

const _memo = new WeakMap()   // frozen bars array -> its columns
const _stats = { built: 0, memoHit: 0, rows: 0 }
export function columnsStats() { return { ..._stats } }

function _build(bars, a = 0, b = bars.length) {
  const n = b - a
  const cols = { n, t: timeCol(n, (i) => bars[a + i]?.t) }
  for (const k of NUM_FIELDS) cols[k] = numCol(n, (i) => bars[a + i]?.[k])
  _stats.built += 1
  _stats.rows += n
  return cols
}

/**
 * The columns of `bars`. A frozen array can never change, so its columns are built once and the same object answered
 * again (⛔ never written after: every reader shares it). An unfrozen array is converted each call.
 */
export function barsToColumns(bars) {
  if (!Array.isArray(bars)) return null
  if (Object.isFrozen(bars)) {
    const hit = _memo.get(bars)
    if (hit) { _stats.memoHit += 1; return hit }
    const cols = _build(bars)
    _memo.set(bars, cols)
    return cols
  }
  return _build(bars)
}

const _sameRow = (p, q) => p === q || (!!p && !!q && Object.is(p.t, q.t) && Object.is(p.o, q.o) && Object.is(p.h, q.h)
  && Object.is(p.l, q.l) && Object.is(p.c, q.c) && Object.is(p.v, q.v))

/**
 * The delta form of `bars` over `prevBars` (the same row, an earlier array): `{ from, cols }`, the rows from the first
 * one that is not exactly the earlier array's (the same object, or every field equal by Object.is) to the end. null when
 * nothing before the change is shared (a prepend, a rescale: send the whole columns).
 * A tail append or a patched last bar sends a handful of rows.
 */
export function columnsDelta(prevBars, bars) {
  if (!Array.isArray(prevBars) || !Array.isArray(bars)) return null
  const m = Math.min(prevBars.length, bars.length)
  let from = 0
  while (from < m && _sameRow(prevBars[from], bars[from])) from++
  if (from === 0) return null
  return { from, n: bars.length, cols: _build(bars, from, bars.length) }
}

function _spliceNum(base, tail, from, n) {
  if (base.a || tail.a) {
    const a = new Array(n)
    for (let i = 0; i < from; i++) a[i] = valAt(base, i)
    for (let i = from; i < n; i++) a[i] = valAt(tail, i - from)
    return { a }
  }
  const f = new Float64Array(n)
  f.set(base.f.subarray(0, from), 0)
  f.set(tail.f, from)
  let k = null
  if (base.k || tail.k) {
    k = new Uint8Array(n)
    if (base.k) k.set(base.k.subarray(0, from), 0)
    if (tail.k) k.set(tail.k, from)
  }
  return { f, k }
}
function _spliceT(base, tail, from, n) {
  if (base instanceof Float64Array && tail instanceof Float64Array) {
    const f = new Float64Array(n); f.set(base.subarray(0, from), 0); f.set(tail, from); return f
  }
  const a = new Array(n)
  for (let i = 0; i < from; i++) a[i] = base[i]
  for (let i = from; i < n; i++) a[i] = tail[i - from]
  return a
}

/** The columns of the new array, from the earlier array's columns and the delta `columnsDelta` made. */
export function applyColumnsDelta(base, delta) {
  const { from, n, cols: tail } = delta
  if (!base || from > base.n) throw new Error('delta does not fit its base')
  const out = { n, t: _spliceT(base.t, tail.t, from, n) }
  for (const k of NUM_FIELDS) out[k] = _spliceNum(base[k], tail[k], from, n)
  return out
}

/** Rows [a, b) of the columns as bar objects `{t, o, h, l, c, v}` (every value exactly as it was). */
export function columnsToBars(cols, a = 0, b = cols ? cols.n : 0) {
  if (!cols) return null
  const out = new Array(Math.max(0, b - a))
  const { t, o, h, l, c, v } = cols
  for (let i = a; i < b; i++) {
    out[i - a] = { t: t[i], o: valAt(o, i), h: valAt(h, i), l: valAt(l, i), c: valAt(c, i), v: valAt(v, i) }
  }
  return out
}

/** Every transferable buffer of a columns object (to post a COPY with them transferred). */
export function columnBuffers(cols) {
  const out = []
  if (!cols) return out
  if (cols.t instanceof Float64Array) out.push(cols.t.buffer)
  for (const k of NUM_FIELDS) { const c = cols[k]; if (c?.f) out.push(c.f.buffer); if (c?.k) out.push(c.k.buffer) }
  return out
}
/** A deep copy of a columns object (its own buffers: safe to transfer while the original stays readable). */
export function copyColumns(cols) {
  if (!cols) return cols
  const cp = (c) => (c.a ? { a: c.a.slice() } : { f: c.f.slice(), k: c.k ? c.k.slice() : null })
  const out = { n: cols.n, t: cols.t instanceof Float64Array ? cols.t.slice() : cols.t.slice() }
  for (const k of NUM_FIELDS) out[k] = cp(cols[k])
  return out
}
