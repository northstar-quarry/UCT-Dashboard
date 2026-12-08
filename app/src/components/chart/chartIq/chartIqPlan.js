// app/src/components/chart/chartIq/chartIqPlan.js — Chart IQ v6 payload -> what to draw (pure; no DOM, no chart).
//
// GET /api/chart-iq/{sym} answers the v6 engine's read of a DAILY chart (api/services/chart_iq/v6, contract.py). The engine
// owns WHAT is drawn: the marks of six areas, each ranked (`priority`), labelled from a closed vocabulary, with its hover
// words and `yields_to`. This file owns HOW MANY and WHICH TEXT: it applies the payload's `budget` (per area, then the
// global cap), resolves `yields_to` against the areas that are switched on, and decides which marks carry text (one label
// per bar, one turn one label, no at-mark text over the last 5 bars). The overlay owns pixels only.
//
// BUILD-PLAN rules implemented here: C3 (yields_to), C5 (label priority, one label per bar, one turn one label), C6 (edge
// and gutter zones), C7 (the tag column is S/R + pivot only), C8 (budget and the global drop order), weekly (horizontals
// only), log scale (trend hidden). Colours come from chartIqStyle.json (C11), the one style authority, equal to the
// engine's common.STYLE.
//
// Dates are 'YYYY-MM-DD' (the daily series' own key). `clip` holds a date inside the loaded bars: before the first bar ->
// the first bar, after the last -> the last; on a weekly chart a date maps to the week bar that holds it.
import STYLE from './chartIqStyle.json'

export { STYLE }

/** The six switches, in the owner's words, with the plan's defaults (S/R, trend, patterns, gaps on). */
export const AREAS = Object.freeze([
  { id: 'sr', label: 'Support & resistance', on: true },
  { id: 'trend', label: 'Trendlines & channels', on: true },
  { id: 'pattern', label: 'Patterns & setups', on: true },
  { id: 'candle', label: 'Candlesticks', on: false },
  { id: 'cycle', label: 'Cycle', on: false },
  { id: 'gap', label: 'Gaps', on: true },
])
const AREA_IDS = AREAS.map((a) => a.id)

/** The timeframes Chart IQ reads. The engine reads DAILY bars; a weekly chart shows the daily read's price levels. */
export const CHART_IQ_TFS = Object.freeze(['D', 'W'])

/** The payload carries its own budget (contract.py); this is only the fallback for a payload without one. */
export const BUDGET = Object.freeze({
  desktop: { sr: 4, trend: 2, pattern: 3, candle: 4, cycle: 6, gap: 3, global: 12 },
  phone: { sr: 2, trend: 1, pattern: 2, candle: 1, cycle: 2, gap: 2, global: 7 },
})

export const EDGE_BARS = 5        // C6: no at-mark text over the last 5 bars
export const GUTTER_BARS = 8      // C6: a gap this recent is labelled in the right gutter
export const TURN_BARS = 3        // C5: a candle and a cycle mark on one side within 3 bars are one turn
export const HORIZONTAL = Object.freeze(['level', 'band', 'pivot'])
// C5 label priority: pattern name > setup/EP > gap > trend > cycle > candle
export const LABEL_RANK = Object.freeze({ name: 0, setup: 1, gap: 2, trend: 3, cycle: 4, candle: 5 })

export function defaultAreas() {
  return Object.fromEntries(AREAS.map((a) => [a.id, a.on]))
}

// The switches persist (ui.md: "not reset on reload"). The plan's home for them is chart settings (`cs.chartIqAreas`,
// written by StockChart); until the host passes them, they are kept here under their own key.
export const AREAS_KEY = 'uct.chartIq.areas'

export function loadAreas() {
  const out = defaultAreas()
  try {
    const raw = JSON.parse(window.localStorage.getItem(AREAS_KEY) || 'null')
    if (raw && typeof raw === 'object') for (const id of AREA_IDS) if (typeof raw[id] === 'boolean') out[id] = raw[id]
  } catch { /* storage unavailable or a bad value: the defaults */ }
  return out
}

