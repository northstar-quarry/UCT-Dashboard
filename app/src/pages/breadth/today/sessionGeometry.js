/**
 * The Today tab's pure pieces — the session canvas geometry and the number
 * formatting the masthead, the hero and the tape share. Framework-free so the
 * geometry is testable without rendering, and so `DailyOverview.jsx` stays a
 * module that exports only components (fast refresh).
 *
 * 🔴 THE LINE AND THE FILL ARE ONE LIST OF POINTS.
 *
 * Reported on live: the session line stopped about an hour before "now" while
 * the shaded area ran on to the tip. The two paths were already built from the
 * same samples — the line was cut short by how it was DRAWN, not by its data.
 * It carried `pathLength="1"` + `stroke-dasharray: 1` for a draw-in animation,
 * together with `vector-effect: non-scaling-stroke` inside a
 * `preserveAspectRatio="none"` viewBox. With a non-scaling stroke the browser
 * lays the dash out in SCREEN pixels, while `pathLength` normalised it against
 * the path's USER-space length. Whenever the canvas is drawn wider than the
 * 1000-unit viewBox (any desktop width over 1000px) the screen path is longer
 * than one "dash", so the visible stroke ended at roughly
 * viewBox-width / canvas-width of the way along — the rest fell in the gap.
 * The fill has no dash, so it reached the tip.
 *
 * The fix: no dash on the line at all. The draw-in is a clip-path reveal on
 * the whole canvas (line and fill together), and both paths come out of
 * `pathsFor(points)` below, so they cannot end in different places.
 */
import { formatNumber } from '../../../lib/presentation/presentationPrimitives'

// The seven metrics the intraday store records (breadth_intraday.PATH_METRICS).
// Labels here, formatting/color from the monitor's own column defs so this
// page never becomes a second authority over a threshold.
export const HERO_METRICS = [
  { key: 'pct_above_50sma', label: '% Above 50-Day', pct: true },
  { key: 'breadth_score', label: 'Health' },
  { key: 'pct_above_20sma', label: '% Above 20-Day', pct: true },
  { key: 'up_4pct_today', label: 'Up 4%' },
  { key: 'down_4pct_today', label: 'Dn 4%', bear: true },
  { key: 'new_52w_highs', label: 'New 52w Highs' },
  { key: 'adv_decline', label: 'Adv − Dec' },
]

export const TILE_KEYS = [
  'up_4pct_today', 'down_4pct_today', 'new_52w_highs', 'new_52w_lows',
  'pct_above_20sma', 'pct_above_50sma', 'pct_above_200sma',
  'ratio_5day', 'ratio_10day', 'mcclellan_osc',
]
// A rise in these is deterioration — deltas and mini paths must not read green.
export const BEAR_KEYS = new Set(['down_4pct_today', 'new_52w_lows'])

// CSS custom-property values (the hero paints them through `--hero-hue` in CSS), so they
// are the theme's own tokens and follow a theme switch.
// The caution step reads in the theme's muted text, not gold (UCT Signature: gold is the current item only).
export const TONE_HUE = { gain: 'var(--br-up, var(--gain))', loss: 'var(--br-down, var(--loss))', gold: 'var(--text-muted)' }

export function tierTone(tier) {
  if (!tier) return null
  if (tier.startsWith('g')) return 'gain'
  if (tier.startsWith('r')) return 'loss'
  if (tier === 'a') return 'gold'
  return null
}

export function toneOf(col, row, val) {
  if (!col) return null
  if (col.rowColorFn && row) return tierTone(col.rowColorFn(row))
  if (col.colorFn && val != null) return tierTone(col.colorFn(val))
  return null
}

export function fmtVal(col, v) {
  if (col?.fmt) return col.fmt(v)
  if (v === null || v === undefined) return '—'
  const n = Number(v)
  if (!Number.isFinite(n)) return String(v)
  return Number.isInteger(n) ? formatNumber(n) : formatNumber(n, { decimals: 1, grouping: false })
}

export function fmtDelta(d) {
  if (d == null || !Number.isFinite(d)) return null
  const a = Math.abs(d)
  const body = a >= 10 ? String(Math.round(a))
    : a >= 1 ? formatNumber(a, { decimals: 1, grouping: false }).replace(/\.0$/, '')
    : formatNumber(a, { decimals: 2, grouping: false }).replace(/0$/, '').replace(/\.$/, '')
  return `${d > 0 ? '+' : d < 0 ? '-' : ''}${body}`
}

export function dateText(iso) {
  if (!iso) return ''
  // Noon anchors the label to the typed day regardless of the viewer's zone.
  const d = new Date(`${iso}T12:00:00`)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
    .replace(',', ' ·')
}

