// app/src/components/chart/chartIq/chartIqMarkAlert.js — the pure half of the click-to-pin mark card (roadmap item 8, price
// alerts from a mark; item 9, per-mark "This is wrong"). The card (ChartIqMarkCard.jsx) renders what these return.
//
// ⛔ AN ALERT FROM A MARK GOES THROUGH THE DRAWING-ALERT PATH, NOT A SECOND ONE. A mark is turned into the drawing it looks like
// (a horizontal for a level / pivot / band edge, a two-point trendline for a trend line) and `anchorsForDrawing` derives the
// geometry, exactly as StockChart's handleSetDrawingAlert does for a hand-drawn line. Then the same POST /api/watchlist-alerts.
// ⛔ THE GEOMETRY IS FROZEN AT CREATION: the body carries NO `drawing_id`, so the alert is the unbound kind (a fixed level or a
// fixed sloped line). A nightly refit that moves or drops the mark can never move the alert (ROADMAP section 4: never key an
// alert on a mark id a refit can move).
import { anchorsForDrawing, toUtcSec } from '../drawingAlertAnchors'
import { px } from './chartIqPlan'

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const fin = (n) => typeof n === 'number' && Number.isFinite(n)

/** "2026-09-03" -> "Sep 3". Pure string work. */
export function shortDay(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || ''))
  return m ? `${MON[Number(m[2]) - 1] || m[2]} ${Number(m[3])}` : ''
}

/** Which overlay group a plan element is in: 'line' (levels, pivots, trend lines, channels), 'band' (S/R zones, gaps),
 *  'shape' (pattern drawings), 'marker' (glyphs), 'ribbon' (the cycle strip). */
export function findMark(plan, id) {
  if (!plan || id == null) return null
  for (const [group, list] of [['line', plan.lines], ['band', plan.bands], ['shape', plan.shapes], ['marker', plan.markers],
    ['ribbon', plan.ribbon]]) {
    const m = (list || []).find((x) => x && x.id === id)
    if (m) return { group, m }
  }
  return null
}

const GAP_WORDS = { untagged: 'not yet tested', tagged_up: 'tested and held', tagged_down: 'tested and held from below',
  today_up: 'opened today', today_down: 'opened today' }

/** The mark's numbers, as [{ k, v }] rows. Facts the chart already draws; no odds, no scores. */
export function markFacts(ref) {
  if (!ref) return []
  const { group, m } = ref
  const rows = []
  if (group === 'line' && (m.kind === 'level' || m.kind === 'pivot')) {
    rows.push({ k: 'Price', v: px(m.price) })
    if (m.kind === 'pivot' && Array.isArray(m.buyZone) && fin(m.buyZone[1])) rows.push({ k: 'Buy zone', v: `${px(m.buyZone[0])}-${px(m.buyZone[1])}` })
    if (Array.isArray(m.dots) && m.dots.length) rows.push({ k: 'Tests', v: String(m.dots.length) })
    if (m.kind === 'level' && fin(m.lastAgo)) rows.push({ k: 'Last touch', v: agoWords(m.lastAgo) })
  } else if (group === 'line') {
    const pts = m.pts || []
    const a = pts[0], b = pts[pts.length - 1]
    if (a && b) {
      rows.push({ k: 'From', v: `${px(a.p)} (${shortDay(a.t)})` })
      rows.push({ k: 'To', v: `${px(b.p)} (${shortDay(b.t)})` })
    }
    if (Array.isArray(m.touches) && m.touches.length) rows.push({ k: 'Touches', v: String(m.touches.length) })
    if (m.broken) rows.push({ k: 'Status', v: 'broken' })
  } else if (group === 'band') {
    rows.push({ k: m.kind === 'gap' ? 'Gap' : 'Zone', v: `${px(m.lo)}-${px(m.hi)}` })
    if (m.kind === 'gap') {
      if (m.t0) rows.push({ k: 'Gap day', v: shortDay(m.t0) })
      if (GAP_WORDS[m.state]) rows.push({ k: 'State', v: GAP_WORDS[m.state] })
    } else if (Array.isArray(m.dots) && m.dots.length) {
      rows.push({ k: 'Tests', v: String(m.dots.length) })
      if (fin(m.lastAgo)) rows.push({ k: 'Last touch', v: agoWords(m.lastAgo) })
    }
  } else if (group === 'marker' && m.t) {
    rows.push({ k: 'Day', v: shortDay(m.t) })
    if (!m.breakout) return rows
  } else if (group === 'ribbon' && m.t0) {
    rows.push({ k: 'Since', v: shortDay(m.t0) })
  }
  if (group === 'line' && m.kind === 'pivot' && m.pivotState && STATE_WORDS[m.pivotState.state]) {
    const ps = m.pivotState
    rows.push({ k: 'State', v: `${STATE_WORDS[ps.state]}${ps.since ? ` since ${shortDay(ps.since)}` : ''}` })
  }
  if (group === 'line' && m.kind === 'pivot' && m.life) {
    const v = lifeWords(m.life)
    if (v) rows.push({ k: 'Life', v })
  }
  return rows.concat(breakoutRows(m.breakout).filter((r) => !(group === 'marker' && r.k === 'Breakout day')))
}