export function saveAreas(areas) {
  try {
    const keep = Object.fromEntries(AREA_IDS.map((id) => [id, !!(areas && areas[id])]))
    window.localStorage.setItem(AREAS_KEY, JSON.stringify(keep))
  } catch { /* storage unavailable: the switch simply does not stick */ }
}

/** The host's initial switch state (StockChart: `useState(defaultLayers)`): the saved switches, else the defaults. */
export function defaultLayers() {
  return loadAreas()
}

/** Price text, the engine's px(): 2 decimals at $1 and over, 4 under $1. */
export function px(p) {
  const n = Number(p)
  if (!Number.isFinite(n)) return ''
  return Math.abs(n) < 1 ? n.toFixed(4) : n.toFixed(2)
}

const fx = (n) => (typeof n === 'number' && Number.isFinite(n) ? n : null)

/** Colour, width, dash and opacity of one mark (C11). The only place a mark's look is decided. */
export function styleOf(m) {
  const a = m.area, t = m.type
  if (a === 'sr') {
    const s = m.role === 'resistance' ? STYLE.resistance : STYLE.support
    return { color: s.color, width: s.width, opacity: s.opacity, fill: s.band_fill, dash: null }
  }
  if (a === 'pattern' && t === 'pivot') return { color: STYLE.pivot.color, width: STYLE.pivot.width, opacity: 0.95, dash: STYLE.pivot.dash }
  if (a === 'pattern' && t === 'marker') return { color: STYLE.setup.color, width: 1, opacity: 1, dash: null, glyph: 'up' }
  if (a === 'pattern') {
    const unnamed = /^Base\b/.test(m.label || '')
    return { color: STYLE.pattern.color, width: STYLE.pattern.width, opacity: 0.95, dash: unnamed || m.dash ? STYLE.pattern.base_dash : null }
  }
  if (a === 'trend') {
    const broken = m.status === 'broken' || m.dash === true
    return { color: STYLE.trend.color, width: STYLE.trend.width, opacity: broken ? STYLE.trend.broken_opacity : 0.9,
      dash: broken ? STYLE.trend.broken_dash : null, fill: STYLE.trend.channel_fill }
  }
  if (a === 'candle') {
    const bear = m.role === 'bear' || (m.role !== 'bull' && m.at === 'high')
    const s = bear ? STYLE.candle_bear : STYLE.candle_bull
    const now = !!(m.detail && m.detail.now) || m.status === 'pending'
    return { color: s.color, width: 1, opacity: 1, dash: null, glyph: bear ? 'down' : 'up',
      outline: now ? STYLE.candle_now.outline : null, outlineWidth: STYLE.candle_now.outline_width }
  }
  if (a === 'cycle') {
    return { color: STYLE.cycle.color, width: 1, opacity: 1, dash: null, glyph: m.at === 'high' ? 'arrow-down' : 'arrow-up' }
  }
  // gap
  return { color: STYLE.gap.color, width: 1, opacity: STYLE.gap.target_line_opacity, fill: STYLE.gap.fill, dash: null,
    minHeight: STYLE.gap.min_height_px }
}

const isWhole = (m) => m.area === 'pattern' && m.type === 'marker'   // C3: the EP marker hides whole behind its gap band
const isGeom = (m) => m.area === 'gap'                                // C4: a gap behind an S/R band keeps label + hover only

function lastClose(payload) {
  const b = Array.isArray(payload && payload.bars) ? payload.bars : []
  const c = b.length ? b[b.length - 1] : null
  return c && fx(c.c) != null ? c.c : null
}

/** The price a horizontal mark is measured and tagged at: a level's price; a band's own price, else its edge nearer the
 * close (support: the top, resistance: the bottom). */
