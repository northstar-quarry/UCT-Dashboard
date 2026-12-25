// app/src/pages/charts/grid/rangeGuard.js
// Echo/oscillation gate for cross-chart time-range sync. Charts with different
// bar spacing produce slightly different {from,to} for "the same" view, so a
// naive bidirectional bus never settles. Skip an incoming range that's within
// `epsilonSec` of the chart's own on BOTH ends. Pure + unit-tested; the
// StockChart applyingExternalRangeRef latch handles the same-tick echo.

// A range end is whatever time the chart was fed: unix seconds for intraday,
// 'YYYY-MM-DD' for D/W/M, or a BusinessDay object if a series ever carries one.
// All three compare as seconds. A D/W/M range used to read as "not a number"
// here, so it was refused outright and those charts never synced.
export function rangeTimeSec(t) {
  if (typeof t === 'number') return Number.isFinite(t) ? t : null
  if (typeof t === 'string') {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t)
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 1000 : null
  }
  if (t && Number.isFinite(t.year)) return Date.UTC(t.year, t.month - 1, t.day) / 1000
  return null
}

export function shouldApplyRange(incoming, lastApplied, epsilonSec = 2) {
  const from = rangeTimeSec(incoming?.from)
  const to = rangeTimeSec(incoming?.to)
  if (from == null || to == null) return false
  const lastFrom = rangeTimeSec(lastApplied?.from)
  const lastTo = rangeTimeSec(lastApplied?.to)
  if (lastFrom == null || lastTo == null) return true
  const near = Math.abs(from - lastFrom) <= epsilonSec &&
               Math.abs(to - lastTo) <= epsilonSec
  return !near
}

// Can this chart show the range? Ends past its history clamp onto its first or last
// bar, so a chart holding only a sliver of the range would stretch that sliver across
// the whole cell, down to a single candle. It keeps its own view until it holds at
// least `minShare` of the range.
export function rangeFitsBars(range, firstTime, lastTime, minShare = 0.5) {
  const from = rangeTimeSec(range?.from)
  const to = rangeTimeSec(range?.to)
  const first = rangeTimeSec(firstTime)
  const last = rangeTimeSec(lastTime)
  if (from == null || to == null || first == null || last == null) return false
  const held = Math.min(to, last) - Math.max(from, first)
  return held >= 0 && held >= (to - from) * minShare
}

// Where the bars in a view stop. A visible range runs on past the newest bar into the
// chart's empty future axis, which ends far from it when the chart's last bar is old.
// Counted as history, that axis made a view from the default position, whose right edge
// sits on it, read as a range nobody could hold, so no other chart followed.
export function rangeBarsEnd(to, lastTime) {
  const end = rangeTimeSec(to)
  const last = rangeTimeSec(lastTime)
  return end != null && last != null && last < end ? lastTime : to
}

// Is this view mostly bars? A chart's time range is clipped to its bars, so one
// scrolled off the end of its history reports a few days while drawing a cell of
// empty space. That is no range to hand to anyone. The ordinary gap to the right of
// the newest bar is well inside `minShare`.
export function viewMostlyBars(logical, barCount, minShare = 0.8) {
  if (!logical || !(barCount > 0) || !(logical.to > logical.from)) return false
  const bars = Math.min(logical.to, barCount - 1) - Math.max(logical.from, 0)
  return bars >= (logical.to - logical.from) * minShare
}

// ── Exact pan sync (owner 2026-12-21: "anytime you move a chart in one grid, they all move together and copy that
// exact movement") ──
// A view is sent as bars counted from the sender's newest bar (`rel`), anchored on that bar's time. A chart on the
// SAME timeframe lands on the same bar offsets from its own bar at that time, so the empty axis past the newest bar,
// a scroll off the end of history and every zoom level copy exactly. A chart on another timeframe still matches by
// time (rangeFitsBars), because "20 bars" means a different span there.
export function relativeView(logical, barCount) {
  if (!logical || !(barCount > 0) || !Number.isFinite(logical.from) || !Number.isFinite(logical.to)) return null
  const last = barCount - 1
  return { from: logical.from - last, to: logical.to - last }
}

// The index of this chart's bar at or before `anchor` (any rangeTimeSec form), or -1. `timeAt(i)` gives bar i's time.
export function anchorIndex(anchor, barCount, timeAt) {
  const a = rangeTimeSec(anchor)
  if (a == null || !(barCount > 0)) return -1
  let lo = 0, hi = barCount - 1, found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const t = rangeTimeSec(timeAt(mid))
    if (t != null && t <= a) { found = mid; lo = mid + 1 } else hi = mid - 1
  }
  return found
}

// The logical range a same-timeframe follower should show, or null when it cannot place the anchor.
export function followLogical(payload, barCount, timeAt) {
  const rel = payload?.rel
  if (!rel || !Number.isFinite(rel.from) || !Number.isFinite(rel.to) || !(rel.to > rel.from)) return null
  const k = anchorIndex(payload.anchor, barCount, timeAt)
  if (k < 0) return null
  return { from: k + rel.from, to: k + rel.to }
}

export function sameLogical(a, b, eps = 0.01) {
  return !!a && !!b && Math.abs(a.from - b.from) <= eps && Math.abs(a.to - b.to) <= eps
}