/** r19 B2 item 9: "41 sessions ago" (S/R detail.last_ago). */
export function agoWords(n) {
  if (!fin(n) || n < 0) return ''
  return n === 0 ? 'today' : n === 1 ? '1 session ago' : `${Math.round(n)} sessions ago`
}

const LIFE = ['forming', 'actionable', 'triggered', 'working', 'extended', 'failed', 'expired']
/** r19 B2 item 8: a pivot's life (engine facts.life) as one dated line: "forming Oct 9 → triggered Dec 2 → working". */
export function lifeWords(life) {
  const path = life && Array.isArray(life.path) ? life.path.filter((s) => s && LIFE.includes(s.stage)) : []
  return path.map((s) => (s.d ? `${s.stage} ${shortDay(s.d)}` : s.stage)).join(' → ')
}

const STATE_WORDS = { active: 'active', extended: 'extended', failed: 'failed', 'broke out': 'broke out (downtrend)', forming: 'forming' }

/** r19 B1 item 1: the breakout day's facts as card rows (facts only: volume against the 50-day, where it closed, the gap,
 *  the RS line). An absent fact is left out, never shown as a dash. */
export function breakoutRows(b) {
  if (!b || typeof b !== 'object' || typeof b.d !== 'string') return []
  const rows = [{ k: 'Breakout day', v: shortDay(b.d) }]
  if (fin(b.vol_x)) rows.push({ k: 'Volume', v: `${b.vol_x.toFixed(1)}x the 50-day average` })
  if (fin(b.close_pos)) rows.push({ k: 'Close', v: `${Math.round(b.close_pos)}% of the day's range` })
  if (b.gapped_over === true && fin(b.gap_pct)) rows.push({ k: 'Gap', v: `opened over the pivot (${b.gap_pct > 0 ? '+' : ''}${b.gap_pct.toFixed(1)}%)` })
  if (b.rs_new_high === true) rows.push({ k: 'RS line', v: 'at a new high that day' })
  else if (b.rs_new_high === false) rows.push({ k: 'RS line', v: 'not at a new high that day' })
  return rows
}

const flat = (key, label, price) => (fin(price) ? { key, label, drawing: { type: 'horizontal', points: [{ price }] } } : null)

/** What "Set alert" can alert on for this mark: [{ key, label, drawing }]. ONLY S/R levels and zone edges, the pivot, gap
 *  edges and an unbroken, still-running trend line. A channel, a pattern drawing, a glyph or the ribbon gets none. */
