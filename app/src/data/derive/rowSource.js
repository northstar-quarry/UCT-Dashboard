// app/src/data/derive/rowSource.js
//
// ─── ⭐ A FRAME'S SERIES AS AN ARRAY WHOSE POINTS ARE BUILT ON FIRST READ (2026-12-01, A1b: the RowSource) ─────────────
//
// The chart and its render window (windowedChart.js) speak ARRAYS of points: `rows.length`, `rows[i].time`, a binary
// search over the times, `rows.slice(ws)` for the library. A frame (deriveCore.js) holds typed columns. A row source is
// the bridge: a real Array (Array.isArray is true) behind a Proxy, with every point built from the frame the first time
// it is read (materialize.js, the very point chartDerived builds, frozen) and kept, so a row read twice is the same
// object. The window's `slice(ws)` builds the 600-1,500 rows the library is handed; the 15,000 rows behind it are built
// only if something reads them.
//
// ⛔ READ-ONLY, LIKE THE FROZEN ARRAYS IT STANDS IN FOR. A write (an index, a push, a delete, a define) throws. The chart's
// writers (the preview candle, a load-anchor seed: StockChart `ohlcData`) write into a COPY: `writableRows(src)` is that
// copy, an overlay that shares every point it does not overwrite, so a write costs one point, not 15,000.
// ⛔ AND IT CAN STILL BE FROZEN: `Object.freeze(rows)` builds every point and freezes them all (then it is an ordinary
// frozen array behind the Proxy), so a caller that freezes what it is handed is never broken by one.
//
// Rail: rowSource.test.js (every array operation the chart uses equals the materialized array; writes throw; the copy).

import { materializeOhlc, materializeClose, materializeVol, materializeVolMaPoints, volMaCount } from './materialize'

export const ROW_SOURCE = Symbol('rowSource')
const _isIndex = (p, n) => {
  if (typeof p !== 'string') return -1
  const c = p.charCodeAt(0)
  if (c < 48 || c > 57) return -1
  const i = +p
  return (i | 0) === i && i >= 0 && i < n && String(i) === p ? i : -1
}
const _norm = (x, n, dflt) => {
  if (x === undefined) return dflt
  const v = Math.trunc(Number(x)) || 0
  return v < 0 ? Math.max(0, n + v) : Math.min(v, n)
}
const _readOnly = () => { throw new TypeError('a derived row source is read-only: write into writableRows(...)') }

const _stats = { sources: 0, built: 0, sliced: 0, frozen: 0, copies: 0 }
export function rowSourceStats() { return { ..._stats } }

/**
 * An array of `n` points, point i being `build(a, b)`'s element i - a (built in runs, on first read).
 * @param {number} n
 * @param {(a: number, b: number) => object[]} build
 * @param {object} meta   what ROW_SOURCE answers (the frame, the series)
 */
export function lazyRows(n, build, meta = {}) {
  _stats.sources += 1
  const t = new Array(n)
  let filled = 0
  let frozen = false
  const fill = (a, b) => {
    // the first unbuilt run inside [a, b) is built at once (a window's slice is one call to `build`)
    let i = a
    while (i < b) {
      if (t[i] !== undefined) { i++; continue }
      let j = i
      while (j < b && t[j] === undefined) j++
      const pts = build(i, j)
      for (let k = i; k < j; k++) t[k] = pts[k - i]
      _stats.built += j - i
      filled += j - i
      i = j
    }
  }
  const at = (i) => { if (t[i] === undefined) fill(i, Math.min(n, i + 1)); return t[i] }
  const src = Object.freeze({
    ...meta, length: n,
    at,
    slice(a, b) {
      const lo = _norm(a, n, 0), hi = _norm(b, n, n)
      if (hi <= lo) return []
      fill(lo, hi)
      _stats.sliced += 1
      return t.slice(lo, hi)
    },
    full() { fill(0, n); return t },
    built: () => filled,
  })
  let proxy = null
  const handler = {
    get(target, p, recv) {
      const i = _isIndex(p, n)
      if (i >= 0) return at(i)
      if (p === ROW_SOURCE) return src
      if (p === 'slice') return src.slice
      if (p === 'at') return (k) => { const x = Math.trunc(Number(k)) || 0; const j = x < 0 ? n + x : x; return j >= 0 && j < n ? at(j) : undefined }
      return Reflect.get(target, p, recv === proxy ? target : recv)
    },
    has(target, p) { return _isIndex(p, n) >= 0 || p === ROW_SOURCE || Reflect.has(target, p) },
    getOwnPropertyDescriptor(target, p) {
      const i = _isIndex(p, n)
      if (i >= 0) at(i)
      return Reflect.getOwnPropertyDescriptor(target, p)
    },
    ownKeys(target) { fill(0, n); return Reflect.ownKeys(target) },
    set(target, p, v) { if (frozen) return false; return _readOnly() },
    deleteProperty() { return _readOnly() },
    defineProperty(target, p, d) { if (frozen) return Reflect.defineProperty(target, p, d); return _readOnly() },
    preventExtensions(target) {
      // Object.freeze / seal: every point built, then the target itself made non-extensible (and its properties fixed)
      fill(0, n)
      frozen = true
      _stats.frozen += 1
      return Reflect.preventExtensions(target)
    },
  }
  proxy = new Proxy(t, handler)
  return proxy
}

