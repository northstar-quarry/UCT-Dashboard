// app/src/components/chart/proof/backtestBaseRate.js
//
// ─── ⭐⭐ G7 (pillar 4) — BACKTEST IN THE LOOP, WITH BASE RATES ──────────────────────────────────────────────────────
//
// A SIGNAL indicator (an output that marks events: a yes/no column, a `markers` plot, or an output the member's own
// expected-signal marks name, H5's `meta.expectations`) is asked how it would have done on THIS chart's history:
//
//   signals     how many times it fired (an ONSET: a bar it fired on after a bar it did not)
//   rose        the share of signals whose close N bars later is above the signal bar's close
//   avg move    the mean forward return to that close
//   drawdown    the deepest low inside those N bars, against the signal bar's close (0 if it never went below)
//
// every one AGAINST ITS BASE RATE: the same statistic with an entry on EVERY bar the indicator answers on (random
// entry on the same history). ⛔ A rate is never returned without its base rate: `rateText` is the one formatter
// and it always prints both.
//
// ⛔⛔ NO LOOK-AHEAD. The entry is the signal bar's own close; the statistic reads bars i+1 .. i+N only, and a signal
//     with fewer than N bars after it is not counted at that horizon (never a shorter window).
// ⛔⛔ NEVER A WRONG NUMBER.
//     * fewer than MIN_SIGNALS signals with N bars after them: no number, the reason by name ("too few");
//     * a definition G10 measures as repainting, or as reading information that was not public on its bar
//       (`proofBadges.proofOf`: repaint label `repaints` / `preview-repaints`, point-in-time `no`): WITHHELD, nothing
//       computed, the proof's own sentence as the reason. A signal drawn from tomorrow's bar always "works".
//     * repaint or point-in-time NOT CHECKED: computed, and labelled not proven, with the proof's reason.
//
// Pure and synchronous. The series are the ones the chart's ONE output path computes (`headlessCompute.
// computeHeadless`, handed in by the caller), and "did it fire on this bar" is H5's own reading
// (`builder/inspect/expectations.firedSeries`), so a backtest and a mark never disagree.

import { firedSeries, marksOf } from '../builder/inspect/expectations.js'
import { PIT, NOT_CHECKED } from '../engine/proofBadges.js'

export const MIN_SIGNALS = 10
export const HORIZONS = Object.freeze([5, 10, 20])
export const TRUST = Object.freeze({ TRUSTED: 'trusted', CAUTION: 'caution', WITHHELD: 'withheld' })
export const STATUS = Object.freeze({ OK: 'ok', TOO_FEW: 'too-few' })

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const REPAINTING = new Set(['repaints', 'preview-repaints'])

/** Is this column a yes/no column: every value it holds is 0 or 1, and it holds both? */
function isYesNo(values) {
  let one = false
  let zero = false
  for (const v of values) {
    if (!Number.isFinite(v)) continue
    if (v === 1) one = true
    else if (v === 0) zero = true
    else return false
  }
  return one && zero
}

/** The outputs of `def` that mark events, in output order: `[{key, title, values}]`. */
export function signalOutputsOf(def, outputs) {
  const list = Array.isArray(outputs) ? outputs : []
  const plots = def && Array.isArray(def.plots) ? def.plots : []
  const markerKeys = new Set(plots.filter((p) => p && (p.style === 'markers' || isObj(p.marker))).map((p) => p.key))
  const markedKeys = new Set(marksOf(def).map((m) => m.output))
  return list.filter((o) => o && o.values && (markerKeys.has(o.key) || markedKeys.has(o.key) || isYesNo(o.values)))
}

/** The bars a fired series signals on: an onset, a bar it fired on after a bar it did not fire on. */
export function signalOnsets(fired) {
  const out = []
  for (let i = 0; i < fired.length; i++) {
    if (fired[i] === true && (i === 0 || fired[i - 1] !== true)) out.push(i)
  }
  return out
}

const closeOf = (b) => (b && Number.isFinite(b.c) ? b.c : NaN)
const lowOf = (b) => (b && Number.isFinite(b.l) ? b.l : closeOf(b))

/**
 * Forward statistics for entries at the close of each bar in `entries`, `h` bars on.
 * Reads bars i+1 .. i+h only. An entry without `h` bars after it, or without a close, is not counted.
 * @returns {{count:number, hitRate:number, avgMove:number, avgDrawdown:number, worstDrawdown:number}}
 */
