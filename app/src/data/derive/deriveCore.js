// app/src/data/derive/deriveCore.js
//
// ─── ⭐ THE CHART'S PER-BAR DERIVATIONS AS ONE PURE, DOM-FREE FRAME (2026-12-01, A1a) ────────────────────────────────
//
// What StockChart derives from a bars array on every flip (components/chart/chartDerived.js, through the plain path of
// useNeighborFrames.prepareRow: bars → custom-timeframe resample → session filter → candles / closes / volume / its
// average, the HVC set and the highest-volume bar), computed into TYPED COLUMNS instead of point objects, so it can run
// in a worker (derive.worker.js) and cross back as transferred buffers. The main thread then builds point objects only
// for the rows the chart draws (materialize.js), 600-1,500 of them, not 16,000.
//
// ⛔⛔ THE RULES ARE chartDerived's, AND THE PARITY RAIL HOLDS THEM EQUAL. Every rule below is the rule of the function
// named beside it, read for read (the same comparisons over the same values, null and undefined included: columns.js
// keeps them). The pieces whose rules are long and subtle (the off-grid fold, the regular-session filter, the custom
// timeframe resample, the W/M from daily resample) are not re-written: they are CALLED (sessionBarsOf, resampleForSpec,
// resample) on the rows as objects, and their answer converted to columns. deriveCore.parity.test.js:
// materialize(deriveFrame(...)) deep-equals chartDerived's own arrays over fixtures and random sequences.
//
// ⛔ NO DOM, NO React, NO localStorage, NO module state that a caller can see: one input, one recipe, one frame. Its only
// imports are pure modules (barTime / offGridBars / resampleBars, Intl only).
//
// THE RECIPE (plain, structured-cloneable values; `recipeSig` names it):
//   {
//     base:    { spec } | { wmFromDaily: 'W' | 'M' } | null      customTfRows.deriveCustomTf / deriveWmFromDaily
//     session: { intradayLike, isIntraday, showExtended, tf } | null      chartDerived.sessionBarsOf
//     time:    { kind: 'chart', tz: 'America/New_York' } | { kind: 'raw' }   barTime.chartAdjustTime | identity
//     ohlc:    { on, sunrise }                                     chartDerived.ohlcBaseOf
//     close:   { on, p: { plain, mode, up, down } }                chartDerived.closeDataOf
//     hvc:     { on }                                              chartDerived.computeHVC (when rows > 20)
//     vx:      { on, entryDate, exitDate }                         chartDerived.volExtremesOf
//     vol:     { on, p: { blank, upC, downC, netChange, dwm, liveVol, bold } }   chartDerived.volDataOf
//     volMa:   { on, period }                                      chartDerived.volMaDataOf
//     heikinAshi: false        (⛔ not derived here: a Heikin-Ashi chart keeps the main-thread path; `unsupported`)
//   }
//
// THE FRAME: { sig, n, time, o, h, l, c, v (the session rows' columns), inside, closeUp, volCode, volLive, volMa, recipe }
//   inside  Uint8Array | null   1: the sunrise INSIDE BAR (painted black)
//   closeUp Uint8Array | null   1: up colour, 0: down (null on the plain path)
//   volCode Uint8Array | null   0 up, 1 down, 2 gold (the highest-volume bar), 3 the legacy HVC gold
//   volLive number | null       the live DAY volume that replaces the last row's value
//   volMa   { first, idx, vals } | null    point k is row (idx ? idx[k] : k + first), value vals[k]

import { sessionBarsOf } from '../../components/chart/chartDerived'
import { chartAdjustTime } from '../../components/chart/barTime'
import { resample, resampleForSpec } from '../../utils/resampleBars'
import { barsToColumns, columnsToBars, valAt } from './columns'

/** Rows walked between two pause points of a frame's steps (each pause lets the worker read its messages). */
export const STEP_ROWS = 4096
export const VOL_UP = 0, VOL_DOWN = 1, VOL_GOLD = 2, VOL_HVC = 3
export const ET_TZ = 'America/New_York'

