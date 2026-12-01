// app/src/components/chart/maIncremental.js
//
// ─── ⭐⭐ A MOVING AVERAGE CARRIES ITS STATE FORWARD (2026-11-29, the chart's boot garbage, lane D) ───────────────────
//
// Every data phase of a /charts open (the device copy, the network answer, its tail, the deeper history) hands the chart
// a NEW bars array, so the binder computes each Moving Average instance again over EVERY bar (4 averages x 8k-16k rows,
// on the front and the hidden layers, 6-10 times per open). Nearly every one of those computes asks a question whose
// answer for all but the newest row is already known.
//
// So each average is a STEPPER (one row in, one value out, all of its loop state in one small object), and the last
// computation of each (type, period) keeps a private copy of the source it read, the values it produced, and its state
// before and after its newest row. The next computation:
//   • compares its source with that copy value by value (Object.is) and finds the first row that differs, `d`;
//   • when `d` is the copy's newest row (the forming bar moved) or past it (rows appended), copies the known values and
//     resumes the stepper from the state saved there: exact by construction, it is the same loop, the same arithmetic
//     in the same order, resumed from the very state the full run had at that row;
//   • otherwise (older history prepended, a split re-adjustment, a re-cut, another symbol) computes from the first row.
//
// ⛔ EXACTNESS IS NEVER APPROXIMATED BY A SEED. An EMA / RMA depends on every row since its first full window, so no
// finite window of prior rows can reproduce it: the state is carried, or the whole series is computed.
// ⛔ The copies are PRIVATE (never the column handed out, which its readers own), so a reader that writes into its
// column cannot change what the next computation believes it already knows.
// Rails: maIncremental.test.js (every kind, against the shipped functions, over random append / patch / prepend /
// rescale sequences, holes included; and rows computed per phase).

const len = (period) => Math.max(1, Math.floor(period) || 1)

// ─── the steppers: each is the shipped loop of movingAverages.js, one iteration per `step` ─────────────────────────
// `step(v, vol)` returns the row's value (NaN for none); `clone()` is a snapshot of every loop variable.

/** A ring of the last `size` values, oldest first via at(j). */
class Ring {
  constructor(size) { this.size = size; this.buf = new Float64Array(size); this.head = 0; this.count = 0 }
  push(v) {
    if (this.count < this.size) { this.buf[(this.head + this.count) % this.size] = v; this.count++ }
    else { this.buf[this.head] = v; this.head = (this.head + 1) % this.size }
  }
  /** j = 0 is the oldest held, count-1 the newest. */
  at(j) { return this.buf[(this.head + j) % this.size] }
  /** k = 0 is the newest, 1 the one before. */
  back(k) { return this.buf[(this.head + this.count - 1 - k) % this.size] }
  clone() { const r = new Ring(this.size); r.buf.set(this.buf); r.head = this.head; r.count = this.count; return r }
}

/** smaColumn / smaOfSeries: the running sum since the last hole, the value `p` rows back dropped. */
class SmaStep {
  constructor(p) { this.p = p; this.sum = 0; this.have = 0; this.ring = new Ring(p + 1) }
  step(v) {
    this.ring.push(v)
    if (Number.isFinite(v)) { this.sum += v; this.have++ } else { this.sum = 0; this.have = 0; return NaN }
    if (this.have > this.p) { const drop = this.ring.back(this.p); if (Number.isFinite(drop)) this.sum -= drop; this.have-- }
    return this.have === this.p ? this.sum / this.p : NaN
  }
  clone() { const s = new SmaStep(this.p); s.sum = this.sum; s.have = this.have; s.ring = this.ring.clone(); return s }
}

/** emaColumn / emaOfSeries: seeded on the first full SMA window, reset by a hole. */
class EmaStep {
  constructor(p) { this.p = p; this.k = 2 / (p + 1); this.prev = null; this.sum = 0; this.have = 0 }
  step(v) {
    if (!Number.isFinite(v)) { this.prev = null; this.sum = 0; this.have = 0; return NaN }
    if (this.prev === null) {
      this.sum += v; this.have++
      if (this.have === this.p) { this.prev = this.sum / this.p; return this.prev }
      return NaN
    }
    this.prev = v * this.k + this.prev * (1 - this.k)
    return this.prev
  }
  clone() { const s = new EmaStep(this.p); s.prev = this.prev; s.sum = this.sum; s.have = this.have; return s }
}

/** smma (RMA): seeded on the first full SMA window, reset by a hole. */
class SmmaStep {
  constructor(p) { this.p = p; this.prev = NaN; this.sum = 0; this.have = 0 }
  step(v) {
    const p = this.p
    if (!Number.isFinite(v)) { this.prev = NaN; this.sum = 0; this.have = 0; return NaN }
    if (Number.isNaN(this.prev)) {
      this.sum += v; this.have++
      if (this.have === p) { this.prev = this.sum / p; return this.prev }
      return NaN
    }
    this.prev = (this.prev * (p - 1) + v) / p
    return this.prev
  }
  clone() { const s = new SmmaStep(this.p); s.prev = this.prev; s.sum = this.sum; s.have = this.have; return s }
}