export function nearPrice(m) {
  if (fx(m.price) != null && m.type !== 'band') return m.price
  if (m.type === 'band') {
    if (fx(m.price) != null) return m.price
    return m.role === 'resistance' ? m.lo : m.hi
  }
  return fx(m.price)
}

function distance(m, close) {
  const p = nearPrice(m)
  return p == null || close == null ? 0 : Math.abs(p - close)
}

/** One area's marks cut to its cap by priority (highest kept; ties keep the engine's order). Trend: 2 lines OR 1 channel. */
export function capArea(area, marks, cap) {
  const ranked = marks.map((m, i) => [m, i]).sort((a, b) => (b[0].priority ?? 0) - (a[0].priority ?? 0) || a[1] - b[1]).map((x) => x[0])
  if (area === 'trend') {
    if (ranked.length && ranked[0].type === 'channel') return ranked.slice(0, Math.min(1, cap))
    return ranked.filter((m) => m.type !== 'channel').slice(0, cap)
  }
  return ranked.slice(0, cap)
}

/** C8: over the global cap, drop oldest candle history -> oldest cycle -> farthest gap -> second trend line -> farthest S/R,
 * then the rest by lowest priority. The current pattern (its shape and pivot) and the nearest S/R per side are never
 * dropped. Returns the kept marks in their input order. */
export function globalCap(marks, cap, close) {
  if (marks.length <= cap) return marks
  const nearest = new Set()
  for (const role of ['support', 'resistance']) {
    const side = marks.filter((m) => m.area === 'sr' && m.role === role)
    if (side.length) nearest.add(side.reduce((a, b) => (distance(b, close) < distance(a, close) ? b : a)).id)
  }
  const protectedId = (m) => nearest.has(m.id) || (m.area === 'pattern' && m.type !== 'marker')
  const isNow = (m) => !!(m.detail && m.detail.now) || m.status === 'pending'
  const byDate = (a, b) => String(a.d0 || '').localeCompare(String(b.d0 || ''))
  const far = (a, b) => distance(b, close) - distance(a, close)
  const lowPri = (a, b) => (a.priority ?? 0) - (b.priority ?? 0)
  const trend = marks.filter((m) => m.area === 'trend').sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
  const queue = [
    ...marks.filter((m) => m.area === 'candle' && !isNow(m)).sort(byDate),
    ...marks.filter((m) => m.area === 'cycle').sort(byDate),
    ...marks.filter((m) => m.area === 'gap').sort(far),
    ...trend.slice(1).reverse(),
    ...marks.filter((m) => m.area === 'sr').sort(far),
  ]
  const queued = new Set(queue.map((m) => m.id))
  queue.push(...marks.filter((m) => !queued.has(m.id)).sort(lowPri))
  const drop = new Set()
  let n = marks.length
  for (const m of queue) {
    if (n <= cap) break
    if (protectedId(m) || drop.has(m.id)) continue
    drop.add(m.id); n -= 1
  }
  return marks.filter((m) => !drop.has(m.id))
}

function yieldsTo(m, visible) {
  return (m.yields_to || []).some((id) => id !== m.id && visible.has(id))
}

/** Which marks of a v6 payload are drawn, and how (budget, yields_to, weekly, log). Pure; no dates needed.
 * Returns [{ m, textHidden, geomHidden }] in area order. */
