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
import { barDateKey, barOpenInstant } from './indicators.js'
import { awaitingPickOf, isTimeValue } from './engine/runtime/runtimeInputs.js'
import { etDateLabel } from './barTime.js'
import { DATE_INPUT_PATTERN } from './engine/defSchema.js'
import { priceKeysOf } from './tickerPrices.js'

/** The clicked bar's open instant in ms, or null (no bar under the click, an unreadable time). */
export function pickTimeMsOf(bars, logical, tf) {
  if (!Array.isArray(bars) || !Number.isInteger(logical) || logical < 0 || logical >= bars.length) return null
  const bar = bars[logical]
  const s = bar ? barOpenInstant(bar.t, tf) : null
  if (s === null || !Number.isFinite(s)) return null
  const ms = Math.round(s * 1000)
  return isTimeValue(ms) ? ms : null
}

/** The clicked bar's day, `YYYY-MM-DD`: exactly what a program reads on it as `bar.session.day`, or null. ⛔ A daily or longer
 *  bar's is its own date, never its opening instant's: a week whose Monday is a holiday opens on the Tuesday, and a setting
 *  at that Tuesday would leave the clicked bar out of `bar.session.day >= bar.input.start`. */
export function pickDayOf(bars, logical, tf) {
  const ms = pickTimeMsOf(bars, logical, tf)
  const day = ms === null ? null : barDateKey(bars[logical].t, tf) || etDateLabel(ms / 1000)
  return typeof day === 'string' && new RegExp(DATE_INPUT_PATTERN).test(day) ? day : null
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

/** A definition's pick inputs, in source order: `[{key, kind, label}]`. A JavaScript program's (2026-12-30): each price
 *  setting, and each date setting as the clicked bar's `day`. */
export function pickInputsOf(def) {
  if (!def || !def.compute || !Array.isArray(def.inputs)) return []
  if (def.compute.kind === 'script') {
    const kindOf = (s) => (s.pick === 'price' ? 'price' : s.type === 'string' && s.pattern === DATE_INPUT_PATTERN ? 'day' : null)
    return def.inputs.filter((s) => s && typeof s.key === 'string' && kindOf(s))
      .map((s) => ({ key: s.key, kind: kindOf(s), label: s.label || s.key }))
  }
  if (def.compute.kind !== 'runtime') return []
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

/** The grips that belong on the chart as it is drawn: none for a copy that has stepped aside for the edit being previewed. */
export function gripsDrawn(prices, instances) {
  const there = new Set((instances || []).map((i) => i && i.instanceId))
  return prices.every((p) => there.has(p.instanceId)) ? prices : prices.filter((p) => there.has(p.instanceId))
}

/** Every price already set on the chart, in list order: `[{id, instanceId, key, label, name, value}]`, for the grips that move
 *  them (`PlacedPriceHandles.jsx`). An indicator that is hidden, removed or not shown on this timeframe has none; a price not
 *  set yet has none. `shownOf(instance)` is the caller's timeframe rule. */
export function placedPricesOf(instances, defOf, liveOf, shownOf = () => true) {
  const out = []
  for (const i of Array.isArray(instances) ? instances : []) {
    const live = i && typeof i.instanceId === 'string' ? liveOf(i.instanceId) : null
    if (!live || live.hidden === true || !shownOf(live)) continue
    const def = defOf(live.defId)
    for (const p of pickInputsOf(def)) {
      const value = p.kind === 'price' ? live.inputs?.[p.key] : null
      if (typeof value !== 'number' || !Number.isFinite(value)) continue
      out.push({ id: `${live.instanceId}|${p.key}`, clears: priceKeysOf(def).includes(p.key), instanceId: live.instanceId, key: p.key, label: p.label, name: def.meta?.name || '', value })
    }
  }
  return out
}

/** What a pick row says on an indicator still being built: its preview is a read view (`builder/studio/chartPreview.js`), so
 *  there is no indicator on the chart yet to hold the value. */
export const PICK_AFTER_SAVE = 'Save it to the chart first, then set this here.'

/** The chip menu's rows: "Set <title> on chart", one per pick input, each arming that input; greyed with the reason on a preview. */
export function pickMenuRows(def, onArm, { preview = false, inst = null, sym = '', onClear = null } = {}) {
  const rows = pickInputsOf(def).map((p) => ({
    key: `pick:${p.key}`, label: `Set ${p.label} on chart`, icon: 'sliders',
    ...(preview ? { disabled: PICK_AFTER_SAVE } : { onClick: () => onArm(p.key) }),
  }))
  // a program's placed prices come off this ticker together (one at a time: Delete on its grip)
  const placed = onClear && inst ? priceKeysOf(def).filter((k) => typeof inst.inputs?.[k] === 'number') : []
  if (placed.length) rows.push({ key: 'pick:clear', label: `Clear ${placed.length > 1 ? 'its prices' : 'its price'} on ${sym}`, icon: 'close', onClick: () => onClear(placed) })
  return rows
}