/** wma: the weighted sum of the window, computed fresh in the window's order, over a full finite run. */
class WmaStep {
  constructor(p) { this.p = p; this.denom = (p * (p + 1)) / 2; this.run = 0; this.ring = new Ring(p) }
  step(v) {
    this.ring.push(v)
    this.run = Number.isFinite(v) ? this.run + 1 : 0
    if (this.run < this.p) return NaN
    let acc = 0
    for (let j = 0; j < this.p; j++) acc += this.ring.at(j) * (j + 1)
    return acc / this.denom
  }
  clone() { const s = new WmaStep(this.p); s.run = this.run; s.ring = this.ring.clone(); return s }
}

/** vwma: price x volume over volume, the window fresh, over a run where both are finite; none when volume sums to 0. */
class VwmaStep {
  constructor(p) { this.p = p; this.r = 0; this.xs = new Ring(p); this.vs = new Ring(p) }
  step(x, v) {
    this.xs.push(x); this.vs.push(v)
    this.r = (Number.isFinite(x) && Number.isFinite(v)) ? this.r + 1 : 0
    if (this.r < this.p) return NaN
    let pv = 0
    let sv = 0
    for (let j = 0; j < this.p; j++) { pv += this.xs.at(j) * this.vs.at(j); sv += this.vs.at(j) }
    return sv !== 0 ? pv / sv : NaN
  }
  clone() { const s = new VwmaStep(this.p); s.r = this.r; s.xs = this.xs.clone(); s.vs = this.vs.clone(); return s }
}

/** lsma: the least-squares endpoint of the window (p = 1: the value itself), over a full finite run. */
class LsmaStep {
  constructor(p) {
    this.p = p; this.run = 0; this.ring = new Ring(p)
    this.sx = (p * (p - 1)) / 2
    this.sxx = ((p - 1) * p * (2 * p - 1)) / 6
    this.d = p * this.sxx - this.sx * this.sx
  }
  step(v) {
    this.ring.push(v)
    this.run = Number.isFinite(v) ? this.run + 1 : 0
    const p = this.p
    if (p === 1) return this.run >= 1 ? v : NaN
    if (this.run < p) return NaN
    let sy = 0
    let sxy = 0
    for (let j = 0; j < p; j++) { const y = this.ring.at(j); sy += y; sxy += j * y }
    const slope = (p * sxy - this.sx * sy) / this.d
    const intercept = (sy - slope * this.sx) / p
    return intercept + slope * (p - 1)
  }
  clone() { const s = new LsmaStep(this.p); s.run = this.run; s.ring = this.ring.clone(); return s }
}

/** dema / tema: EMA of the EMA (of the EMA), each a stepper over the previous one's values (NaN = none). */
class MultiEmaStep {
  constructor(p, depth) { this.p = p; this.depth = depth; this.e = Array.from({ length: depth }, () => new EmaStep(p)) }
  step(v) {
    const a = this.e[0].step(v)
    const b = this.e[1].step(a)
    if (this.depth === 2) return Number.isFinite(a) && Number.isFinite(b) ? 2 * a - b : NaN
    const c = this.e[2].step(b)
    return Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(c) ? 3 * a - 3 * b + c : NaN
  }
  clone() { const s = new MultiEmaStep(this.p, this.depth); s.e = this.e.map((x) => x.clone()); return s }
}

/** hma: wma(2 x wma(half) - wma(p), floor(sqrt(p))). */
class HmaStep {
  constructor(p) {
    this.p = p
    const half = Math.max(1, Math.floor(p / 2))
    const root = Math.max(1, Math.floor(Math.sqrt(p)))
    this.near = new WmaStep(half); this.full = new WmaStep(p); this.root = new WmaStep(root)
  }
  step(v) {
    const n = this.near.step(v)
    const f = this.full.step(v)
    return this.root.step(Number.isFinite(n) && Number.isFinite(f) ? 2 * n - f : NaN)
  }
  clone() { const s = new HmaStep(this.p); s.near = this.near.clone(); s.full = this.full.clone(); s.root = this.root.clone(); return s }
}

/** The stepper of `type` (an unknown type is SMA, as maSeries answers). */
export function stepperFor(type, period) {
  const p = len(period)
  switch (type) {
    case 'ema': return new EmaStep(p)
    case 'wma': return new WmaStep(p)
    case 'vwma': return new VwmaStep(p)
    case 'hma': return new HmaStep(p)
    case 'smma': return new SmmaStep(p)
    case 'dema': return new MultiEmaStep(p, 2)
    case 'tema': return new MultiEmaStep(p, 3)
    case 'lsma': return new LsmaStep(p)
    default: return new SmaStep(p)
  }
}

// ─── what each (type, period) computed last ─────────────────────────────────────────────────────────────────────
/** The most recent computations kept per (type, period), and the (type, period)s kept. */
// (each keeps three private copies of up to 1.5x its rows: 16k rows ~ 0.4-0.6 MB; 16 x 3 entries bound the hold)
export const MA_LINEAGES_PER_KEY = 3
export const MA_KEYS_KEPT = 16