export function selectMarks(payload, areas = defaultAreas(), { weekly = false, phone = false, log = false } = {}) {
  const A = payload && payload.areas
  if (!A || typeof A !== 'object') return []
  const budget = (payload.budget && payload.budget[phone ? 'phone' : 'desktop']) || BUDGET[phone ? 'phone' : 'desktop']
  let chosen = []
  for (const area of AREA_IDS) {
    if (!(areas && areas[area])) continue
    let ms = (Array.isArray(A[area]) ? A[area] : []).filter((m) => m && typeof m === 'object' && m.id)
    if (weekly) ms = ms.filter((m) => HORIZONTAL.includes(m.type))
    if (log) ms = ms.filter((m) => m.area !== 'trend' && !(m.detail && m.detail.scale === 'linear'))
    const cap = budget[area] ?? BUDGET.desktop[area]
    chosen.push(...capArea(area, ms, cap))
  }
  // C3 first pass: an EP marker whose gap band is drawn is hidden whole, so it does not take a slot under the global cap
  let ids = new Set(chosen.map((m) => m.id))
  const whole = chosen.filter((m) => isWhole(m) && yieldsTo(m, ids))
  chosen = chosen.filter((m) => !whole.includes(m))
  const cap = budget.global ?? BUDGET.desktop.global
  chosen = globalCap(chosen, cap, lastClose(payload))
  ids = new Set(chosen.map((m) => m.id))
  // a winner the global cap dropped hands its hidden EP back (room permitting)
  for (const m of whole) {
    if (!yieldsTo(m, ids) && chosen.length < cap) { chosen.push(m); ids.add(m.id) }
  }
  const order = new Map(AREA_IDS.map((a, i) => [a, i]))
  chosen.sort((a, b) => order.get(a.area) - order.get(b.area))
  return chosen.map((m) => {
    const y = yieldsTo(m, ids)
    return { m, textHidden: y && !isGeom(m), geomHidden: y && isGeom(m) }
  })
}

/** The ids of the marks drawn right now (the feedback cites them so a "No" can name the marks). */
export function visibleIds(payload, areas, opts) {
  return selectMarks(payload, areas, opts).map((x) => x.m.id)
}

/** The one-line read (C12): the engine's read_line; on a weekly chart it says it is the daily read. */
export function readLine(payload, { weekly = false } = {}) {
  if (!payload) return ''
  const r = String(payload.read_line || payload.notice || (payload.trend_state && payload.trend_state.label) || '')
  return r && weekly ? `${r} · daily read` : r
}

/** Bar-level label rules (C5, C6) over the selected marks: which marks carry text and where it is anchored.
 * `barIndex(d)` answers a date's bar index; `n` is the number of bars. */
export function planLabels(sel, barIndex, n, { phone = false } = {}) {
  const want = []
  for (const { m, textHidden } of sel) {
    if (m.tag || !m.label || textHidden) continue
    let rank = null, d = null, p = null, side = 'above', align = 'middle'
    if (m.area === 'pattern' && ['box', 'bowl', 'w'].includes(m.type) && Array.isArray(m.pts) && m.pts.length) {
      rank = LABEL_RANK.name; d = m.pts[0].d; p = Math.max(...m.pts.map((q) => q.p)); side = 'above'; align = 'start'
    } else if (m.area === 'pattern' && m.type === 'marker') {
      rank = LABEL_RANK.setup; d = m.d0; side = m.at === 'high' ? 'above' : 'below'
    } else if (m.area === 'gap') {
      rank = LABEL_RANK.gap; d = m.d0; align = 'start'
      side = m.role === 'resistance' ? 'above' : 'below'; p = side === 'above' ? m.hi : m.lo
    } else if (m.area === 'trend' && Array.isArray(m.pts) && m.pts.length) {
      rank = LABEL_RANK.trend; d = m.pts[0].d; p = m.pts[0].p; align = 'start'
      side = m.role === 'resistance' ? 'above' : 'below'
    } else if (m.area === 'cycle') {
      rank = LABEL_RANK.cycle; d = m.d0; side = m.at === 'high' ? 'above' : 'below'
    } else if (m.area === 'candle') {
      rank = LABEL_RANK.candle; d = m.d0; side = m.at === 'high' ? 'above' : 'below'
    }
    if (rank == null || d == null) continue
    if (phone && rank !== LABEL_RANK.name) continue           // ui.md: on a phone only the pattern name is written
    const k = barIndex(d)
    if (k == null) continue
    want.push({ id: m.id, area: m.area, text: m.label, d, k, p, side, align, rank, priority: m.priority ?? 0 })
  }
  want.sort((a, b) => a.rank - b.rank || b.priority - a.priority)
  const cycles = sel.filter((x) => x.m.area === 'cycle').map((x) => ({ k: barIndex(x.m.d0), side: x.m.at === 'high' ? 'above' : 'below' }))
  const used = new Set()
  const out = []
  for (const l of want) {
    // C5 one turn, one label: a candle with a cycle mark on its side within 3 bars gives the text to the cycle
    if (l.area === 'candle' && cycles.some((c) => c.k != null && c.side === l.side && Math.abs(c.k - l.k) <= TURN_BARS)) continue
    const gutter = l.area === 'gap' && l.k >= n - GUTTER_BARS
    if (!gutter) {
      if (used.has(l.k)) continue                             // C5 one label per bar
      used.add(l.k)
    }
    const zone = gutter ? 'gutter' : l.k >= n - EDGE_BARS ? 'edge' : 'normal'
    out.push({ ...l, zone })
  }
  return out
}

