// app/src/components/chart/engine/chartAcceptance.js
//
// ⭐⭐ (2026-12-20, plan Pillar 7b C4) THE CHART ACCEPTANCE CHECK: what a member would see wrong on a created indicator,
// found by a machine before they see it. A PURE function over (definition, bars, view): no DOM, no canvas, no rig, so
// the eval rig's `real-chart/shot.py` calls it once per view it renders, and a build can be checked offline.
//
// Findings are keyed by code (`FINDING`), each { code, plot?, count?, detail }. An empty list is a clean view.
//   scale:clipped       a series on the PRICE pane that the price scale does not fit (it does not join the autoscale)
//                       has values in view outside the candles' range: drawn off the chart. Read on the pane that holds
//                       the series only: a series on a pane of its own is autoscaled there and never clipped.
//   empty:stretch       a shown series is blank for a long run inside the view after it has started (or blank in the
//                       whole view while it has values elsewhere)
//   value:history       a series' newest values change when older history loads (scroll-back): the run computed on
//                       fewer bars disagrees with the run on all of them past the warm-up (a step at the old edge)
//   label:overlap       two labels in view would print on top of each other and the chart's label spreading
//                       (`objectLabelSpread.js`, styles above / below a bar) does not move them apart
//   paint:slow          the compute took longer than the view's first-paint budget
//   compute:error       the definition did not compute (its own refusal, named)
// (Values never depend on the zoom in this engine: a view chooses what is SHOWN, never what is computed. The check
// computes once per bars and reads every view from it.)
import { joinsPriceScaleOf, ownScaleOf } from './placement.js'
import { columnErrors } from './astColumns.js'
import { runtimeObjectsOf } from './runtime/runtimeObjects.js'
import { LABEL_ANCHOR, LABEL_GEOMETRY, labelSizeWord } from './objectCanvas.js'

export const FINDING = Object.freeze({
  CLIPPED: 'scale:clipped',
  EMPTY: 'empty:stretch',
  HISTORY: 'value:history',
  OVERLAP: 'label:overlap',
  SLOW: 'paint:slow',
  ERROR: 'compute:error',
})

/** The views a build is checked at: three zooms on the newest bars (the plan's "3 zooms"; the caller supplies each
 *  timeframe's bars). `{ from, to, height }`, bar indices inclusive. */
export function acceptanceViews(bars, { height = 600, spans = [60, 200, 600] } = {}) {
  const n = Array.isArray(bars) ? bars.length : 0
  // a chart holding fewer bars than a zoom shows them all at that zoom (one view, not a missing one)
  const seen = new Set()
  return spans.map((s) => Math.min(s, n)).filter((s) => s > 0 && !seen.has(s) && seen.add(s))
    .map((s) => ({ from: n - s, to: n - 1, height }))
}

const PLOT_STYLES = new Set(['line', 'step', 'histogram', 'area', 'columns', 'circles', 'cross', 'stepline'])
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const MIN_RUN = 10            // bars: a shorter gap is a gap, not a stretch
const RUN_SHARE = 0.25        // of the view
const HISTORY_SHIFT = 0.2     // of the bars dropped from the start for the scroll-back comparison
const HISTORY_TAIL = 0.1      // of the bars compared at the newest end
const HISTORY_TOL = 1e-4      // relative: under a pixel at a tight zoom. A smoothing that remembers its seed (Wilder RMA, ATR) drifts
                              // by ~1e-5 as history loads, as on every charting platform; a real scroll-back step is far larger
const OVERLAP_SHARE = 0.25     // of the smaller label, both ways
const CHAR_EM = 0.6           // a character's width, in the label font's size (the chart's own label geometry gives the rest)
// a label with no body (no colour, `transparent`, or alpha 00) shows its text only: its height is its lines, not a body
const bodiless = (c) => !c || c === 'transparent' || /^#[0-9a-f]{6}00$/i.test(String(c)) || /^#[0-9a-f]{3}0$/i.test(String(c))

/** The series a member sees: the definition's drawn plots, minus those switched off by a setting at these inputs. */
function shownPlots(def, inputs) {
  return (Array.isArray(def && def.plots) ? def.plots : []).filter((p) => {
    if (!p || !p.key || p.hidden === true) return false
    if (p.style && !PLOT_STYLES.has(p.style)) return false
    // a stored definition hides a switched-off output with `hiddenWhen: !<bool setting>` (the script lane's showWhen)
    const hw = p.hiddenWhen
    if (hw && hw.type === 'op' && hw.name === '!' && Array.isArray(hw.args) && hw.args[0] && hw.args[0].type === 'series') {
      const k = hw.args[0].name
      const d = Array.isArray(def.inputs) ? def.inputs.find((i) => i && i.key === k) : null
      const on = inputs && inputs[k] !== undefined ? inputs[k] : d ? d.default : true
      if (on === false) return false
    }
    return true
  })
}