export function forwardStats(bars, entries, h) {
  let count = 0
  let hits = 0
  let move = 0
  let dd = 0
  let worst = 0
  for (const i of entries) {
    if (i + h >= bars.length) continue
    const c0 = closeOf(bars[i])
    const c1 = closeOf(bars[i + h])
    if (!(c0 > 0) || !Number.isFinite(c1)) continue
    let low = 0
    for (let j = i + 1; j <= i + h; j++) {
      const l = lowOf(bars[j])
      if (Number.isFinite(l)) low = Math.min(low, l / c0 - 1)
    }
    const fwd = c1 / c0 - 1
    count += 1
    if (fwd > 0) hits += 1
    move += fwd
    dd += low
    worst = Math.min(worst, low)
  }
  return count
    ? { count, hitRate: hits / count, avgMove: move / count, avgDrawdown: dd / count, worstDrawdown: worst }
    : { count: 0, hitRate: NaN, avgMove: NaN, avgDrawdown: NaN, worstDrawdown: NaN }
}

/**
 * One signal column on `bars`, at every horizon.
 * @returns {{signals:number, horizons: object[]}} each horizon `{h, status:'ok', signal, base}` or
 *          `{h, status:'too-few', count, reason}` (no number at all).
 */
export function backtestColumn({ bars, values, horizons = HORIZONS, minSignals = MIN_SIGNALS }) {
  const rows = Array.isArray(bars) ? bars : []
  const fired = firedSeries(values).slice(0, rows.length)
  const entries = signalOnsets(fired)
  const everyBar = []
  fired.forEach((f, i) => { if (f !== null) everyBar.push(i) })
  return {
    signals: entries.length,
    horizons: horizons.map((h) => {
      const signal = forwardStats(rows, entries, h)
      if (signal.count < minSignals) {
        return {
          h,
          status: STATUS.TOO_FEW,
          count: signal.count,
          reason: `too few signals: ${signal.count} ha${signal.count === 1 ? 's' : 've'} ${h} bars after ${signal.count === 1 ? 'it' : 'them'} on this chart, and ${minSignals} are needed for a number`,
        }
      }
      return { h, status: STATUS.OK, signal, base: forwardStats(rows, everyBar, h) }
    }),
  }
}

/** How far the result can be trusted, read off G10's proofs (`proofOf(def)`), never decided here. */
export function trustOf(proof) {
  const r = (proof && proof.repaint) || {}
  const pit = (proof && proof.pointInTime) || {}
  if (REPAINTING.has(r.mode)) {
    return { trust: TRUST.WITHHELD, why: `Withheld: this indicator repaints. ${pit.why || r.why || ''}`.trim() }
  }
  if (pit.state === PIT.NO) {
    return { trust: TRUST.WITHHELD, why: `Withheld: ${pit.why || 'a value on this chart uses information that was not public on its bar.'}` }
  }
  if (r.mode === NOT_CHECKED || r.mode === undefined) {
    return { trust: TRUST.CAUTION, why: `Not proven: repainting was not checked (${r.why || 'the linter could not read it'}), so a signal may have been drawn with bars after it.` }
  }
  if (pit.state !== PIT.YES) {
    return { trust: TRUST.CAUTION, why: `Not proven: point in time was not checked (${pit.why || 'unknown'}).` }
  }
  return { trust: TRUST.TRUSTED, why: 'Non-repainting and point-in-time, so each signal is read as it stood at its bar\'s close.' }
}

/**
 * The backtest of every signal output of `def`.
 * @param {object} def
 * @param {object[]} outputs `computeHeadless(def, bars).outputs`
 * @param {object[]} bars the chart's bars `{t,o,h,l,c}`
 * @param {{proof: object, horizons?: number[], minSignals?: number}} opts
 * @returns {{trust, why, columns: object[]}} a withheld result carries no column statistics at all.
 */
export function backtestOf(def, outputs, bars, { proof, horizons = HORIZONS, minSignals = MIN_SIGNALS } = {}) {
  const t = trustOf(proof)
  const cols = signalOutputsOf(def, outputs)
  if (t.trust === TRUST.WITHHELD) {
    return { ...t, columns: cols.map((o) => ({ key: o.key, title: o.title || null })) }
  }
  return {
    ...t,
    columns: cols.map((o) => ({ key: o.key, title: o.title || null, ...backtestColumn({ bars, values: o.values, horizons, minSignals }) })),
  }
}

// ─── words ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const pct = (x, d = 1) => `${(x * 100).toFixed(d)}%`
const signed = (x) => `${x > 0 ? '+' : ''}${pct(x, 2)}`

/** ⛔ THE ONE FORMATTER: a signal's statistic is always printed beside its base rate. */
export function rateText(kind, signal, base) {
  switch (kind) {
    case 'rose': return `${pct(signal.hitRate)} rose (every bar: ${pct(base.hitRate)})`
    case 'move': return `${signed(signal.avgMove)} avg (every bar: ${signed(base.avgMove)})`
    case 'drawdown': return `${pct(signal.avgDrawdown, 2)} avg, worst ${pct(signal.worstDrawdown, 2)} (every bar: ${pct(base.avgDrawdown, 2)} avg, worst ${pct(base.worstDrawdown, 2)})`
    default: return ''
  }
}
