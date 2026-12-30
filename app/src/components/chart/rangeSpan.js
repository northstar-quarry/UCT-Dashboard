// app/src/components/chart/rangeSpan.js: HOW MANY BARS A RANGE BUTTON FRAMES, back from the newest one. Pure; StockChart's press
// (applyRange), its plan and its preparation (prepareRange) all read this, so they cannot disagree.
//
// ⛔ THE YTD BUTTON WAS DEAD AROUND NEW YEAR (2026-12-29, stored presses of UCTX, JAAA, MSEP and EVMT, weekly). A weekly bar is dated
// its week's FRIDAY: the week of Mon 12-28 is dated 2027-01-01, a day nobody trades. The year was read off that date, the range
// was nought bars long, and the press returned without a word. A monthly chart did the same from the first January trade to the end
// of the month, a weekly one again in the year's first week. So:
//   1. YTD's year is that of the newest TRADING DAY the chart holds: the newest bar's own date or today, whichever is
//      earlier, and for a weekly bar dated on a holiday the session before it. Before the year's first trade that is still last year;
//   2. YTD runs from the first bar that holds a trading day of that year (the bar itself, where the rows reach it);
//   3. no range is ever shorter than MIN_RANGE_BARS: the button always shows something, the year's first bar in view.
import { sessionISO, prevSessionISO } from '../../data/deviceStore/sessions'
import { etDateOf } from './barTime'

/** The fewest bars a range frames, back from the newest: what the shortest button (3M) asks of the longest timeframe (monthly). */
export const MIN_RANGE_BARS = 3

const _timeOf = (row) => row?.t ?? row?.time
const _ms = (v) => {
  if (v == null) return NaN
  if (typeof v === 'number') return v < 1e12 ? v * 1000 : v
  const s = String(v)
  return Date.parse(s.length <= 10 ? `${s}T00:00:00Z` : s)
}
/** The trading day a row stands for: an intraday row's ET day, else its label; a weekly label on a holiday is the session before it. */
function _dayOf(v, { intraday, tf }) {
  const ms = _ms(v)
  if (!Number.isFinite(ms)) return null
  if (intraday) return etDateOf(Math.floor(ms / 1000))
  const day = new Date(ms).toISOString().slice(0, 10)
  return _weekly(tf) && !sessionISO(day) ? prevSessionISO(day) ?? day : day
}
const _weekly = (tf) => /^\d*W$/.test(String(tf))

/** 1 January of the year YTD shows (ISO), for a chart whose newest bar is at `lastT`. `today`: the ET day (ISO) of now, or of a replay. */
function _yearStart(lastT, o) {
  const label = _dayOf(lastT, o)
  if (!label) return null
  // (a week still running is dated ahead of today; today may itself be a weekend or a holiday inside it)
  const day = o.today && o.today < label ? _dayOf(o.today, { tf: o.tf }) : label
  return `${day.slice(0, 4)}-01-01`
}

/**
 * Where the range begins, epoch ms, counted back from the newest bar's date (`lastT`); NaN when it cannot be said.
 * @param {number|string} val   months, or 'ytd'
 * @param {{ tf?: string, intraday?: boolean, today?: string|null }} [o]
 */
export function rangeStartMs(val, lastT, o = {}) {
  const lastMs = _ms(lastT)
  if (!Number.isFinite(lastMs)) return NaN
  if (val === 'ytd') return _ms(_yearStart(lastT, o))
  if (!Number.isFinite(val)) return NaN
  const d = new Date(lastMs)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - val, d.getUTCDate())
}

/** Never under MIN_RANGE_BARS: YTD always, another range where it spans less than one bar (3M on a yearly bar: the same nought-bar range). */
const _framed = (lastIdx, bars, val) => {
  const windowBars = val === 'ytd' ? Math.max(bars, MIN_RANGE_BARS) : bars >= 1 ? bars : MIN_RANGE_BARS
  return { lastIdx, windowBars, from: Math.max(0, lastIdx - windowBars) }
}

/**
 * The bars range `val` spans on a series of `n` rows from `firstT` to `lastT`, by its density alone: { lastIdx, windowBars, from }, or null
 * (rangeSpan below, which knows the rows; StockChart asks it of the store's rows, of which it holds the ends and the number).
 */
export function rangeSpanAt(val, firstT, lastT, n, o = {}) {
  const lastIdx = n - 1
  if (val === 'origin' || !(lastIdx >= 1)) return null
  const [firstMs, lastMs, startMs] = [_ms(firstT), _ms(lastT), rangeStartMs(val, lastT, o)]
  if (!Number.isFinite(firstMs) || !Number.isFinite(startMs) || lastMs <= firstMs) return null
  return _framed(lastIdx, (lastMs - startMs) / ((lastMs - firstMs) / lastIdx), val)
}

/**
 * The bars range `val` frames on `bars` (oldest first): { lastIdx, windowBars, from }: `windowBars` steps back from the newest row
 * (`lastIdx`), `from` never left of the first row. null for 'origin', fewer than two rows, or times that cannot be read.
 * A range is turned into bars by the rows' own density (any timeframe; a range that begins before a young listing keeps its normal
 * bar widths, blank to the left); YTD, where the rows reach the year's first bar, begins at that very bar.
 */
export function rangeSpan(val, bars, o = {}) {
  const lastIdx = (Array.isArray(bars) ? bars.length : 0) - 1
  if (lastIdx < 1) return null
  const lastT = _timeOf(bars[lastIdx])
  const span = rangeSpanAt(val, _timeOf(bars[0]), lastT, lastIdx + 1, o)
  if (!span || val !== 'ytd') return span
  const year = _yearStart(lastT, o)
  let lo = 0
  let hi = lastIdx
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (_dayOf(_timeOf(bars[mid]), o) >= year) hi = mid
    else lo = mid + 1
  }
  return lo > 0 ? _framed(lastIdx, lastIdx - lo + 0.5, val) : span   // (half a step more: that bar is whole at the left edge)
}
