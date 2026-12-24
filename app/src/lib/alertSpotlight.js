// ── ALERT SPOTLIGHT — the one alert a notification opened the chart on (X1, owner D3 2026-12-20) ──
//
// A price-alert notification (push, web push, bell row, email link) opens `/charts?sym=SYM&alert=<id>`
// (`chartDeepLink.js` CHART_ALERT_PARAM; server `api/services/view_urls.py`). The workspace's deep-link
// door applies the symbol and hands the alert id HERE; then:
//   * `AlertSpotlightCard` (pages/charts) reads the alert row, shows it, and lets the member edit,
//     set it again or delete it — and writes the alert's level back here;
//   * every StockChart showing that symbol draws the level as a gold line that PULSES for
//     `PULSE_MS`, then stays highlighted while the card is open (`mountSpotlightLine`).
//
// ⛔ A VIEW, NEVER A SETTING. Nothing here persists: a reload (the param is stripped once applied)
// shows the member's chart exactly as they keep it. Closing the card ends the spotlight.

import { useSyncExternalStore } from 'react'
import { resolveThemeColor } from './theme/resolveThemeColor'

export const PULSE_MS = 2000
export const PULSE_STEP_MS = 250
// gold: the chosen/current thing (UCT Signature). A canvas cannot read var(--ut-gold), so the line is drawn in the token's
// value for the theme on screen when it is created (the literal is the jsdom fallback); it followed no theme before.
export const SPOTLIGHT_INK = ['--ut-gold', '#c9a84c']
export const SPOTLIGHT_TITLE = 'Alert'

let current = null
const listeners = new Set()

/** The spotlight now: null, or { id, sym|null, price|null, seq }. */
export const getAlertSpotlight = () => current

/** Replace the spotlight (null ends it). `seq` grows on every set, so a re-open of the SAME alert
 *  (a second tap on the same push) pulses again. */
let seq = 0
export function setAlertSpotlight(next) {
  if (next == null) {
    if (current == null) return
    current = null
  } else {
    const id = String(next.id || '').trim()
    if (!id) return
    const sym = next.sym ? String(next.sym).trim().toUpperCase() : null
    const price = Number(next.price)
    seq += 1
    current = { id, sym, price: Number.isFinite(price) && price > 0 ? price : null, seq }
  }
  for (const fn of [...listeners]) { try { fn() } catch { /* a listener's own fault */ } }
}

/** Update the level/symbol of the spotlight on `id` WITHOUT re-pulsing (the card learned the row).
 *  A different id (the member opened another alert meanwhile) is ignored. */
export function updateAlertSpotlight(id, { sym, price } = {}) {
  if (!current || current.id !== String(id)) return
  const p = Number(price)
  const nextSym = sym ? String(sym).trim().toUpperCase() : current.sym
  const nextPrice = Number.isFinite(p) && p > 0 ? p : current.price
  if (nextSym === current.sym && nextPrice === current.price) return
  current = { ...current, sym: nextSym, price: nextPrice }
  for (const fn of [...listeners]) { try { fn() } catch { /* a listener's own fault */ } }
}

export function subscribeAlertSpotlight(fn) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

/** React: the spotlight now (re-renders on change). */
export function useAlertSpotlight() {
  return useSyncExternalStore(subscribeAlertSpotlight, getAlertSpotlight, getAlertSpotlight)
}

/** createPriceLine options for the spotlight line at a pulse phase (on = thick). Pure. */
export function spotlightLineOptions(price, on = true) {
  return {
    price, color: resolveThemeColor(...SPOTLIGHT_INK), lineWidth: on ? 3 : 1, lineStyle: 0,
    axisLabelVisible: true, lineVisible: true, title: SPOTLIGHT_TITLE,
  }
}

/** Does this chart (showing `sym`) draw the spotlight? Pure. */
export function spotlightFor(spot, sym) {
  if (!spot || !spot.sym || spot.price == null) return null
  return String(sym || '').trim().toUpperCase() === spot.sym ? spot : null
}

function prefersReducedMotion() {
  try { return !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches } catch { return false }
}

/**
 * Draw the spotlight line on `series` (steady, no pulse, under prefers-reduced-motion), pulse it for PULSE_MS, then hold it steady (width 2).
 * Returns the cleanup (removes the line, stops the pulse). Never throws: a series that went away
 * mid-pulse just ends the pulse.
 */
export function mountSpotlightLine(series, spot, { setTimer = setInterval, clearTimer = clearInterval, reducedMotion = prefersReducedMotion() } = {}) {
  if (!series || !spot || spot.price == null || typeof series.createPriceLine !== 'function') return () => {}
  let line = null
  try { line = series.createPriceLine({ ...spotlightLineOptions(spot.price, true), lineStyle: 0, ...(reducedMotion ? { lineWidth: 2 } : {}) }) } catch { return () => {} }
  if (reducedMotion) return () => { try { series.removePriceLine(line) } catch { /* series gone with it */ } }
  let steps = 0
  const total = Math.round(PULSE_MS / PULSE_STEP_MS)
  let timer = setTimer(() => {
    steps += 1
    const done = steps >= total
    try { line.applyOptions(done ? { lineWidth: 2 } : { lineWidth: steps % 2 ? 1 : 3 }) } catch { /* series gone */ }
    if (done) { clearTimer(timer); timer = null }
  }, PULSE_STEP_MS)
  return () => {
    if (timer != null) clearTimer(timer)
    try { series.removePriceLine(line) } catch { /* series gone with it */ }
  }
}

// ── Lane Y4 (2026-12-20): the spotlight's level is never off-screen ──────────────────────────────────────────────
// A notification for an alert far from the price (a breakout level 20% above, a stop well below) opened the chart
// with the gold line outside the visible range: the member saw candles and no alert. While the spotlight holds, the
// candle series' default fit is widened to include the level (StockChart `candleAutoscaleProvider`).

/** Of the price span, how much room is left beyond the level so its line and axis label sit inside the pane. */
export const SPOTLIGHT_FIT_PAD = 0.05

/**
 * An autoscale answer (`{ priceRange: { minValue, maxValue }, margins? }` or null) widened to include `level`, with
 * `pad` of the new span beyond it. Unchanged (the same object) when the level is already inside, is missing, or the
 * answer has no range. Pure.
 */
export function includeLevelInAutoscale(info, level, pad = SPOTLIGHT_FIT_PAD) {
  const lv = Number(level)
  const r = info && info.priceRange
  if (level == null || !r || !Number.isFinite(lv) || lv <= 0) return info
  const { minValue: lo, maxValue: hi } = r
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) return info
  if (lv >= lo && lv <= hi) return info
  const span = Math.max(hi, lv) - Math.min(lo, lv)
  const extra = span * pad
  return {
    ...info,
    priceRange: lv > hi ? { minValue: lo, maxValue: lv + extra } : { minValue: lv - extra, maxValue: hi },
  }
}

/** Is `price` outside what `series`' pane shows now (or can the chart not place it yet)? Never throws. */
export function spotlightOffScreen(series, price) {
  if (!series || price == null || typeof series.priceToCoordinate !== 'function') return false
  let y = null
  let h = 0
  try { y = series.priceToCoordinate(price) } catch { return false }
  try { h = series.getPane?.()?.getHeight?.() || 0 } catch { h = 0 }
  if (y == null || !Number.isFinite(y) || !(h > 0)) return false
  return y < 0 || y > h
}