/** Everything the overlay draws for a v6 payload on the loaded bars, after the budget and the label rules.
 * Returns { bands, shapes, lines, markers, tags, labels, series, ids, read, lastT, edgeT, n }. */
export function buildMarks(payload, barTimes, areas = defaultAreas(), { weekly = false, phone = false, log = false } = {}) {
  const out = { bands: [], shapes: [], lines: [], markers: [], tags: [], labels: [], series: [], ids: [], read: '', lastT: null, edgeT: null, n: 0 }
  if (!payload || !Array.isArray(barTimes) || !barTimes.length) return out
  const first = barTimes[0]
  const last = barTimes[barTimes.length - 1]
  const idx = new Map(barTimes.map((t, k) => [t, k]))
  const clip = (d) => {
    if (typeof d !== 'string') return null
    if (d < first) return first
    if (d > last) return last
    if (idx.has(d)) return d
    let lo = 0, hi = barTimes.length - 1
    if (weekly) {                                         // a weekly bar carries its week's LAST day: the bar on or after d
      while (lo < hi) { const mid = (lo + hi) >> 1; if (barTimes[mid] >= d) hi = mid; else lo = mid + 1 }
      return barTimes[lo]
    }
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (barTimes[mid] <= d) lo = mid; else hi = mid - 1 }   // last bar on or before d
    return barTimes[lo]
  }
  const barIndex = (d) => { const c = clip(d); return c == null ? null : idx.get(c) }
  const pts = (list) => (Array.isArray(list) ? list.filter((q) => q && fx(q.p) != null && typeof q.d === 'string').map((q) => ({ t: clip(q.d), p: q.p })) : [])
  out.read = readLine(payload, { weekly })
  out.lastT = last
  out.n = barTimes.length
  out.edgeT = barTimes[Math.max(0, barTimes.length - EDGE_BARS)]

  const sel = selectMarks(payload, areas, { weekly, phone, log })
  out.ids = sel.map((x) => x.m.id)
  for (const { m, geomHidden } of sel) {
    const st = styleOf(m)
    const hover = { title: (m.hover && m.hover.title) || m.label || '', text: (m.hover && m.hover.text) || '' }
    const base = { id: m.id, area: m.area, role: m.role, color: st.color, width: st.width, opacity: st.opacity, dash: st.dash, hover }
    if (m.type === 'band') {
      const lo = fx(m.lo), hi = fx(m.hi)
      if (lo == null || hi == null) continue
      out.bands.push({ ...base, kind: m.area === 'gap' ? 'gap' : 'zone', t0: clip(m.d_fill || m.d0), tLine: clip(m.d0),
        t1: m.d1 ? clip(m.d1) : null, lo, hi, price: nearPrice(m), fill: st.fill, minHeight: st.minHeight || 0,
        target: m.area === 'gap' ? fx(m.detail && m.detail.fill_target) : null, geomHidden: !!geomHidden })
    } else if (m.type === 'level' || m.type === 'pivot') {
      if (fx(m.price) == null) continue
      out.lines.push({ ...base, kind: m.type === 'pivot' ? 'pivot' : 'level', t0: clip(m.d0), price: m.price, t1: m.d1 ? clip(m.d1) : null })
    } else if (m.type === 'line' || m.type === 'channel') {
      const a = pts(m.pts)
      if (a.length < 2) continue
      const b = m.type === 'channel' ? pts(m.pts2) : []
      out.lines.push({ ...base, kind: m.type, pts: a, pts2: b.length >= 2 ? b : null, fill: m.type === 'channel' ? st.fill : 0,
        end: m.ext_to ? clip(m.ext_to) : m.d1 ? clip(m.d1) : null, extend: !m.ext_to && !m.d1 })
    } else if (m.type === 'box' || m.type === 'bowl' || m.type === 'w') {
      const a = pts(m.pts)
      if (a.length < 2) continue
      out.shapes.push({ ...base, kind: m.type, pts: a })
    } else if (m.type === 'marker') {
      const t = clip(m.d0)
      if (t == null || !idx.has(m.d0)) continue               // a day marker off the loaded bars is not drawn
      out.markers.push({ ...base, kind: m.area, t, at: m.at === 'high' ? 'high' : 'low', glyph: st.glyph,
        outline: st.outline || null, outlineWidth: st.outlineWidth || 0 })
    }
    if (m.tag && (m.type === 'level' || m.type === 'band' || m.type === 'pivot')) {
      const p = nearPrice(m)
      if (p != null) out.tags.push({ id: m.id, price: p, text: phone ? px(p) : m.label, full: m.label, color: st.color, role: m.role, hover })
    }
  }
  out.labels = planLabels(sel, barIndex, barTimes.length, { phone })
    .map((l) => ({ ...l, t: barTimes[l.k], color: styleOf(sel.find((x) => x.m.id === l.id).m).color }))
  // the EMAs belong to the Cycle switch (D1), daily only; they are aligned to the payload's window
  if (areas && areas.cycle && !weekly && payload.series) {
    const bars = Array.isArray(payload.bars) ? payload.bars : []
    for (const key of ['ema10', 'ema20']) {
      const vals = Array.isArray(payload.series[key]) ? payload.series[key] : []
      if (!vals.length) continue
      const dates = bars.length >= vals.length ? bars.slice(bars.length - vals.length).map((b) => b.t) : null
      if (!dates) continue
      const line = []
      vals.forEach((v, i) => { if (fx(v) != null && idx.has(dates[i])) line.push({ t: dates[i], v }) })
      if (line.length > 1) out.series.push({ key, pts: line, color: STYLE[key].color, width: STYLE[key].width, opacity: STYLE[key].opacity })
    }
  }
  return out
}

/** StockChart's call (`buildPlan(data, times, layers, { weekly })`): the desktop marks, plus `variant({ phone, log })` for the
 * overlay, which knows the chart's width and price-scale mode. A payload that is not v6 (the admin's old-engine compare)
 * draws nothing: there is no adapter (D9). */
export function buildPlan(payload, barTimes, layers = defaultAreas(), { weekly = false } = {}) {
  const cache = new Map()
  const variant = ({ phone = false, log = false } = {}) => {
    const key = `${phone ? 1 : 0}${log ? 1 : 0}`
    if (!cache.has(key)) cache.set(key, buildMarks(payload && payload.areas ? payload : null, barTimes, layers, { weekly, phone, log }))
    return cache.get(key)
  }
  return { ...variant({}), weekly, variant }
}

/** Kept for the host: the weekly rule (horizontals only) is applied inside buildPlan, so this returns the plan as it is. */
export function levelsOnly(plan) {
  return plan
}
