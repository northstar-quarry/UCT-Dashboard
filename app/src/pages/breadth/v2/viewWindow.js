/**
 * ⭐ Charts · the VISIBLE window, separate from the LOADED window (owner 2026-12-01).
 *
 * The range tabs used to refetch and snap. Now the chart loads a window that only ever
 * widens, and a range tab is a TARGET for the zoom: the view eases from where it is to
 * where it should be. Dragging moves the view; the tabs then light up only when the view
 * still matches one of them. Everything here is pure (dates in, numbers out) so the
 * rails can check it without a canvas.
 */
import { shiftISO } from '../sessionDates'
import { fmtDay } from '../signature/sigFormat'

const DAY_MS = 86_400_000

/** Calendar days between two ISO dates (to − from); null when either is unparseable. */
export function daysBetween(from, to) {
  const a = Date.parse(`${from}T00:00:00Z`)
  const b = Date.parse(`${to}T00:00:00Z`)
  if (Number.isNaN(a) || Number.isNaN(b)) return null
  return Math.round((b - a) / DAY_MS)
}

/** The window a range tab asks for: `days` back from `today`, or from `maxFrom` for Max. */
export function rangeTarget(range, today, maxFrom) {
  if (!range) return null
  return { from: range.days === null ? maxFrom : shiftISO(today, -range.days), to: today }
}

/** The earlier of two ISO dates (the loaded window only ever widens). */
export const minDate = (a, b) => (!a ? b : !b ? a : (a < b ? a : b))

/**
 * A date window → index window on `dates` (ascending ISO). Start is the first session on or
 * after `from`, end the last on or before `to`. A window that holds no session (or dates
 * that are not ISO at all) falls back to the whole series, never to an empty chart.
 */
export function indexWindow(dates, from, to) {
  const n = dates?.length ?? 0
  if (!n) return null
  const full = { start: 0, end: n - 1 }
  if (!from && !to) return full
  let start = 0
  if (from) {
    start = lowerBound(dates, from)
    if (start >= n) return full
  }
  let end = n - 1
  if (to) {
    end = lowerBound(dates, to)
    if (end >= n || dates[end] > to) end -= 1
  }
  if (end < start) return full
  return { start, end }
}

function lowerBound(arr, v) {
  let lo = 0
  let hi = arr.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (arr[mid] < v) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** Index window → the dataZoom's percent window (floats, so an animation is sub-session smooth). */
export function toPercent(win, n) {
  if (!win || n <= 1) return { start: 0, end: 100 }
  return { start: (win.start / (n - 1)) * 100, end: (win.end / (n - 1)) * 100 }
}

/** Percent window → the sessions it covers (rounded inward to whole sessions). */
export function fromPercent(pct, n) {
  if (!n) return null
  const last = n - 1
  const clamp = i => Math.max(0, Math.min(last, i))
  const a = clamp(Math.round(((pct?.start ?? 0) / 100) * last))
  const z = clamp(Math.round(((pct?.end ?? 100) / 100) * last))
  return { start: Math.min(a, z), end: Math.max(a, z) }
}

/** The classic ease: slow out, quick middle, slow in. t in [0, 1]. */
export function easeInOutCubic(t) {
  const x = Math.max(0, Math.min(1, t))
  return x < 0.5 ? 4 * x * x * x : 1 - ((-2 * x + 2) ** 3) / 2
}

/** One frame of a zoom animation from `a` to `b` (percent windows) at progress t. */
export function interpolateWindow(a, b, t) {
  const k = easeInOutCubic(t)
  return { start: a.start + (b.start - a.start) * k, end: a.end + (b.end - a.end) * k }
}

/** The zoom animation's length, and none at all for a reader who asked for less motion. */
export const ZOOM_MS = 350
export function zoomDuration(reducedMotion) {
  return reducedMotion ? 0 : ZOOM_MS
}

/**
 * Which range tab the visible window still IS, or null once the reader has dragged off
 * every one of them. A tab matches when the window ends on the newest session and starts
 * within a few sessions of where that tab would start (weekends and holidays move the
 * exact first session). Max matches only when the loaded history really starts at the
 * beginning of the record.
 */
export const MATCH_TOLERANCE_SESSIONS = 3
export function matchRange(win, dates, ranges, { today, maxFrom, loadedFrom } = {}) {
  const n = dates?.length ?? 0
  if (!win || !n) return null
  if (win.end < n - 1 - 1) return null              // the newest session (or the live tip) must be in view
  for (const r of ranges) {
    if (r.days === null) {
      if (win.start === 0 && loadedFrom && maxFrom && loadedFrom <= maxFrom) return r.id
      continue
    }
    const wantFrom = shiftISO(today, -r.days)
    // A tab that asks for more history than is loaded cannot match yet.
    if ((daysBetween(wantFrom, dates[0]) ?? 0) > 7) continue
    const want = indexWindow(dates, wantFrom, today)
    if (!want) continue
    if (Math.abs(want.start - win.start) <= MATCH_TOLERANCE_SESSIONS) return r.id
  }
  return null
}

/**
 * The axis-label granularity for a visible span (calendar days). The option is rebuilt
 * only when this BUCKET changes — never on every pan step — and the value is a
 * representative span `chartTicks`/`fmtAxis` turn into "Nov 27", "Nov '26" or "2026".
 */
export function tickSpanFor(spanDays) {
  const s = spanDays ?? 0
  if (s <= 183) return 120
  if (s <= 730) return 500
  if (s <= 2200) return 1500
  return 4000
}

/** "18.9 yrs", "8.4 mo", "21 days" — the visible span in words. */
export function spanWords(from, to) {
  const d = daysBetween(from, to)
  if (d === null) return ''
  if (d < 45) return `${d + 1} day${d === 0 ? '' : 's'}`
  if (d < 365) return `${(d / 30.44).toFixed(1)} mo`
  const y = d / 365.25
  return `${y.toFixed(1)} yr${y >= 1.05 ? 's' : ''}`
}

/** The visible-range readout: "Jan 2, 2008 → Nov 30, 2026" and "18.9 yrs · 4,762 sessions". */
export function rangeReadout(dates, win) {
  if (!dates?.length || !win) return null
  const from = dates[win.start]
  const to = dates[win.end]
  const n = win.end - win.start + 1
  return {
    range: `${fmtDay(from)} → ${fmtDay(to)}`,
    extent: `${spanWords(from, to)} · ${n.toLocaleString('en-US')} session${n === 1 ? '' : 's'}`,
  }
}

/**
 * ⭐ (owner 2026-12-04: "drag it left and right anywhere") the load floor that leaves room to drag: one more span of
 * `from`→`to` (at least a year) earlier, never before `maxFrom`.
 */
export function historyBehind(from, to, maxFrom) {
  const span = Math.max(365, daysBetween(from, to) ?? 365)
  const back = shiftISO(from, -span)
  return maxFrom && back < maxFrom ? maxFrom : back
}

/** A view whose oldest session is within this fraction of the loaded history's start fetches more behind it. */
export const EXTEND_AT = 0.2

/** The next load floor when the view `win` (index window over `n` sessions) nears the oldest one; null = no need. */
export function extendFloor(win, n, loadedFrom, today, maxFrom) {
  if (!win || !n || !loadedFrom || (maxFrom && loadedFrom <= maxFrom)) return null
  if (win.start > n * EXTEND_AT) return null
  const next = historyBehind(loadedFrom, today, maxFrom)
  return next < loadedFrom ? next : null
}