const ET = 'America/New_York'
export function etMinutes(epoch) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: ET, hour: 'numeric', minute: 'numeric', hour12: false,
  }).formatToParts(new Date(epoch * 1000))
  const h = +(parts.find(p => p.type === 'hour')?.value ?? 0) % 24
  const m = +(parts.find(p => p.type === 'minute')?.value ?? 0)
  return h * 60 + m
}

/** The line and its fill, from ONE list of [x, y] canvas points. */
export function pathsFor(points) {
  if (!points?.length) return { d: '', area: '' }
  const d = points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('')
  const first = points[0], last = points[points.length - 1]
  return { d, area: `${d}L${last[0].toFixed(1)},200L${first[0].toFixed(1)},200Z` }
}

// Geometry for the hero canvas, in a fixed 1000×200 viewBox. The x-domain is
// the WHOLE session (9:30–4:00 ET), not just the sampled span, so a live
// morning reads as a line with the day still ahead of it. The axis always ends
// at 4:00 PM: samples recorded after the close fold into one closing point, so
// an evening view is not 40% flat line.
export function buildSession(series, openVal) {
  const raw = (series ?? []).filter(p => Number.isFinite(Number(p?.[1])) && Number.isFinite(Number(p?.[0])))
  if (raw.length < 2) return null
  const first = raw[0][0]
  const mins = etMinutes(first)
  const openEpoch = mins > 570 ? first - (mins - 570) * 60 : first
  const lastRaw = raw[raw.length - 1]
  let closeEpoch = openEpoch + 390 * 60
  let pts = raw.filter(p => p[0] < closeEpoch)
  if (lastRaw[0] >= closeEpoch) pts.push([closeEpoch, lastRaw[1]])
  // Nothing inside the session (a feed that started after the close): draw what there is.
  if (pts.length < 2) { pts = raw; closeEpoch = Math.max(closeEpoch, lastRaw[0]) }
  const vals = pts.map(p => Number(p[1]))
  const base = openVal != null ? [...vals, Number(openVal)] : vals
  let lo = Math.min(...base), hi = Math.max(...base)
  if (hi === lo) { hi += 1; lo -= 1 }
  const pad = (hi - lo) * 0.12
  hi += pad; lo -= pad
  const X = e => ((e - openEpoch) / (closeEpoch - openEpoch)) * 1000
  const Y = v => 200 - ((v - lo) / (hi - lo)) * 200
  const points = pts.map(p => [X(p[0]), Y(Number(p[1]))])
  const { d, area } = pathsFor(points)
  let hiPt = pts[0], loPt = pts[0]
  for (const p of pts) {
    if (Number(p[1]) > Number(hiPt[1])) hiPt = p
    if (Number(p[1]) < Number(loPt[1])) loPt = p
  }
  const hours = []
  for (let e = Math.ceil(openEpoch / 3600) * 3600; e < closeEpoch; e += 3600) {
    const hm = etMinutes(e)
    if (hm % 60 !== 0) continue
    const h = hm / 60
    hours.push({ x: X(e), label: h > 12 ? `${h - 12}p` : h === 12 ? '12p' : `${h}a` })
  }
  const tip = points[points.length - 1]
  return {
    d, area, hours, points,
    open: openVal != null ? { v: Number(openVal), y: Y(Number(openVal)) } : null,
    tip: { x: tip[0], y: tip[1] },
    hi: { v: Number(hiPt[1]), x: X(hiPt[0]) },
    lo: { v: Number(loPt[1]), x: X(loPt[0]) },
    now: Number(pts[pts.length - 1][1]),
    openV: openVal != null ? Number(openVal) : Number(pts[0][1]),
  }
}

// The quiet fallback: the last 30 stored sessions of Health, x by index.
export function buildTrend(rows) {
  const vals = rows.map(r => r.breadth_score).filter(v => v != null).map(Number)
  if (vals.length < 2) return null
  let lo = Math.min(...vals), hi = Math.max(...vals)
  if (hi === lo) { hi += 1; lo -= 1 }
  const pad = (hi - lo) * 0.12
  hi += pad; lo -= pad
  const X = i => (i / (vals.length - 1)) * 1000
  const Y = v => 200 - ((v - lo) / (hi - lo)) * 200
  const points = vals.map((v, i) => [X(i), Y(v)])
  const { d, area } = pathsFor(points)
  return {
    d, area, hours: [], open: null, points,
    tip: { x: 1000, y: Y(vals[vals.length - 1]) },
    hi: null, lo: null, now: vals[vals.length - 1], openV: vals[0],
  }
}
