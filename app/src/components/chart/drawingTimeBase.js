// app/src/components/chart/drawingTimeBase.js — ONE time base for stored intraday drawing points.
//
// ⭐ A numeric (intraday) point `time` is RAW UNIX SECONDS: the overlay writes the hovered bar's own
// `bars[i].t` (ChartDrawingOverlay toChart; StockChart hands it the raw series), so every hand-drawn
// point is a true instant and is immune to DST. The UCT Agent used to write a CHART time instead
// (drawingTimeFor → ET wall clock read as UTC, always the 09:30 ET open of a day). From 2026-11-10 it
// writes raw unix too and stamps the drawing `tb: 'unix'`.
//
// ⛔ LEGACY AGENT POINTS are recognisable without a guess at magnitude: an Agent anchor was ALWAYS the
// 09:30 ET open, i.e. a chart time ≡ 09:30:00 mod one day (34200 s). Raw unix seconds land on that
// residue only at 09:30 UTC (04:30 EST / 05:30 EDT pre-market), so a drawing WITHOUT the `tb` stamp
// whose point sits exactly there is read as a legacy chart time. Residual: a hand-drawn point on that
// exact pre-market minute reads 4-5h late (documented; the overlay could stamp `tb` to retire it).
import { fromChartTime, toChartTime } from './barTime'

const LEGACY_AGENT_RESIDUE = 9 * 3600 + 30 * 60   // 09:30 wall clock as a chart time

export function isLegacyChartTimePoint(t, drawing = null) {
  if (typeof t !== 'number' || !Number.isFinite(t)) return false
  if (drawing && drawing.tb === 'unix') return false
  return (((t % 86400) + 86400) % 86400) === LEGACY_AGENT_RESIDUE
}

/** A stored numeric point time → true unix seconds (string D/W/M times pass through). */
export function pointUnixTime(t, drawing = null) {
  return isLegacyChartTimePoint(t, drawing) ? fromChartTime(t) : t
}

/** The drawing with every legacy chart-time point rewritten to raw unix and stamped `tb: 'unix'`.
 *  Only for a drawing the Agent is ALREADY rewriting (a move) — never as a read-time normalisation
 *  (drawingSchema rule 1: points are not rewritten on read). */
export function toUnixTimeBase(drawing) {
  if (!drawing || !Array.isArray(drawing.points)) return drawing
  return { ...drawing, tb: 'unix', points: drawing.points.map(p => (p && isLegacyChartTimePoint(p.time, drawing) ? { ...p, time: fromChartTime(p.time) } : p)) }
}

/** The overlay's working copy: every unstamped legacy Agent drawing re-expressed in raw unix (and
 *  stamped), every other drawing the SAME object (no identity churn). Display/hit-test only — it
 *  reaches storage only through a real edit, which is exactly when a rewrite is allowed. */
export function toRawUnixView(drawings) {
  if (!Array.isArray(drawings)) return drawings
  let changed = false
  const out = drawings.map((d) => {
    if (!d || d.tb === 'unix' || !Array.isArray(d.points)) return d
    if (!d.points.some(p => isLegacyChartTimePoint(p?.time, d))) return d
    changed = true
    return toUnixTimeBase(d)
  })
  return changed ? out : drawings
}

/** The time (unix seconds) of the oldest bar these drawings stand on, on an INTRADAY chart: Infinity when none stands on a bar.
 *  Asked by a press that may hand such a chart other rows (samePicture.js). Left out: a hidden drawing, a horizontal line (it
 *  is drawn from its price alone, edge to edge; ⛔ one placed by hand still carries the time of the bar under the pointer, so
 *  it is left out by its type, not by a missing time), and a point at a D / W / M date, which no intraday bar matches whatever
 *  the rows are. A callout not placed yet stands on its day. -Infinity for a time that is none of these (older than any bar:
 *  the caller refuses). */
export function drawingsFrom(drawings) {
  let from = Infinity
  const take = (t, d) => {
    if (t == null || typeof t === 'string') return
    const u = pointUnixTime(t, d)
    from = Math.min(from, typeof u === 'number' && Number.isFinite(u) ? u : -Infinity)
  }
  for (const d of Array.isArray(drawings) ? drawings : []) {
    if (!d || d.hidden || d.type === 'horizontal') continue
    for (const p of d.points || []) take(p?.time, d)
    take(d.rightBoundTime, d)
    if (d.calloutAnchorTime != null && !d.points?.length) take(typeof d.calloutAnchorTime === 'string' ? Date.parse(`${d.calloutAnchorTime.slice(0, 10)}T00:00:00Z`) / 1000 : d.calloutAnchorTime, d)
  }
  return from
}

/** The same on a D / W / M chart: the oldest date ('YYYY-MM-DD') they stand on, '~' (after every date) when none does, '' (before every
 *  date: the caller refuses) for one nobody can read. There an intraday point (a number) matches no bar and is not drawn. */
export function drawingsFromDate(drawings) {
  let from = '~'
  const take = (t) => {
    if (t == null || typeof t === 'number') return
    const day = String(t).slice(0, 10)
    const u = /^\d{4}-\d\d-\d\d$/.test(day) ? day : ''
    if (u < from) from = u
  }
  for (const d of Array.isArray(drawings) ? drawings : []) {
    if (!d || d.hidden || d.type === 'horizontal') continue
    for (const p of d.points || []) take(p?.time)
    take(d.rightBoundTime)
    if (d.calloutAnchorTime != null && !d.points?.length) take(typeof d.calloutAnchorTime === 'number' ? '?' : d.calloutAnchorTime)
  }
  return from
}

/** Stamp a create/update payload whose points carry numeric (intraday) times. */
export function stampTimeBase(obj) {
  if (!obj || !Array.isArray(obj.points) || obj.tb === 'unix') return obj
  return obj.points.some(p => typeof p?.time === 'number') ? { ...obj, tb: 'unix' } : obj
}

/** A stored (raw unix) point time → the time LWC's series is keyed by (strings pass through). */
export function pointChartTime(t) {
  return typeof t === 'number' && Number.isFinite(t) ? toChartTime(t) : t
}