// ─── the recipe's signature ───────────────────────────────────────────────────────────────────────────────────────────
function _sig(x) {
  if (x === null) return 'n'
  if (x === undefined) return 'u'
  const ty = typeof x
  if (ty === 'number') return Object.is(x, -0) ? '#-0' : `#${x}`   // NaN, Infinity named as themselves
  if (ty === 'string') return JSON.stringify(x)
  if (ty === 'boolean') return x ? 'T' : 'F'
  if (Array.isArray(x)) return `[${x.map(_sig).join(',')}]`
  if (ty === 'object') return `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${_sig(x[k])}`).join(',')}}`
  throw new TypeError(`a recipe holds plain values only (found ${ty})`)
}
/** The recipe's content signature: two recipes with the same signature derive the same frame from the same rows. */
export function recipeSig(recipe) { return _sig(recipe ?? null) }

/** The function a time descriptor names (serializable: a worker rebuilds the very conversion the page uses). */
export function timeFnOf(desc) {
  if (!desc || desc.kind === 'raw') return null
  if (desc.kind === 'chart') {
    if (desc.tz != null && desc.tz !== ET_TZ) throw new Error(`unsupported chart time zone ${desc.tz}`)
    return chartAdjustTime
  }
  throw new Error(`unknown time descriptor ${desc.kind}`)
}

/** Why this recipe cannot be derived here (the caller keeps the main-thread path), or null. */
export function unsupportedReason(recipe) {
  if (!recipe || typeof recipe !== 'object') return 'no recipe'
  if (recipe.heikinAshi) return 'heikinAshi'
  try { timeFnOf(recipe.time) } catch (e) { return e.message }
  return null
}

const getter = (col) => (col.a || col.k ? (i) => valAt(col, i) : (i) => col.f[i])

/**
 * The frame's steps: a generator that yields between pieces (`STEP_ROWS` rows at most) and returns the frame.
 * @param {object} cols    columns.barsToColumns of the chart's bars (its base rows for a custom timeframe)
 * @param {object} recipe  see above
 * @param {{from?: number, prev?: object}} [o]  `prev`: the frame of the same recipe over an earlier array whose rows
 *   before `from` are these rows (columns.columnsDelta); its chart times for them are reused (a time is a pure function
 *   of the bar time). Every other value is computed again (a running sum, the HVC window and the highest bar read rows
 *   on both sides of any change).
 */
export function* deriveFrameSteps(cols, recipe, { from = 0, prev = null } = {}) {
  const why = unsupportedReason(recipe)
  if (why) throw new Error(`recipe not derivable here: ${why}`)
  const sig = recipeSig(recipe)
  // 1. the chart's rows: the custom timeframe's resample, then the session filter (the very functions the chart calls)
  let rows = cols
  let transformed = false
  const base = recipe.base || null
  const needObjects = !!(base && (base.spec || base.wmFromDaily)) || !!(recipe.session && recipe.session.intradayLike)
  if (needObjects) {
    const bars = columnsToBars(cols)
    yield
    let b = bars
    if (base?.spec) b = resampleForSpec(bars, base.spec)
    else if (base?.wmFromDaily) b = resample(bars, 'D', base.wmFromDaily)
    if (b !== bars) yield
    const s = recipe.session ? sessionBarsOf(b, recipe.session) : b
    if (s !== bars) { rows = barsToColumns(s); transformed = true }
    yield
  }
  const n = rows.n
  const T = rows.t
  const O = getter(rows.o), H = getter(rows.h), L = getter(rows.l), C = getter(rows.c), V = getter(rows.v)
  const Vn = (i) => V(i) || 0

  // 2. one chart time per row (barTime.chartAdjustTime per bar, chartTimesFor); a delta's unchanged rows reuse `prev`'s
  const adj = timeFnOf(recipe.time)
  let time
  if (!adj) time = T
  else {
    const numeric = T instanceof Float64Array
    time = numeric ? new Float64Array(n) : new Array(n)
    let i0 = 0
    if (prev && !transformed && prev.sig === sig && from > 0 && prev.time && prev.n >= from && numeric === (prev.time instanceof Float64Array)) {
      for (let i = 0; i < from; i++) time[i] = prev.time[i]
      i0 = from
    }
    for (let i = i0; i < n; i++) {
      time[i] = adj(T[i])
      if ((i & (STEP_ROWS - 1)) === STEP_ROWS - 1) yield
    }
  }
  yield

  // 3. ohlcBaseOf: the sunrise inside bar
  let inside = null
  if (recipe.ohlc?.on && recipe.ohlc.sunrise) {
    inside = new Uint8Array(n)
    for (let i = 1; i < n; i++) {
      const ch = H(i), cl = L(i), ph = H(i - 1), pl = L(i - 1)
      if (ch != null && cl != null && ph != null && pl != null && ch <= ph && cl >= pl) inside[i] = 1
      if ((i & (STEP_ROWS - 1)) === 0) yield
    }
  }

  // 4. closeDataOf: up / down per row (none on the plain path)
  let closeUp = null
  const cp = recipe.close?.on ? recipe.close.p : null
  if (cp && !cp.plain) {
    closeUp = new Uint8Array(n)
    const net = cp.mode === 'netchange'
    for (let i = 0; i < n; i++) {
      let up
      if (net) {
        const prevClose = i > 0 ? C(i - 1) : null
        up = prevClose == null ? true : C(i) >= prevClose
      } else {
        const o = O(i)
        up = (o != null) ? C(i) >= o : true
      }
      closeUp[i] = up ? 1 : 0
      if ((i & (STEP_ROWS - 1)) === STEP_ROWS - 1) yield
    }
  }

  // 5. computeHVC (a monotonic deque over the prior 252 bars), when the chart marks it and there are more than 20 rows
  let hvcT = null
  if (recipe.hvc?.on && n > 20) {
    hvcT = new Set()
    const lb = Math.min(252, n - 1)
    const startIdx = Math.max(20, lb)
    if (startIdx < n) {
      const dIdx = new Int32Array(n), dVol = new Float64Array(n)
      let head = 0, tail = 0
      for (let i = 0; i < startIdx; i++) {
        const vol = Vn(i)
        while (tail > head && dVol[tail - 1] <= vol) tail--
        dIdx[tail] = i; dVol[tail] = vol; tail++
      }
      for (let i = startIdx; i < n; i++) {
        const windowStart = Math.max(0, i - lb)
        while (tail > head && dIdx[head] < windowStart) head++
        const vol = Vn(i)
        if (tail > head && vol > dVol[head]) hvcT.add(T[i])
        while (tail > head && dVol[tail - 1] <= vol) tail--
        dIdx[tail] = i; dVol[tail] = vol; tail++
        if ((i & (STEP_ROWS - 1)) === 0) yield
      }
    }
  }

  // 6. volExtremesOf: the highest-volume bar, when the chart marks it and it falls inside [entryDate, exitDate]
  let goldT
  let hasGold = false
  const vx = recipe.vx
  if (vx?.on && n) {
    let hi = -1, hv
    for (let i = 0; i < n; i++) {
      const v = V(i)
      if (v != null && (hi < 0 || v > hv)) { hi = i; hv = v }
    }
    if (hi >= 0) {
      const t = T[hi]
      if ((!vx.entryDate || t >= vx.entryDate) && (!vx.exitDate || t <= vx.exitDate)) { goldT = t; hasGold = true }
    }
    yield
  }

  // 7. volDataOf: each row's colour code and the live day volume on the last row
  let volCode = null
  let volLive = null
  const vp = recipe.vol?.on ? recipe.vol.p : null
  if (vp && !vp.blank) {
    volCode = new Uint8Array(n)
    const hvcOn = !vp.bold && hvcT && hvcT.size > 0
    for (let i = 0; i < n; i++) {
      const t = T[i]
      let code
      if (hasGold && t === goldT) code = VOL_GOLD
      else if (hvcOn && hvcT.has(t)) code = VOL_HVC
      else {
        const c = C(i)
        const prevC = i > 0 ? C(i - 1) : O(i)
        const isUp = vp.netChange ? (c >= prevC) : (c >= O(i))
        code = isUp ? VOL_UP : VOL_DOWN
      }
      volCode[i] = code
      if ((i & (STEP_ROWS - 1)) === STEP_ROWS - 1) yield
    }
    if (n && vp.dwm && Number.isFinite(vp.liveVol) && vp.liveVol > Vn(n - 1)) volLive = vp.liveVol
  }

  // 8. volMaDataOf: the running sum, in the order it always ran
  let volMa = null
  if (recipe.volMa?.on) {
    const period = recipe.volMa.period
    if (Number.isInteger(period) && period >= 1) {
      const first = period - 1
      const vals = new Float64Array(Math.max(0, n - first))
      let sum = 0
      for (let i = 0; i < n; i++) {
        sum += Vn(i)
        if (i >= period) sum -= Vn(i - period)
        if (i >= first) vals[i - first] = sum / period
        if ((i & (STEP_ROWS - 1)) === STEP_ROWS - 1) yield
      }
      volMa = { first, idx: null, vals }
    } else {
      // the walk as it always ran (a period no chart asks: chartDerived._volMaWalk)
      const idx = [], vals = []
      const q = []
      let sum = 0
      for (let i = 0; i < n; i++) {
        const v = Vn(i)
        q.push(v); sum += v
        if (q.length > period) sum -= q.shift()
        if (q.length === period) { idx.push(i); vals.push(sum / period) }
      }
      volMa = { first: 0, idx: Int32Array.from(idx), vals: Float64Array.from(vals) }
    }
  }

  return { sig, n, time, o: rows.o, h: rows.h, l: rows.l, c: rows.c, v: rows.v, inside, closeUp, volCode, volLive, volMa, recipe }
}

/** The frame, all at once (the inline path and the tests). */
export function deriveFrame(cols, recipe, opts) {
  const g = deriveFrameSteps(cols, recipe, opts)
  for (;;) { const r = g.next(); if (r.done) return r.value }
}

/** Every transferable buffer a frame holds (a worker transfers them back; the frame is then unusable there). */
export function frameBuffers(frame) {
  const out = new Set()
  const add = (x) => { if (x && ArrayBuffer.isView(x)) out.add(x.buffer) }
  add(frame.time instanceof Float64Array ? frame.time : null)
  for (const k of ['o', 'h', 'l', 'c', 'v']) { const c = frame[k]; if (c) { add(c.f); add(c.k) } }
  add(frame.inside); add(frame.closeUp); add(frame.volCode)
  if (frame.volMa) { add(frame.volMa.vals); add(frame.volMa.idx) }
  return [...out]
}

/** Rows a frame holds (the ready cache's weight). */
export function frameRows(frame) { return frame ? frame.n : 0 }
