// app/src/components/chart/pinePick.js
//
// ⭐⭐ PICK ON THE CHART (Pine `confirm = true`, 2026-12-10) — the chart's half, pure.
//
// A pasted Pine script's `input.time(…, confirm = true)` / `input.price(…, confirm = true)` is a
// setting with NO default (`engine/runtime/runtimeInputs.js::pickOf`): TradingView creates no study
// until the member picks (capture Q-D5), and the run here waits (`runtime:awaiting-pick`). The chart
// arms a one-shot click mode (`StockChart.jsx`, `pinePick`) and writes ONE value through the
// settings dialog's own validating door (`setInstanceInput`). This module answers what that value is:
//
//   time   the clicked bar's OWN open instant in milliseconds, read by index from the bars the run
//          is handed (`barOpenInstant`, what Pine's `time` reads for that bar), never the library's
//          pre-shifted display time;
//   price  the price under the pointer, rounded to the price scale's step (`minMove`).
//
// ⛔ What TradingView hands the script for a pick is not captured yet (capture queue Q-D5b); these
// are the readings of what the member clicked.
import { barOpenInstant } from './indicators.js'
import { awaitingPickOf, isTimeValue } from './engine/runtime/runtimeInputs.js'

/** The clicked bar's open instant in ms, or null (no bar under the click, an unreadable time). */
export function pickTimeMsOf(bars, logical, tf) {
  if (!Array.isArray(bars) || !Number.isInteger(logical) || logical < 0 || logical >= bars.length) return null
  const bar = bars[logical]
  const s = bar ? barOpenInstant(bar.t, tf) : null
  if (s === null || !Number.isFinite(s)) return null
  const ms = Math.round(s * 1000)
  return isTimeValue(ms) ? ms : null
}

/** Decimals of a step (`0.01` → 2, `0.25` → 2, `1` → 0), capped at 10. */
function decimalsOf(step) {
  const s = String(step)
  if (/e-/i.test(s)) return Math.min(10, Number(s.split(/e-/i)[1]) || 0)
  const dot = s.indexOf('.')
  return dot < 0 ? 0 : Math.min(10, s.length - dot - 1)
}

/** A price under the pointer, rounded to the scale's step (default 0.01), or null. */
export function pickPriceOf(raw, minMove) {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null
  const step = typeof minMove === 'number' && Number.isFinite(minMove) && minMove > 0 ? minMove : 0.01
  const v = Number((Math.round(raw / step) * step).toFixed(decimalsOf(step)))
  return Number.isFinite(v) ? v : null
}

/** The banner's words. */
export function pickBannerText(label, phone) {
  return phone ? `Tap the chart to set ${label}.` : `Click the chart to set ${label}. Esc cancels.`
}

/** A definition's pick inputs, in source order: `[{key, kind, label}]`. */
export function pickInputsOf(def) {
  if (!def || !def.compute || def.compute.kind !== 'runtime' || !Array.isArray(def.inputs)) return []
  return def.inputs
    .filter((s) => s && typeof s.key === 'string' && (s.pick === 'time' || s.pick === 'price'))
    .map((s) => ({ key: s.key, kind: s.pick, label: s.label || s.key }))
}

/** The first instance (list order) of a runtime document still waiting for a pick, skipping the
 *  instance ids in `declined`: `{instanceId, key, kind, label}`, or null. `defOf(defId)` → def;
 *  `liveOf(instanceId)` → the live instance or null (a tombstone is not live). */
export function firstAwaitingPick(instances, defOf, liveOf, declined) {
  for (const i of Array.isArray(instances) ? instances : []) {
    if (!i || typeof i.instanceId !== 'string' || (declined && declined.has(i.instanceId))) continue
    const live = liveOf(i.instanceId)
    if (!live || live.hidden === true) continue
    const def = defOf(live.defId)
    if (!def || !def.compute || def.compute.kind !== 'runtime') continue
    const w = awaitingPickOf(def, live.inputs)
    if (w) return { instanceId: live.instanceId, key: w.key, kind: w.kind, label: w.label }
  }
  return null
}

/** The chip menu's rows: "Set <title> on chart", one per pick input, each arming that input. */
export function pickMenuRows(def, onArm) {
  return pickInputsOf(def).map((p) => ({
    key: `pick:${p.key}`, label: `Set ${p.label} on chart`, icon: 'sliders', onClick: () => onArm(p.key),
  }))
}