const onPricePane = (def) => !!(def && def.placement && def.placement.target === 'price' && !ownScaleOf(def))

function candleRange(bars, v) {
  let lo = Infinity; let hi = -Infinity
  for (let i = v.from; i <= v.to; i += 1) {
    const b = bars[i]
    if (!b) continue
    if (Number.isFinite(b.l)) lo = Math.min(lo, b.l)
    if (Number.isFinite(b.h)) hi = Math.max(hi, b.h)
  }
  return Number.isFinite(lo) && Number.isFinite(hi) && hi > lo ? [lo, hi] : null
}

/** The longest run of blanks inside the view after the series' first value (a series that has not started is not blank). */
function longestBlank(col, v) {
  let first = -1
  for (let i = 0; i < col.length; i += 1) if (num(col[i]) !== null) { first = i; break }
  if (first < 0 || first > v.to) return { run: 0, any: false }
  let run = 0; let best = 0; let any = false
  for (let i = Math.max(v.from, first); i <= v.to; i += 1) {
    if (num(col[i]) === null) { run += 1; best = Math.max(best, run) } else { run = 0; any = true }
  }
  return { run: best, any }
}

function labelBoxes(cols, v, range) {
  const ro = runtimeObjectsOf(cols)
  const live = ro && Array.isArray(ro.live) ? ro.live : []
  const [lo, hi] = range
  const toY = (p) => v.height - ((p - lo) / (hi - lo)) * v.height
  const barW = v.width && v.to > v.from ? v.width / (v.to - v.from + 1) : 8
  const out = []
  for (const o of live) {
    if (!o || o.family !== 'label') continue
    const pr = o.props || {}
    const x = pr.x
    if (!Number.isInteger(x) || x < v.from || x > v.to || !Number.isFinite(pr.y) || !pr.text) continue
    const anchor = LABEL_ANCHOR[pr.style] || { dx: 0, dy: 0 }
    // the chart moves labels standing above / below a bar apart itself (spreadLabels): only the others can collide
    if (anchor.dy !== 0 && pr.color) continue
    const lines = String(pr.text).split('\n')
    const g = LABEL_GEOMETRY[labelSizeWord(pr.size)]
    const bare = bodiless(pr.color)
    const w = Math.max(...lines.map((l) => l.length)) * g.px * CHAR_EM + (bare ? 0 : g.padW)
    const h = (bare ? g.pitch : g.bodyH) + (lines.length - 1) * g.pitch
    const cx = (x - v.from) * barW + (Number(pr.offset_x) || 0) + anchor.dx * (w / 2)
    const cy = toY(pr.y) + (Number(pr.offset_y) || 0)
    out.push({ text: String(pr.text), x0: cx - w / 2, x1: cx + w / 2, y0: cy - h / 2, y1: cy + h / 2 })
  }
  return out
}

/**
 * Check one definition on one set of bars, at each view.
 * @param {object} def        a stored definition
 * @param {object[]} bars     the chart's bars ({t,o,h,l,c,v})
 * @param {object|object[]} views  `{from, to, height, width?}` or a list (default `acceptanceViews(bars)`)
 * @param {object} o
 * @param {Function} o.computeFor   the registry's `computeFor(def, bars, inputs, ctx)` (injected: no import cycle)
 * @param {object} [o.inputs]       the instance's inputs
 * @param {object} [o.ctx]          the compute context (tf, symbol, frames…)
 * @param {number} [o.budgetMs=250] first-paint budget for one compute
 * @param {Function} [o.now]        a clock (ms), for the paint check
 * @returns {{findings: object[], byView: object[][], ms: number}}
 */