const _lineage = new Map()   // `${type}|${period}` -> entries, newest last
const _stats = { computes: 0, rowsComputed: 0, rowsCopied: 0, resumed: 0, full: 0 }
/** Counters (a live object; read it, never write it). */
export function maIncrementalStats() { return _stats }
export function __resetMaIncrementalForTests() { _lineage.clear(); for (const k of Object.keys(_stats)) _stats[k] = 0 }

/** A growable private Float64Array of `m` values. */
function _grow(buf, need) {
  if (buf && buf.length >= need) return buf
  const next = new Float64Array(Math.max(need, buf ? Math.ceil(buf.length * 1.5) : need))
  if (buf) next.set(buf)
  return next
}

/** The first row < `upTo` where `x(i)` differs from `copy[i]` (Object.is), or `upTo`. `arr`: the source itself when it
 *  holds every row (read directly: no call per row); a value is the same when `===` says so, or both are NaN (a copy holds
 *  numbers only, so -0 / +0 are told apart by Object.is on the `===` hit). */
function _firstDiff(copy, x, upTo, arr = null) {
  if (arr) {
    for (let i = 0; i < upTo; i++) {
      const a = copy[i], v = arr[i]
      if (a === v) { if (a === 0 && !Object.is(a, v)) return i; continue }
      if (a !== a && v !== v) continue   // both NaN
      return i
    }
    return upTo
  }
  for (let i = 0; i < upTo; i++) if (!Object.is(copy[i], x(i))) return i
  return upTo
}

/**
 * The average of `type` / `period` over rows 0..n-1 of `src` (`src[i]`, NaN past its length; `volAt(i)` the row's volume
 * for vwma), as a NaN-padded column (a value only where it is finite): exactly the column of a computation from the first
 * row, with every row the last computation of this (type, period) already knew copied rather than computed again.
 */
export function maColumnIncremental(type, src, period, n, volAt = null) {
  const key = `${type}|${len(period)}`
  const x = (i) => (i < src.length ? src[i] : NaN)
  const isV = type === 'vwma'
  const vx = isV ? (i) => (volAt ? volAt(i) : NaN) : null
  _stats.computes += 1
  // the entry whose rows this source continues: all of its rows but (at most) its newest equal this source's
  let list = _lineage.get(key)
  let entry = null
  let start = 0
  let state = null
  if (list) {
    for (let e = list.length - 1; e >= 0 && !entry; e--) {
      const c = list[e]
      const m = c.m
      if (m < 1 || n < m) continue
      // cheap probes first: its first and its last-but-one rows
      if (!Object.is(c.src[0], x(0)) || (m >= 2 && !Object.is(c.src[m - 2], x(m - 2)))) continue
      if (isV && (!Object.is(c.vol[0], vx(0)) || (m >= 2 && !Object.is(c.vol[m - 2], vx(m - 2))))) continue
      let d = _firstDiff(c.src, x, Math.min(m, n), src.length >= Math.min(m, n) ? src : null)
      if (isV) d = Math.min(d, _firstDiff(c.vol, vx, Math.min(m, n)))
      if (d >= m && n >= m) { entry = c; start = m; state = c.end.clone() }
      else if (d === m - 1 && n >= m) { entry = c; start = m - 1; state = c.beforeLast.clone() }
    }
  }
  if (!entry) {
    entry = { m: 0, src: null, vol: null, out: null, beforeLast: null, end: null }
    if (!list) {
      list = []
      _lineage.set(key, list)
      while (_lineage.size > MA_KEYS_KEPT) _lineage.delete(_lineage.keys().next().value)
    }
    list.push(entry)
    while (list.length > MA_LINEAGES_PER_KEY) list.shift()
    state = stepperFor(type, period)
    start = 0
    _stats.full += 1
  } else {
    // most recently used last
    const at = list.indexOf(entry)
    if (at >= 0 && at !== list.length - 1) { list.splice(at, 1); list.push(entry) }
    _stats.resumed += 1
  }
  const col = new Float64Array(n)
  col.fill(NaN)
  if (start > 0) col.set(entry.out.subarray(0, start))
  _stats.rowsCopied += start
  // the private copies grow to n; rows past `start` are written below
  entry.src = _grow(entry.src, n)
  entry.out = _grow(entry.out, n)
  if (isV) entry.vol = _grow(entry.vol, n)
  let beforeLast = start === n && entry.beforeLast ? entry.beforeLast : null
  for (let i = start; i < n; i++) {
    if (i === n - 1) beforeLast = state.clone()
    const v = x(i)
    const w = isV ? vx(i) : undefined
    const y = state.step(v, w)
    const out = Number.isFinite(y) ? y : NaN
    col[i] = out
    entry.src[i] = v
    entry.out[i] = out
    if (isV) entry.vol[i] = w
  }
  _stats.rowsComputed += n - start
  entry.m = n
  entry.end = state
  entry.beforeLast = beforeLast || state.clone()
  return col
}