export function alertTargets(ref) {
  if (!ref) return []
  const { group, m } = ref
  if (group === 'line' && m.kind === 'level') return [flat('level', `Set alert at ${px(m.price)}`, m.price)].filter(Boolean)
  if (group === 'line' && m.kind === 'pivot') return [flat('pivot', `Set alert at the pivot ${px(m.price)}`, m.price)].filter(Boolean)
  if (group === 'band' && (m.kind === 'zone' || m.kind === 'gap')) {
    if (!fin(m.lo) || !fin(m.hi)) return []
    if (Math.abs(m.hi - m.lo) < 1e-9) return [flat('edge', `Set alert at ${px(m.hi)}`, m.hi)]
    return [flat('top', `Set alert at the top ${px(m.hi)}`, m.hi), flat('bottom', `Set alert at the bottom ${px(m.lo)}`, m.lo)]
  }
  if (group === 'line' && m.kind === 'line' && m.area === 'trend' && !m.broken && !m.end) {
    const pts = (m.pts || []).filter((q) => q && typeof q.t === 'string' && fin(q.p))
    if (pts.length < 2) return []
    // the last two points: the segment the overlay extends into the projection (ChartIqOverlay rail())
    const a = pts[pts.length - 2], b = pts[pts.length - 1]
    if (a.t === b.t) return []
    return [{ key: 'trend', label: 'Set alert on this line',
      drawing: { type: 'trendline', points: [{ time: a.t, price: a.p }, { time: b.t, price: b.p }] } }]
  }
  return []
}

/** The level a target sits at on the last bar: the flat price, or the frozen line's value at that session. */
export function levelNow(geom, lastT) {
  if (!geom) return null
  if (geom.alert_type !== 'trendline') return fin(geom.target_price) ? geom.target_price : null
  const t = toUtcSec(lastT, 0)
  const { anchor_t1: t1, anchor_p1: p1, anchor_t2: t2, anchor_p2: p2 } = geom
  if (!fin(t) || t1 === t2) return p2
  return p1 + (p2 - p1) * (t - t1) / (t2 - t1)
}

/** The POST /api/watchlist-alerts body for a target, or null when its geometry cannot be derived. Direction: the side price
 *  must cross to reach the level from the last close (a level above fires on a cross above). No `drawing_id`: frozen. */
export function alertBody(target, { sym, tf = 'D', lastClose = null, lastT = null } = {}) {
  if (!target || !sym) return null
  const geom = anchorsForDrawing(target.drawing, { tf, etOffset: 0 })
  if (!geom) return null
  const lv = levelNow(geom, lastT)
  const direction = fin(lastClose) && fin(lv) && lastClose > lv ? 'below' : 'above'
  return { sym: String(sym).toUpperCase(), direction, ...geom }
}

export const WRONG_REASONS = Object.freeze([['level', 'Wrong level'], ['pattern', 'Not a pattern'], ['missing', 'Missing something']])
const NOTE_MAX = 2000

/** The POST /api/chart-iq/{sym}/feedback body for "This is wrong" on one mark.
 *  ⛔ The endpoint keeps ONE row per member, chart and day, and a post replaces it. So this never throws away what the member
 *  already said: their note is kept and the mark line is appended, and a "No" stays "No"; anything else becomes "Partly"
 *  (the read had a wrong mark in it). `mark_ids` names the mark that was wrong. */
export function wrongBody(markId, reason, source) {
  if (!source || !source.asof || !markId) return null
  const mine = source.mine || {}
  const label = (WRONG_REASONS.find(([k]) => k === reason) || [])[1]
  const line = `Wrong mark ${markId}${label ? `: ${label.toLowerCase()}` : ''}`
  const prior = String(mine.note || '').trim()
  const note = (prior && !prior.includes(line) ? `${prior}\n${line}` : prior || line).slice(-NOTE_MAX)
  return { asof: source.asof, vote: mine.vote === 'noise' ? 'noise' : 'partly', note, version: source.version || '', mark_ids: [String(markId)] }
}
