// app/src/data/derive/materialize.js
//
// ─── ⭐ POINT OBJECTS FOR THE ROWS THE CHART DRAWS, FROM A TYPED FRAME (2026-12-01, A1a) ───────────────────────────────
//
// lightweight-charts 5.2 takes object arrays only, so a frame (deriveCore.js: typed columns) is turned into points on the
// main thread, but only for the render window (600-1,500 rows), never the whole series. Each point is exactly the one
// chartDerived builds for its row (the same keys, the same values, `color` keys present exactly where it sets them), and
// FROZEN, as chartDerived's are (a shared point is never written: chartDerived.pointsFrozen).
// Rail: deriveCore.parity.test.js (deep-equal with chartDerived), materialize.bench (1,500 rows < 0.5 ms).
//
//   materializeOhlc(frame, a, b)   ohlcBaseOf's points for rows [a, b)
//   materializeClose(frame, a, b)  closeDataOf's
//   materializeVol(frame, a, b)    volDataOf's
//   materializeVolMa(frame, a, b)  volMaDataOf's points whose ROW is in [a, b)
//   materialize(frame, {from, to}) all four (null for a series the recipe leaves off)

import { valAt } from './columns'
import { VOL_GOLD, VOL_HVC, VOL_UP } from './deriveCore'

const BLACK = '#000000'
const GOLD = '#e6b800'
const HVC = 'rgba(201,168,76,0.9)'
const _fz = Object.freeze
const _clamp = (frame, a, b) => [Math.max(0, a | 0), Math.min(frame.n, b == null ? frame.n : b)]
const getter = (col) => (col.a || col.k ? (i) => valAt(col, i) : (i) => col.f[i])

export function materializeOhlc(frame, a = 0, b = frame.n) {
  if (!frame.recipe.ohlc?.on) return null
  const [lo, hi] = _clamp(frame, a, b)
  const { time, inside } = frame
  const O = getter(frame.o), H = getter(frame.h), L = getter(frame.l), C = getter(frame.c)
  const out = new Array(Math.max(0, hi - lo))
  for (let i = lo; i < hi; i++) {
    out[i - lo] = _fz(inside && inside[i]
      ? { time: time[i], open: O(i), high: H(i), low: L(i), close: C(i), color: BLACK, borderColor: BLACK, wickColor: BLACK }
      : { time: time[i], open: O(i), high: H(i), low: L(i), close: C(i) })
  }
  return out
}

export function materializeClose(frame, a = 0, b = frame.n) {
  const r = frame.recipe.close
  if (!r?.on) return null
  const [lo, hi] = _clamp(frame, a, b)
  const { time, closeUp } = frame
  const C = getter(frame.c)
  const out = new Array(Math.max(0, hi - lo))
  if (!closeUp) {
    for (let i = lo; i < hi; i++) out[i - lo] = _fz({ time: time[i], value: C(i) })
    return out
  }
  const { up, down } = r.p
  for (let i = lo; i < hi; i++) {
    const col = closeUp[i] ? up : down
    out[i - lo] = _fz({ time: time[i], value: C(i), color: col, lineColor: col })
  }
  return out
}

/** `volLive`: the live day volume on the last row (null: none); the frame's own by default. */
export function materializeVol(frame, a = 0, b = frame.n, volLive = frame.volLive) {
  const r = frame.recipe.vol
  if (!r?.on) return null
  const [lo, hi] = _clamp(frame, a, b)
  const { time, volCode } = frame
  const out = new Array(Math.max(0, hi - lo))
  if (!volCode) {   // blank volume: whitespace points
    for (let i = lo; i < hi; i++) out[i - lo] = _fz({ time: time[i] })
    return out
  }
  const V = getter(frame.v)
  const { upC, downC } = r.p
  const last = frame.n - 1
  for (let i = lo; i < hi; i++) {
    const k = volCode[i]
    const color = k === VOL_UP ? upC : k === VOL_GOLD ? GOLD : k === VOL_HVC ? HVC : downC
    out[i - lo] = _fz({ time: time[i], value: i === last && volLive !== null ? volLive : V(i), color })
  }
  return out
}

/** The volume average's points whose row is in [a, b). */
export function materializeVolMa(frame, a = 0, b = frame.n) {
  const m = frame.volMa
  if (!m) return null
  const [lo, hi] = _clamp(frame, a, b)
  const { time } = frame
  const out = []
  if (!m.idx) {
    const k0 = Math.max(0, lo - m.first), k1 = Math.min(m.vals.length, hi - m.first)
    for (let k = k0; k < k1; k++) out.push(_fz({ time: time[k + m.first], value: m.vals[k] }))
    return out
  }
  for (let k = 0; k < m.idx.length; k++) {
    const i = m.idx[k]
    if (i >= lo && i < hi) out.push(_fz({ time: time[i], value: m.vals[k] }))
  }
  return out
}

/** How many volume-average points the frame holds. */
export function volMaCount(frame) {
  const m = frame.volMa
  return m ? m.vals.length : 0
}
/** The volume average's points k in [a, b) (point indices, not rows). */
export function materializeVolMaPoints(frame, a = 0, b = volMaCount(frame)) {
  const m = frame.volMa
  if (!m) return null
  const lo = Math.max(0, a | 0), hi = Math.min(m.vals.length, b)
  const out = new Array(Math.max(0, hi - lo))
  const { time } = frame
  for (let k = lo; k < hi; k++) out[k - lo] = _fz({ time: time[m.idx ? m.idx[k] : k + m.first], value: m.vals[k] })
  return out
}

/** Every series' points for rows [from, to) (the whole frame by default). */
export function materialize(frame, { from = 0, to = frame?.n } = {}) {
  if (!frame) return null
  return {
    ohlc: materializeOhlc(frame, from, to),
    close: materializeClose(frame, from, to),
    vol: materializeVol(frame, from, to),
    volMa: materializeVolMa(frame, from, to),
  }
}