/** Is `x` a row source (or a copy of one)? */
export function isRowSource(x) { return !!(x && typeof x === 'object' && x[ROW_SOURCE]) }

/**
 * A WRITABLE copy of a row source: indices and `push` write into the copy; every point it does not overwrite is the
 * source's own (built on read). An ordinary array copy for anything else (`rows.slice()`).
 */
export function writableRows(rows) {
  const src = rows && typeof rows === 'object' ? rows[ROW_SOURCE] : null
  if (!src) return Array.isArray(rows) ? rows.slice() : rows
  _stats.copies += 1
  const base = src.length
  const own = new Array(base)   // holes: read through to the source
  const handler = {
    get(target, p, recv) {
      if (typeof p === 'string') {
        const c = p.charCodeAt(0)
        if (c >= 48 && c <= 57) {
          const i = +p
          if (Object.prototype.hasOwnProperty.call(target, p)) return target[i]
          if ((i | 0) === i && i >= 0 && i < base && i < target.length) return src.at(i)
          return undefined
        }
      }
      if (p === ROW_SOURCE) return copySrc
      return Reflect.get(target, p, recv)
    },
    has(target, p) {
      if (typeof p === 'string') { const i = +p; if ((i | 0) === i && i >= 0 && i < Math.min(base, target.length) && String(i) === p) return true }
      return Reflect.has(target, p)
    },
    getOwnPropertyDescriptor(target, p) {
      const i = +p
      if (typeof p === 'string' && (i | 0) === i && i >= 0 && i < Math.min(base, target.length) && !Object.prototype.hasOwnProperty.call(target, p)) {
        target[i] = src.at(i)
      }
      return Reflect.getOwnPropertyDescriptor(target, p)
    },
    ownKeys(target) {
      for (let i = 0; i < Math.min(base, target.length); i++) if (!Object.prototype.hasOwnProperty.call(target, String(i))) target[i] = src.at(i)
      return Reflect.ownKeys(target)
    },
  }
  const proxy = new Proxy(own, handler)
  const copySrc = Object.freeze({ copyOf: src, at: (i) => proxy[i], slice: (a, b) => Array.prototype.slice.call(proxy, a, b) })
  return proxy
}

// ─── the four series of a frame ────────────────────────────────────────────────────────────────────────────────────────
export function ohlcRows(frame) {
  return lazyRows(frame.n, (a, b) => materializeOhlc(frame, a, b), { frame, series: 'ohlc' })
}
export function closeRows(frame) {
  return lazyRows(frame.n, (a, b) => materializeClose(frame, a, b), { frame, series: 'close' })
}
/** The volume, with `volLive` (the live day volume on the last row, or null) applied at read time: a live volume tick
 *  makes a new row source over the SAME frame, never a new frame. */
export function volRows(frame, volLive = frame.volLive) {
  return lazyRows(frame.n, (a, b) => materializeVol(frame, a, b, volLive), { frame, series: 'vol', volLive })
}
export function volMaRows(frame) {
  return lazyRows(volMaCount(frame), (a, b) => materializeVolMaPoints(frame, a, b), { frame, series: 'volMa' })
}