export function chartAcceptance(def, bars, views, o = {}) {
  const { computeFor, inputs = {}, ctx = {}, budgetMs = 250 } = o
  const now = o.now || (() => (globalThis.performance ? globalThis.performance.now() : Date.now()))
  if (typeof computeFor !== 'function') throw new Error('chartAcceptance needs computeFor')
  const list = Array.isArray(views) ? views : views ? [views] : acceptanceViews(bars)
  const t0 = now()
  const cols = computeFor(def, bars, inputs, ctx) || {}
  const ms = now() - t0
  const findings = []
  const errs = columnErrors(cols)
  const errKeys = Object.keys(errs)
  if (errKeys.length) {
    const e = errs[errKeys[0]] || {}
    findings.push({ code: FINDING.ERROR, detail: `${e.guard || 'error'}: ${String(e.message || '').slice(0, 200)}` })
    return { findings, byView: list.map(() => findings.slice()), ms }
  }
  if (ms > budgetMs) findings.push({ code: FINDING.SLOW, count: Math.round(ms), detail: `computed in ${Math.round(ms)} ms (budget ${budgetMs} ms)` })

  const plots = shownPlots(def, inputs)
  // ── scroll-back: the newest values must not depend on how much older history is loaded ──
  if (bars.length >= 50) {
    const shift = Math.max(1, Math.floor(bars.length * HISTORY_SHIFT))
    const fewer = computeFor(def, bars.slice(shift), inputs, ctx) || {}
    const tail = Math.max(5, Math.floor(bars.length * HISTORY_TAIL))
    for (const p of plots) {
      const a = cols[p.key]; const b = fewer[p.key]
      if (!a || !b) continue
      let diff = 0; let worst = 0
      for (let i = bars.length - tail; i < bars.length; i += 1) {
        const x = num(a[i]); const y = num(b[i - shift])
        if (x === null && y === null) continue
        const rel = x === null || y === null ? Infinity : Math.abs(x - y) / Math.max(1e-12, Math.abs(x), Math.abs(y))
        if (rel > HISTORY_TOL) { diff += 1; worst = Math.max(worst, rel) }
      }
      if (diff) findings.push({ code: FINDING.HISTORY, plot: p.key, count: diff,
        detail: `${diff} of the newest ${tail} values change when ${shift} older bars load (worst ${worst === Infinity ? 'blank vs value' : worst.toExponential(1)})` })
    }
  }

  const byView = list.map((v) => {
    const out = []
    const range = candleRange(bars, v)
    const span = v.to - v.from + 1
    for (const p of plots) {
      const col = cols[p.key]
      if (!col) continue
      const blank = longestBlank(col, v)
      if (blank.run >= Math.max(MIN_RUN, Math.ceil(span * RUN_SHARE))) {
        out.push({ code: FINDING.EMPTY, plot: p.key, count: blank.run,
          detail: blank.any ? `blank for ${blank.run} bars in a ${span}-bar view` : `blank in the whole ${span}-bar view` })
      }
      if (range && onPricePane(def) && !joinsPriceScaleOf(def)) {
        let off = 0
        for (let i = v.from; i <= v.to; i += 1) { const x = num(col[i]); if (x !== null && (x < range[0] || x > range[1])) off += 1 }
        if (off) out.push({ code: FINDING.CLIPPED, plot: p.key, count: off,
          detail: `${off} values in view outside the candles' ${range[0]}..${range[1]}, and the price scale does not fit this series` })
      }
    }
    if (range) {
      // the price pane's scale as the chart draws it: the candles, widened by every shown series that joins the autoscale
      // (placement.joinsPriceScaleOf), so a label beside such a line is placed where the member sees it
      const scale = [range[0], range[1]]
      if (onPricePane(def) && joinsPriceScaleOf(def)) {
        for (const p of plots) {
          const col = cols[p.key]
          if (!col) continue
          for (let i = v.from; i <= v.to; i += 1) { const x = num(col[i]); if (x !== null) { scale[0] = Math.min(scale[0], x); scale[1] = Math.max(scale[1], x) } }
        }
      }
      const boxes = labelBoxes(cols, { ...v, height: v.height || 600 }, scale)
      let pairs = 0; const seen = []
      for (let i = 0; i < boxes.length; i += 1) {
        for (let j = i + 1; j < boxes.length; j += 1) {
          const a = boxes[i]; const b = boxes[j]
          // on top of each other = each covers a real share (OVERLAP_SHARE) of the smaller one: lines that only touch, as a
          // stack of text rows a line apart does, still read
          const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0); const oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0)
          if (ox > OVERLAP_SHARE * Math.min(a.x1 - a.x0, b.x1 - b.x0) && oy > OVERLAP_SHARE * Math.min(a.y1 - a.y0, b.y1 - b.y0)) { pairs += 1; if (seen.length < 3) seen.push(`"${a.text}" / "${b.text}"`) }
        }
      }
      if (pairs) out.push({ code: FINDING.OVERLAP, count: pairs, detail: `${pairs} label pair(s) print on top of each other: ${seen.join(', ')}` })
    }
    return [...findings, ...out]
  })
  const all = []
  const key = (f) => `${f.code}|${f.plot || ''}`
  for (const fs of byView) for (const f of fs) if (!all.some((g) => key(g) === key(f))) all.push(f)
  if (!byView.length) all.push(...findings)
  return { findings: all, byView, ms }
}
