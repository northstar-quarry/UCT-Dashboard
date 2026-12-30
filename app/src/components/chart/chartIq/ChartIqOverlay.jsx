// app/src/components/chart/chartIq/ChartIqOverlay.jsx — draws Chart IQ marks (chartIqPlan.buildPlan) over a StockChart, in the
// v7 visual system (lab/chart_iq_rebuild/v7/VISUAL.md; owner 12/07: Deepvue/TradingView dark, crisp, quiet).
//
// Peer layer to PatternOverlay: two SVGs inside the StockChart wrapper, sized to the chart container, pointer-events off at
// the root so the chart pans and drawings work underneath. A mark opts back in only on a thin hit stroke (6 px) or its
// glyph, to show its hover card. Coordinates come from the chart itself (timeScale().timeToCoordinate /
// series.priceToCoordinate) and reproject on every scroll / zoom.
//
// Layers (VISUAL.md section 5): the ZONE layer (gap boxes, S/R band fills, the pivot's buy zone, base shading, channel fills)
// is drawn with `mix-blend-mode: screen`, so on the dark pane a zone only lifts the background and the candles keep their
// full colour: zones read as BEHIND the candles although the overlay sits over the chart canvas. The LINE layer above it:
// S/R levels and band edges with dots on each test, trendlines (solid between anchors, dotted projection, a break x),
// pattern drawings (v9: a base is a box, a flag / wedge / triangle its 2 rails, a cup an arc; never a zigzag), the gold pivot line, the cycle ribbon on the pane's
// floor, glyphs (candle triangles, cycle dots, setup / catalyst diamonds, gap-event words), the axis tags (S/R outlined,
// the pivot filled; pushed apart, never hidden; off-pane prices pinned ▲ / ▼, click to fit) and the labels (one greedy
// placer; a label that fits nowhere is dropped, its glyph and hover stay). No at-mark text over the last 10 bars (C6).
// The price-pane clip and the `py` off-pane rule (live site 2026-11-28: levels drawn in the VOLUME pane) are kept.
// v9 display round: a trend projection runs at most PROJ_MAX_BARS past the last bar and stops where it leaves the price
// pane; no label over the last EDGE_BARS (10) bars; a pattern chip never covers a candle; the chart opens on the plan's
// default frame (plan.viewBars, ~6 months) once per payload, and the whole loaded history stays pannable / zoomable.
// 12/08 (roadmap items 1, 2, 13): the plan's `view` (Focus | Full) is already applied by buildPlan; this layer adds, at the
// price pane's bottom-left, the now chip (plan.now) and the separate "The chart's levels" card (plan.plan, ChartIqPlanCard).
// 12/08 (roadmap items 8, 9): a click or a tap on any mark pins ChartIqMarkCard (why, numbers, "Set alert" through the
// drawing-alert path with the geometry frozen, "This is wrong"); hover keeps the small read-only card.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { STYLE, PROJ_MAX_BARS } from './chartIqPlan'
import { ChartIqPlanCard, ChartIqNowChip } from './ChartIqPlanCard'
import ChartIqMarkCard from './ChartIqMarkCard'
import { useLayerHand } from '../widgetChoices'
import { findMark } from './chartIqMarkAlert'
import { createScaleWatch } from '../priceScaleWatch.js'
import { LIGHT_THEME, chartIsLight, paneColor, relightPlan } from './chartIqLight'

const TH = STYLE.theme
const FONT = TH.label_px                      // 11
const TAG_FONT = TH.tag_px                    // 11
const HALO = TH.halo
const FAMILY = `${TH.font}, system-ui, sans-serif`
export const TAG_GAP = STYLE.tag.min_sep_px   // 18
const TAG_PAD = 8
const HIT = 6
const PHONE_W = 640
const LINE = FONT + 3
const dashOf = (d) => (Array.isArray(d) && d.length ? d.join(' ') : null)

// ---- text width (measured once per string, cached; jsdom has no canvas, so it falls back to an estimate) -----------
const widthCache = new Map()
let ctx2d
export function textWidth(text, size = FONT, weight = 400) {
  const key = `${size}|${weight}|${text}`
  if (widthCache.has(key)) return widthCache.get(key)
  let w = null
  try {
    const jsdom = typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent || '')
    if (!jsdom && typeof document !== 'undefined') {
      if (ctx2d === undefined) ctx2d = document.createElement('canvas').getContext('2d') || null
      if (ctx2d) { ctx2d.font = `${weight} ${size}px ${FAMILY}`; w = ctx2d.measureText(String(text)).width }
    }
  } catch { w = null }
  if (!(w > 0)) w = String(text).length * size * 0.6
  widthCache.set(key, w)
  return w
}

/** The tag column: tags sorted by price, placed top-down at least `gap` px apart, never hidden. A tag whose price is above
 * (below) the pane is pinned at the top (bottom) edge. Pure: [{ y }] (y = the raw coordinate, null = unplaceable) in,
 * [{ y, pinned: 'top'|'bottom'|null, moved }] out, in the input order. */
export function layoutTags(tags, paneH, { gap = TAG_GAP, pad = TAG_PAD } = {}) {
  const top = pad, bot = Math.max(pad, paneH - pad)
  const rows = tags.map((t, i) => {
    const raw = t.y
    const pinned = raw == null || raw < top ? 'top' : raw > bot ? 'bottom' : null
    const want = pinned === 'top' ? top : pinned === 'bottom' ? bot : raw
    return { i, want, y: want, pinned, price: t.price ?? 0 }
  })
  const order = [...rows].sort((a, b) => a.want - b.want || b.price - a.price)
  for (let k = 1; k < order.length; k += 1) order[k].y = Math.max(order[k].y, order[k - 1].y + gap)
  if (order.length && order[order.length - 1].y > bot) {                     // overflow at the bottom: push up from there
    order[order.length - 1].y = bot
    for (let k = order.length - 2; k >= 0; k -= 1) order[k].y = Math.min(order[k].y, order[k + 1].y - gap)
  }
  const out = new Array(tags.length)
  for (const r of rows) out[r.i] = { y: r.y, pinned: r.pinned, moved: Math.abs(r.y - r.want) > 0.5 }
  return out
}

const boxOf = (s, w) => {
  const x0 = s.anchor === 'end' ? s.x - w : s.anchor === 'middle' ? s.x - w / 2 : s.x
  return { x0, x1: x0 + w, y0: s.y - FONT, y1: s.y + 3 }
}
const hit = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1

/** Labels in priority order (the caller's order). Each tries its slots ({x, y, anchor}) in turn and takes the first that
 * sits inside the pane, clear of every placed label, every blocked rect (the last 10 bars, the tag column) and the label's
 * own `avoid` rects (a pattern chip: the candles). One that
 * fits nowhere is dropped (its mark and hover stay). `pad` widens a label (a chip's frame). Pure: [{ text, slots, pad }] in, [{ x, y, anchor, hidden }] out. */
export function layoutLabels(labels, width, height, { blocked = [], measure = textWidth } = {}) {
  const placed = []
  return labels.map((l) => {
    const w = measure(String(l.text || '')) + (l.pad || 0)
    for (const s of l.slots || []) {
      const b = boxOf(s, w)
      if (b.x0 < 0 || b.x1 > width || b.y0 < 0 || b.y1 > height) continue
      if (blocked.some((r) => hit(r, b)) || placed.some((p) => hit(p, b))) continue
      if ((l.avoid || []).some((r) => hit(r, { x0: b.x0 - 1, x1: b.x1 + 1, y0: b.y0 - 2, y1: b.y1 + 2 }))) continue
      placed.push(b)
      return { x: s.x, y: s.y, anchor: s.anchor, hidden: false }
    }
    return { x: 0, y: 0, anchor: 'start', hidden: true }
  })
}

/** A cup's arc through its left lip, bottom and right lip (pixel points): two quarter-ellipses (cubic Beziers, k = 0.552),
 * vertical at each lip and flat at the bottom. Never a polyline through the base's pivots. */
export function arcPath(L, M, R) {
  const k = 0.552
  return `M ${L.x} ${L.y} C ${L.x} ${L.y + (M.y - L.y) * k} ${M.x - (M.x - L.x) * k} ${M.y} ${M.x} ${M.y}` +
    ` C ${M.x + (R.x - M.x) * k} ${M.y} ${R.x} ${R.y + (M.y - R.y) * k} ${R.x} ${R.y}`
}

/** The x where a projection along `along` (price at x) leaves the price pane [0, paneH], searching from x0 to x1 in
 * pixel steps; x1 when it stays on the pane. */
export function clipToPane(x0, x1, along, toY, paneH, step = 2) {
  let out = x0
  for (let x = x0; x <= x1 + 1e-9; x += step) {
    const y = toY(along(Math.min(x, x1)))
    if (y == null || y < 0 || y > paneH) break
    out = Math.min(x, x1)
  }
  return out
}

/** The first frame (plan.viewBars sessions, plus a few empty bars on the right), applied ONCE per payload key so the
 * user's own pan / zoom is never taken back. Pure over the time scale's logical range API. */
export function frameRange(n, viewBars, rightPad = 3) {
  if (!(n > 0)) return null
  const bars = Math.max(1, Math.min(n, viewBars || n))
  return { from: n - bars - 0.5, to: n - 1 + rightPad }
}

function useDefaultFrame(chart, plan) {
  const done = useRef(null)
  const key = plan ? `${plan.lastT}|${plan.n}|${plan.viewBars}` : null
  useEffect(() => {
    if (!chart || !plan || !key || done.current === key) return
    const r = frameRange(plan.n, plan.viewBars)
    if (!r) return
    try {
      const ts = chart.timeScale()
      if (typeof ts.setVisibleLogicalRange === 'function') { ts.setVisibleLogicalRange(r); done.current = key }
    } catch { /* a chart that cannot frame keeps its own */ }
  }, [chart, plan, key])
}

/** A monotone cubic (Fritsch-Carlson) through points with ascending x, as an SVG path: the bowl never overshoots its
 * support envelope between points. */
export function monotonePath(P) {
  const n = P.length
  if (n < 2) return ''
  if (n === 2) return `M ${P[0].x} ${P[0].y} L ${P[1].x} ${P[1].y}`
  const dx = [], s = []
  for (let i = 0; i < n - 1; i += 1) { dx.push(P[i + 1].x - P[i].x || 1e-6); s.push((P[i + 1].y - P[i].y) / (dx[i])) }
  const m = [s[0]]
  for (let i = 1; i < n - 1; i += 1) m.push(s[i - 1] * s[i] <= 0 ? 0 : (s[i - 1] + s[i]) / 2)
  m.push(s[n - 2])
  for (let i = 0; i < n - 1; i += 1) {
    if (s[i] === 0) { m[i] = 0; m[i + 1] = 0; continue }
    const a = m[i] / s[i], b = m[i + 1] / s[i], h = a * a + b * b
    if (h > 9) { const t = 3 / Math.sqrt(h); m[i] = t * a * s[i]; m[i + 1] = t * b * s[i] }
  }
  let d = `M ${P[0].x} ${P[0].y}`
  for (let i = 0; i < n - 1; i += 1) {
    const h = dx[i] / 3
    d += ` C ${P[i].x + h} ${P[i].y + m[i] * h} ${P[i + 1].x - h} ${P[i + 1].y - m[i + 1] * h} ${P[i + 1].x} ${P[i + 1].y}`
  }
  return d
}

function useRedraw(chart, containerRef, series) {
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [, setTick] = useState(0)
  const bump = useCallback(() => setTick((t) => (t + 1) % 1_000_000), [])
  useEffect(() => {
    const el = containerRef?.current
    if (!chart || !el) return undefined
    const upd = () => setSize({ width: el.clientWidth, height: el.clientHeight })
    upd()
    const ro = new ResizeObserver(upd)
    ro.observe(el)
    const ts = chart.timeScale()
    ts.subscribeVisibleTimeRangeChange(bump)
    ts.subscribeVisibleLogicalRangeChange(bump)
    return () => {
      ro.disconnect()
      try { ts.unsubscribeVisibleTimeRangeChange(bump) } catch { /* chart gone */ }
      try { ts.unsubscribeVisibleLogicalRangeChange(bump) } catch { /* chart gone */ }
    }
  }, [chart, containerRef, bump])
  // …and when only the price scale moved: a mark stands at its price (`priceScaleWatch.js`)
  useEffect(() => {
    if (!chart || !series) return undefined
    const watch = createScaleWatch(() => { try { flushSync(bump) } catch { bump() } })
    watch.follow(series)
    return watch.stop
  }, [chart, series, bump])
  return [size, bump]
}

function isLogScale(series) {
  try { return series.priceScale().options().mode === 1 } catch { return false }   // PriceScaleMode.Logarithmic
}

/** Fit the price scale so `price` is on the pane (a pinned tag's click). */
function fitTo(series, price, paneH) {
  try {
    const a = series.coordinateToPrice(0), b = series.coordinateToPrice(paneH)
    if (a == null || b == null) return
    let hi = Math.max(a, b, price), lo = Math.min(a, b, price)
    const m = (hi - lo) * 0.06
    hi += m; lo -= m
    const ps = series.priceScale()
    if (typeof ps.setVisibleRange === 'function') ps.setVisibleRange({ from: lo, to: hi })
    else ps.applyOptions({ autoScale: false })
  } catch { /* a chart that cannot fit simply stays */ }
}

/** One glyph (VISUAL.md section 4): candle triangles (7 px; a pending / now candle hollow with a white ring), cycle dots
 * (hollow when undercut), setup / catalyst diamonds. */
function Glyph({ g, x, y, color, outline, outlineWidth, size = 7, r = 3, hollow = false, pane = TH.pane }) {
  const h = size / 2
  const fill = hollow ? pane : color
  const stroke = outline ? { stroke: outline, strokeWidth: outlineWidth || 1 } : hollow ? { stroke: color, strokeWidth: 1.2 } : {}
  if (g === 'down') return <path d={`M ${x} ${y + h} L ${x - h} ${y - h} L ${x + h} ${y - h} Z`} fill={fill} {...stroke} />
  if (g === 'up') return <path d={`M ${x} ${y - h} L ${x - h} ${y + h} L ${x + h} ${y + h} Z`} fill={fill} {...stroke} />
  if (g === 'diamond') return <path d={`M ${x} ${y - 4} L ${x + 4} ${y} L ${x} ${y + 4} L ${x - 4} ${y} Z`} fill={fill} {...stroke} />
  return <circle cx={x} cy={y} r={r} fill={fill} {...(hollow ? { stroke: color, strokeWidth: 1.2 } : {})} />
}

export function HoverCard({ hover, width }) {
  if (!hover) return null
  const left = Math.max(4, Math.min(hover.x + 12, width - 268))
  return (
    <div data-testid="chart-iq-hover" role="tooltip"
      style={{ position: 'absolute', left, top: hover.y + 12, width: 260, zIndex: 7, pointerEvents: 'none',
        background: TH.chip_bg, border: `1px solid ${TH.axis_line}`, borderRadius: 4,
        padding: '6px 8px', color: TH.text, fontSize: 12, fontFamily: FAMILY, lineHeight: 1.35, boxShadow: '0 4px 16px rgba(0,0,0,0.45)' }}>
      <div style={{ fontWeight: 600, color: hover.color || TH.text }}>{hover.title}</div>
      {hover.text ? <div style={{ overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>{hover.text}</div> : null}
    </div>
  )
}

const pathOf = (xy) => (xy.length ? `M ${xy.map((q) => `${q.x} ${q.y}`).join(' L ')}` : '')


// The plan dock sits at the foot of the price pane and grows upward. In a short pane (a multi-widget board) an opened
// plan card used to climb over the read line and the context strip at the top of the same chart. This measures the
// room between the dock's foot and the bottom of those two (found in the same chart, never another widget's) and
// returns it, so the card scrolls inside that room instead of covering them. null = not measured: no cap.
const TOP_STRIP_SEL = '[data-testid="chart-iq-panel"], [data-testid="chart-iq-under"], [data-testid="chart-iq-context"], '
  + '[data-testid="chart-iq-facts"]'
export function dockRoom(dockRect, stripRects, gap = 6) {
  if (!dockRect) return null
  const tops = (stripRects || []).filter((r) => r && r.height > 0 && r.bottom <= dockRect.bottom).map((r) => r.bottom)
  if (!tops.length) return null
  return Math.max(0, Math.floor(dockRect.bottom - Math.max(...tops) - gap))
}
function useDockRoom() {
  const ref = useRef(null)
  const [room, setRoom] = useState(null)
  const roomRef = useRef(null)
  roomRef.current = room
  const hostOf = (el) => {
    let host = el && el.parentElement
    while (host && !(host.querySelector && host.querySelector('[data-testid="chart-iq-panel"]'))) host = host.parentElement
    return host
  }
  const measure = (el, host) => {
    const strips = host ? [...host.querySelectorAll(TOP_STRIP_SEL)] : []
    const next = dockRoom(el.getBoundingClientRect(), strips.map((n) => n.getBoundingClientRect()))
    const cur = roomRef.current
    if (next !== cur && (next == null || cur == null || Math.abs(next - cur) > 1)) setRoom(next)
  }
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) { if (room !== null) setRoom(null); return }
    measure(el, hostOf(el))
  })
  // r19 B1 (the panel covered an open plan card): the read line, the context strip and the fact row arrive and change
  // height on their own renders (a payload landing, the switches closing), which never re-render this overlay. Watch them,
  // and re-measure only when the room actually changes (a same-value set is no render, so this cannot loop).
  useEffect(() => {
    const el = ref.current
    const host = hostOf(el)
    if (!el || !host || typeof ResizeObserver === 'undefined') return undefined
    let ro
    try {
      ro = new ResizeObserver(() => measure(el, host))
      for (const n of host.querySelectorAll(TOP_STRIP_SEL)) ro.observe(n)
      ro.observe(el)
    } catch { return undefined }
    return () => { try { ro.disconnect() } catch { /* gone */ } }
  })
  return [ref, room]
}

export default function ChartIqOverlay({ chart, series, containerRef, plan, candles, canvas = null }) {
  const [size, bump] = useRedraw(chart, containerRef, series)
  useDefaultFrame(chart, plan)
  const [hover, setHover] = useState(null)
  // the click-to-pin mark card: { id, x, y }; the mark itself is re-read from the current plan on every render, so a
  // refreshed payload (a vote saved, a switch flipped) keeps the card on its mark or closes it when the mark is gone
  const [pin, setPin] = useState(null)
  useLayerHand(!!pin, () => setPin(null))   // (it names a mark of the ticker shown: the layer a swap hides puts it down)
  const closePin = useCallback(() => setPin(null), [])
  const svgRef = useRef(null)
  const [dockRef, dockMax] = useDockRoom()
  // Phone (Lane Y5, plan P0 "Chart IQ behind one IQ chip"): the now line and "The chart's levels" card fold behind ONE
  // small IQ chip at the pane's foot, so the read never sits over the candles until the member asks for it. Not
  // remembered: every chart opens folded on a phone (the desktop dock is unchanged).
  const [phoneDockOpen, setPhoneDockOpen] = useState(false)
  const clipId = `ciq-pane-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  if (!chart || !series || !plan || !size.width) return null
  const W = size.width
  const phone = W <= PHONE_W
  const P0 = typeof plan.variant === 'function' ? plan.variant({ phone, log: isLogScale(series) }) : plan
  // a LIGHT chart background (chart settings): the palette's light twins, the light theme constants, the zones multiplied
  // instead of screened (chartIqLight.js). Dark, or unknown, is the default look.
  const light = chartIsLight(chart, canvas)
  const P = light ? relightPlan(P0) : P0
  const th = light ? { ...TH, ...LIGHT_THEME, pane: (canvas && canvas.top) || paneColor(chart) || LIGHT_THEME.pane } : TH
  const tx = (t) => { try { return t == null ? null : chart.timeScale().timeToCoordinate(t) } catch { return null } }
  const paneH = (() => {
    try { const pn = series.getPane && series.getPane(); const h = pn && pn.getHeight && pn.getHeight()
      return pn && pn.paneIndex && pn.paneIndex() === 0 && h > 0 ? h : size.height } catch { return size.height }
  })()
  const pyRaw = (p) => { try { return series.priceToCoordinate(p) } catch { return null } }
  const py = (p) => { const y = pyRaw(p); return y == null || y < 0 || y > paneH ? null : y }
  const plotRight = (() => { try { const w = chart.priceScale('right').width(); return w > 0 ? W - w : W - 60 } catch { return W - 60 } })()
  const lastX = tx(P.lastT)
  const spacing = (() => {
    try { const s = chart.timeScale().options().barSpacing; if (s > 0) return s } catch { /* default */ }
    return 6
  })()
  const half = spacing / 2
  const projX = (bars) => (lastX == null ? plotRight : Math.min(plotRight, lastX + Math.min(PROJ_MAX_BARS, bars) * spacing))
  const bar = new Map((candles || []).map((c) => [c.time, c]))
  const lastCandle = candles && candles.length ? candles[candles.length - 1] : null
  const lastClose = lastCandle && Number.isFinite(lastCandle.close) ? lastCandle.close : null
  const ribbonH = (P.ribbon && P.ribbon.length) ? P.ribbon[0].h : 0
  const floor = paneH - 2                                   // the ribbon's bottom; glyphs and labels stay above it

  const at = (e) => {
    const r = svgRef.current && svgRef.current.getBoundingClientRect ? svgRef.current.getBoundingClientRect() : { left: 0, top: 0 }
    return { x: (e && e.clientX != null ? e.clientX - r.left : 0), y: (e && e.clientY != null ? e.clientY - r.top : 0) }
  }
  const show = (h, e) => setHover({ ...h, ...at(e) })
  // mouse: hover shows the small card; a click (or a tap: touch has no hover) pins the mark card, the same click again closes it
  const hoverProps = (h, color, id) => {
    const card = color ? { ...h, color } : h
    return {
      'data-ciq-hit': id,
      onPointerEnter: (e) => { if (e.pointerType !== 'touch') show(card, e) },
      onPointerLeave: (e) => { if (e.pointerType !== 'touch') setHover(null) },
      onClick: (e) => {
        setHover(null)
        if (pin && pin.id === id) { setPin(null); return }
        setPin({ id, ...at(e) })
      },
      style: { cursor: 'pointer' },
    }
  }
  const clip = `url(#${clipId})`
  const clipZ = `url(#${clipId}-z)`

  // ---- bands: Deepvue gap boxes (four sides, from the gap bar) and S/R zones (fill + top/bottom edges) -------------------
  const bands = P.bands.map((b) => {
    const yHi = pyRaw(b.hi), yLo = pyRaw(b.lo)
    if (yHi == null || yLo == null) return null
    if ((yHi < 0 && yLo < 0) || (yHi > paneH && yLo > paneH)) return null
    const xs = tx(b.t0)
    const x1 = b.t1 ? tx(b.t1) + (b.halfBar ? half : 0) : plotRight
    if (xs == null || x1 == null) return null
    const x0 = b.halfBar ? xs - half : xs
    const y = Math.min(yHi, yLo), h = Math.abs(yLo - yHi)
    const thin = b.kind === 'gap' && (b.sliver || h < 1.5)
    const dots = (b.dots || []).map((q) => ({ x: tx(q.t), y: py(q.p) })).filter((q) => q.x != null && q.y != null)
    let ev = null
    if (b.event) {
      const c = bar.get(b.event.t), x = tx(b.event.t)
      const yb = c ? py(b.event.at === 'low' ? c.low : c.high) : null
      if (x != null && yb != null) ev = { ...b.event, x, y: yb + (b.event.at === 'low' ? 9 : -9) }
    }
    return { b, x0, x1, y, h, thin, dots, ev }
  })
  // ---- pattern shapes (Deepvue base drawing) ---------------------------------------------------------------------------
  const shapes = P.shapes.map((s) => {
    const paths = (s.paths || []).map((path) => path.map((q) => ({ x: tx(q.t), y: pyRaw(q.p) })).filter((q) => q.x != null && q.y != null))
      .filter((xy) => xy.length >= 2)
    let arc = null
    if (s.arc) {
      const [L, M, R] = [s.arc.l, s.arc.m, s.arc.r].map((q) => ({ x: tx(q.t), y: pyRaw(q.p) }))
      if ([L, M, R].every((q) => q.x != null && q.y != null)) arc = [L, M, R]
    }
    if (!paths.length && !arc) return null
    const d = [...paths.map((xy) => (s.smooth ? monotonePath([...xy].sort((a, c) => a.x - c.x)) : pathOf(xy))),
      ...(arc ? [arcPath(...arc)] : [])].join(' ')
    const all = [...paths.flat(), ...(arc || [])]
    let shade = null
    if (s.shade && !s.geomHidden) {
      const a = tx(s.shade.t0), c = tx(s.shade.t1), yt = pyRaw(s.shade.hi), yb = pyRaw(s.shade.lo)
      if (a != null && c != null && yt != null && yb != null) shade = { x: Math.min(a, c), w: Math.abs(c - a), y: Math.min(yt, yb), h: Math.abs(yb - yt) }
    }
    return { s, d, all, shade, top: Math.min(...all.map((q) => q.y)), left: Math.min(...all.map((q) => q.x)),
      bottom: Math.max(...all.map((q) => q.y)) }
  })
  // ---- lines (S/R levels, the pivot, trendlines, channels) ---------------------------------------------------------------
  const rail = (l, list) => {
    const a = list[list.length - 2], b = list[list.length - 1]
    const xa = tx(a.t), xb = tx(b.t)
    if (xa == null || xb == null) return null
    const along = (x) => (xb === xa ? b.p : a.p + (b.p - a.p) * (x - xa) / (xb - xa))
    const xy = list.map((q) => ({ x: tx(q.t), y: pyRaw(q.p) })).filter((q) => q.x != null && q.y != null)
    if (xy.length < 2) return null
    const solidEnd = l.end ? tx(l.end) : xb                  // a broken line runs dashed to its break
    const out = { xy: [...xy], along, xb, endX: xb }
    if (solidEnd != null && solidEnd > xb) { out.xy.push({ x: solidEnd, y: pyRaw(along(solidEnd)) }); out.endX = solidEnd }
    if (l.extend && !l.broken) {
      // v9: never past PROJ_MAX_BARS, never off the price pane (the projection stops where the line leaves it)
      const pxMax = Math.max(projX(l.extendBars ?? 3), out.endX)
      const px2 = clipToPane(out.endX, pxMax, along, pyRaw, paneH)
      if (px2 > out.endX + 0.5) out.proj = [{ x: out.endX, y: pyRaw(along(out.endX)) }, { x: px2, y: pyRaw(along(px2)) }]
    }
    if (out.xy.some((q) => q.y == null) || (out.proj && out.proj.some((q) => q.y == null))) return null
    return out
  }
  const lines = P.lines.map((l) => {
    if (l.kind === 'level' || l.kind === 'pivot') {
      const y = py(l.price), x0 = tx(l.t0), x1 = l.t1 ? tx(l.t1) : plotRight
      if (y == null || x0 == null || x1 == null) return null
      const dots = (l.dots || []).map((q) => ({ x: tx(q.t), y: py(q.p) })).filter((q) => q.x != null && q.y != null)
      let zone = null
      if (l.buyZone) {
        const yt = pyRaw(l.buyZone[1]), xb = tx(l.tBox) ?? x0
        if (yt != null) zone = { x: xb, w: Math.max(0, x1 - xb), y: Math.min(y, yt), h: Math.abs(y - yt), yTop: yt }
      }
      return { l, d: `M ${x0} ${y} H ${x1}`, y, x0, x1, dots, zone }
    }
    const r1 = rail(l, l.pts)
    if (!r1) return null
    const ys = [...r1.xy, ...(r1.proj || [])].map((q) => q.y)
    if (ys.every((y) => y < 0) || ys.every((y) => y > paneH)) return null
    const out = { l, d: pathOf(r1.xy), proj: r1.proj ? pathOf(r1.proj) : null, start: r1.xy[0], end: r1.xy[r1.xy.length - 1] }
    out.dots = (l.touches || []).map((t) => {
      const x = tx(t)
      if (x == null) return null
      const p1 = r1.along(x)
      let best = { x, y: pyRaw(p1) }
      if (l.pts2) {                                           // a channel touch sits on whichever rail is nearer the bar
        const r2 = rail({ ...l, extend: false }, l.pts2)
        const c = bar.get(t)
        if (r2 && c) {
          const y2 = pyRaw(r2.along(x)), yH = pyRaw(c.high), yL = pyRaw(c.low)
          const d1 = Math.min(Math.abs(best.y - yH), Math.abs(best.y - yL)), d2 = Math.min(Math.abs(y2 - yH), Math.abs(y2 - yL))
          if (d2 < d1) best = { x, y: y2 }
        }
      }
      return best.y == null ? null : best
    }).filter(Boolean)
    if (l.broken && l.end) {
      const xb = tx(l.end)
      if (xb != null) { const yb = pyRaw(r1.along(xb)); if (yb != null) out.breakAt = { x: xb, y: yb } }
    }
    if (l.pts2) {
      const r2 = rail({ ...l }, l.pts2)
      if (r2) {
        out.d2 = pathOf(r2.xy)
        out.proj2 = r2.proj ? pathOf(r2.proj) : null
        const xs = Math.max(r1.xy[0].x, r2.xy[0].x), xe = Math.min(r1.endX, r2.endX, lastX ?? Infinity)
        if (xe > xs) {
          const c = [[xs, r1.along(xs)], [xe, r1.along(xe)], [xe, r2.along(xe)], [xs, r2.along(xs)]].map(([x, p]) => [x, pyRaw(p)])
          if (c.every(([, y]) => y != null)) {
            out.fill = `M ${c.map(([x, y]) => `${x} ${y}`).join(' L ')} Z`
            const m0 = (c[0][1] + c[3][1]) / 2, m1 = (c[1][1] + c[2][1]) / 2
            out.mid = `M ${xs} ${m0} L ${xe} ${m1}`
          }
        }
      }
    }
    return out
  })
  // ---- the 10 / 20 EMA (Cycle on) ---------------------------------------------------------------------------------------
  const series2 = (P.series || []).map((s) => {
    const xy = s.pts.map((q) => ({ x: tx(q.t), y: pyRaw(q.v) })).filter((q) => q.x != null && q.y != null)
    return xy.length > 1 ? { s, d: pathOf(xy) } : null
  })
  // ---- the cycle ribbon on the pane's floor ------------------------------------------------------------------------------
  const ribbon = (P.ribbon || []).map((r) => {
    const a = tx(r.t0), b = tx(r.t1)
    if (a == null || b == null) return null
    return { r, x: a - half, w: Math.max(1, b - a + (r.t1 === P.lastT ? spacing : 0)) }
  })
  // ---- glyphs: candle, cycle, setup / catalyst markers; candle, cycle and gap-event glyphs at one bar stack outward ----
  const stacks = new Map()
  const markers = P.markers.map((m) => {
    const x = tx(m.t), c = bar.get(m.t)
    if (x == null || !c) return null
    const yb = py(m.at === 'high' ? c.high : c.low)
    if (yb == null) return null
    const key = `${m.t}|${m.at}`; const n = stacks.get(key) || 0; stacks.set(key, n + 1)
    const dir = m.at === 'high' ? -1 : 1
    const y = Math.min(yb + dir * (9 + n * 11), floor - ribbonH - 6)
    return { m, x, y, yHigh: py(c.high), yLow: py(c.low), dir }
  })
  const markerAt = new Map(markers.filter(Boolean).map((o) => [o.m.id, o]))
  for (const o of bands) {                                   // a gap-event word takes the next slot in its bar's stack
    if (!o || !o.ev) continue
    const key = `${o.ev.t}|${o.ev.at}`; const n = stacks.get(key) || 0; stacks.set(key, n + 1)
    o.ev.y += (o.ev.at === 'low' ? 1 : -1) * n * 11
  }
  // ---- axis tags (C7): S/R outlined in the role colour, the pivot filled gold ------------------------------------------
  const tagW = Math.max(0, ...P.tags.map((t) => textWidth(t.text, TAG_FONT, 600) + 14))
  const tagLeft = plotRight - tagW - 4
  const tagRows = layoutTags(P.tags.map((t) => ({ y: pyRaw(t.price), price: t.price })), paneH)
  // ---- labels (C5 rank order from the plan; C6 edge and gutter zones) -------------------------------------------------
  const edgeX = (() => {                                 // left edge of the last 10 bars (C6)
    const x = tx(P.edgeT)
    if (x != null) return x - half
    return lastX == null ? null : lastX - 4.5 * spacing
  })()
  const gutterX = lastX == null ? null : lastX + spacing
  const blocked = []
  if (edgeX != null && lastX != null) blocked.push({ x0: edgeX, x1: lastX + half, y0: 0, y1: paneH })
  // candle rects (wick span, body width) on the screen: a pattern chip never covers price (v9, the judge's defect 3)
  const candleRects = []
  for (const c of candles || []) {
    const x = tx(c.time)
    if (x == null || x < -spacing || x > W + spacing) continue
    const yh = pyRaw(c.high), yl = pyRaw(c.low)
    if (yh == null || yl == null) continue
    candleRects.push({ x0: x - Math.max(1, half * 0.7), x1: x + Math.max(1, half * 0.7), y0: Math.min(yh, yl), y1: Math.max(yh, yl) })
  }
  if (P.tags.length) blocked.push({ x0: tagLeft, x1: W, y0: 0, y1: paneH })
  if (ribbonH) blocked.push({ x0: 0, x1: W, y0: floor - ribbonH - 2, y1: paneH })
  const limitX = Math.min(edgeX ?? Infinity, P.tags.length ? tagLeft : Infinity, plotRight) - 3
  const want = []
  for (const l of P.labels) {
    let slots = []
    if (l.area === 'pattern' && l.rank === 0) {
      const s = shapes.find((o) => o && o.s.id === l.id)
      if (!s) continue
      const x = s.left + 6
      // outside the box (over its top, then under its bottom), stepping away until it clears the candles
      slots = [0, 1, 2, 3].flatMap((j) => [{ x, y: s.top - 7 - j * LINE, anchor: 'start' }, { x, y: s.bottom + FONT + 7 + j * LINE, anchor: 'start' }])
      if (Number.isFinite(limitX)) slots.push({ x: limitX - 4, y: s.top - 7, anchor: 'end' }, { x: limitX - 4, y: s.top - 7 - LINE, anchor: 'end' })
    } else if (l.area === 'trend') {
      const o = lines.find((q) => q && q.l.id === l.id)
      if (!o || !o.start) continue
      const { x, y } = o.start
      const below = { x: x + 2, y: y + FONT + 4, anchor: 'start' }, above = { x: x + 2, y: y - 5, anchor: 'start' }
      const first = l.side === 'above' ? [above, below] : [below, above]
      slots = [...first, { ...first[0], y: first[0].y + (l.side === 'above' ? -LINE : LINE) }, { ...first[1], y: first[1].y + (l.side === 'above' ? LINE : -LINE) }]
    } else if (l.area === 'gap') {
      const o = bands.find((q) => q && q.b.id === l.id)
      if (!o || !o.ev) continue
      const up = o.ev.at !== 'low'
      const y1 = up ? o.ev.y - 6 : o.ev.y + FONT + 5
      const edge = l.zone !== 'normal' && edgeX != null
      const x = edge ? edgeX - 3 : o.ev.x
      const anchor = edge ? 'end' : o.ev.x < 40 ? 'start' : 'middle'
      slots = [{ x, y: y1, anchor }, { x, y: y1 + (up ? -LINE : LINE), anchor }, { x: x + 4, y: o.ev.y + FONT / 2 - 1, anchor: 'start' }]
    } else {
      const o = markerAt.get(l.id)
      if (!o) continue
      const below = o.y + 6 + FONT, above = o.y - 7
      const first = o.dir > 0 ? below : above, second = o.dir > 0 ? (o.yHigh ?? o.y) - 9 : (o.yLow ?? o.y) + 9 + FONT
      const edge = l.zone === 'edge' && edgeX != null
      const x = edge ? edgeX - 3 : o.x
      const anchor = edge ? 'end' : o.x < 40 ? 'start' : 'middle'
      slots = [{ x, y: first, anchor }, { x, y: first + o.dir * LINE, anchor }, { x: x + 9, y: o.y + 4, anchor: 'start' },
        { x: x - 9, y: o.y + 4, anchor: 'end' }, { x, y: second, anchor }]
    }
    want.push({ id: l.id, text: l.text, color: l.color, slots, k: l.k, chip: !!l.chip, pad: l.chip ? 10 : 0,
      avoid: l.chip ? candleRects : undefined })
  }
  const laid = layoutLabels(want, W, paneH, { blocked })

  const text = (key, x, y, color, s, anchor = 'start', extra = {}) => (
    <text key={key} x={x} y={y} fill={color} fontSize={FONT} fontFamily={FAMILY} textAnchor={anchor}
      style={{ paintOrder: 'stroke', stroke: light ? th.halo : HALO, strokeWidth: 3, strokeLinejoin: 'round', pointerEvents: 'none' }} {...extra}>{s}</text>
  )
  const pinMark = pin ? findMark(P, pin.id) : null          // null when the pinned mark left the plan: the card closes
  const svgStyle = { position: 'absolute', top: 0, left: 0, pointerEvents: 'none', overflow: 'hidden' }
  return (
    <>
      {/* ZONE layer: behind-the-candles look via screen blending (the dark pane lifts, candle colours stay) */}
      <svg data-testid="chart-iq-zones" width={W} height={size.height} data-blend={light ? 'multiply' : 'screen'}
        style={{ ...svgStyle, zIndex: 4, mixBlendMode: light ? 'multiply' : 'screen' }}>
        <defs><clipPath id={`${clipId}-z`}><rect x={0} y={0} width={W} height={paneH} /></clipPath></defs>
        {bands.map((o) => (o && !o.b.geomHidden ? (
          <g key={`z${o.b.id}`} data-chart-iq-zone={o.b.kind} clipPath={clipZ}>
            {o.thin ? null : <rect x={Math.min(o.x0, o.x1)} y={o.y} width={Math.max(0, Math.abs(o.x1 - o.x0))} height={Math.max(1, o.h)}
              fill={o.b.fillColor || o.b.color} fillOpacity={o.b.fill} />}
          </g>
        ) : null))}
        {lines.map((o) => (o && o.zone ? (
          <rect key={`bz${o.l.id}`} data-chart-iq-buyzone={o.l.id} x={o.zone.x} y={o.zone.y} width={o.zone.w} height={o.zone.h}
            fill={o.l.color} fillOpacity={o.l.fill} clipPath={clipZ} />
        ) : null))}
        {shapes.map((o) => (o && o.shade ? (
          <rect key={`sh${o.s.id}`} data-chart-iq-shade={o.s.id} x={o.shade.x} y={o.shade.y} width={o.shade.w} height={o.shade.h}
            fill={o.s.color} fillOpacity={o.s.shade.fill} clipPath={clipZ} />
        ) : null))}
        {lines.map((o) => (o && o.fill ? (
          <path key={`cf${o.l.id}`} data-chart-iq-channel-fill={o.l.id} d={o.fill} fill={o.l.color} fillOpacity={o.l.fill} stroke="none" clipPath={clipZ} />
        ) : null))}
      </svg>
      <svg ref={svgRef} data-testid="chart-iq-overlay" width={W} height={size.height} style={{ ...svgStyle, zIndex: 5 }}>
        <defs><clipPath id={clipId}><rect x={0} y={0} width={W} height={paneH} /></clipPath></defs>
        {bands.map((o) => (o ? (
          <g key={o.b.id} data-chart-iq-band={o.b.kind} data-gap-state={o.b.kind === 'gap' ? o.b.state : undefined} data-mark-id={o.b.id} clipPath={clip}>
            {o.b.geomHidden ? null : o.b.kind === 'gap' ? (
              o.thin
                ? <path d={`M ${o.x0} ${o.y + o.h / 2} H ${o.x1}`} stroke={o.b.color} strokeWidth={1} strokeOpacity={Math.min(1, o.b.opacity + 0.05)}
                    strokeDasharray={dashOf(o.b.dash)} fill="none" />
                : <rect x={Math.min(o.x0, o.x1)} y={o.y} width={Math.max(0, Math.abs(o.x1 - o.x0))} height={Math.max(1, o.h)} fill="none"
                    stroke={o.b.color} strokeWidth={o.b.width} strokeOpacity={o.b.opacity} strokeDasharray={dashOf(o.b.dash)} />
            ) : (
              <>
                <path d={`M ${o.x0} ${o.y} H ${o.x1} M ${o.x0} ${o.y + o.h} H ${o.x1}`} stroke={o.b.color} strokeWidth={o.b.edgeWidth}
                  strokeOpacity={o.b.edgeOpacity} strokeDasharray={dashOf(o.b.dash)} fill="none" />
                {o.dots.map((q, i) => <circle key={i} cx={q.x} cy={q.y} r={o.b.dotR} fill={o.b.color} fillOpacity={0.9} />)}
              </>
            )}
            <rect x={Math.min(o.x0, o.x1)} y={o.y} width={Math.max(0, Math.abs(o.x1 - o.x0))} height={Math.max(1, o.h)} fill="none"
              stroke="transparent" strokeWidth={HIT} pointerEvents="stroke" {...hoverProps(o.b.hover, o.b.color, o.b.id)} />
          </g>
        ) : null))}
        {series2.map((o) => (o ? (
          <path key={o.s.key} data-chart-iq-series={o.s.key} d={o.d} fill="none" stroke={o.s.color} strokeWidth={o.s.width}
            strokeOpacity={o.s.opacity} clipPath={clip} />
        ) : null))}
        {lines.map((o) => (o ? (
          <g key={o.l.id} data-chart-iq-line={o.l.kind} data-mark-id={o.l.id} clipPath={clip}>
            <path d={o.d} fill="none" stroke={o.l.color} strokeWidth={o.l.width} strokeDasharray={dashOf(o.l.dash)} opacity={o.l.opacity} />
            {o.d2 ? <path d={o.d2} fill="none" stroke={o.l.color} strokeWidth={o.l.width} strokeDasharray={dashOf(o.l.dash)} opacity={o.l.opacity} /> : null}
            {o.proj ? <path data-proj="1" d={o.proj} fill="none" stroke={o.l.color} strokeWidth={o.l.projWidth} strokeDasharray={dashOf(o.l.projDash)} opacity={o.l.projOpacity} /> : null}
            {o.proj2 ? <path data-proj="2" d={o.proj2} fill="none" stroke={o.l.color} strokeWidth={o.l.projWidth} strokeDasharray={dashOf(o.l.projDash)} opacity={o.l.projOpacity} /> : null}
            {o.mid ? <path d={o.mid} fill="none" stroke={o.l.color} strokeWidth={1} strokeDasharray={dashOf(o.l.midDash)} opacity={o.l.midOpacity} /> : null}
            {o.zone ? <path d={`M ${o.zone.x} ${o.zone.yTop} H ${o.zone.x + o.zone.w}`} fill="none" stroke={o.l.color} strokeWidth={1}
              strokeDasharray="1 3" opacity={o.l.edgeOpacity} /> : null}
            {(o.dots || []).map((q, i) => <circle key={i} cx={q.x} cy={q.y} r={o.l.dotR || 2.2} fill={o.l.color} fillOpacity={0.9} />)}
            {o.breakAt ? <path d={`M ${o.breakAt.x - o.l.breakR} ${o.breakAt.y - o.l.breakR} L ${o.breakAt.x + o.l.breakR} ${o.breakAt.y + o.l.breakR} M ${o.breakAt.x - o.l.breakR} ${o.breakAt.y + o.l.breakR} L ${o.breakAt.x + o.l.breakR} ${o.breakAt.y - o.l.breakR}`}
              stroke={o.l.color} strokeWidth={1.2} fill="none" /> : null}
            <path d={o.d} fill="none" stroke="transparent" strokeWidth={HIT} pointerEvents="stroke" {...hoverProps(o.l.hover, o.l.color, o.l.id)} />
          </g>
        ) : null))}
        {shapes.map((o) => (o ? (
          <g key={o.s.id} data-chart-iq-shape={o.s.kind} data-mark-id={o.s.id} clipPath={clip}>
            {o.s.geomHidden ? null : <path d={o.d} fill="none" stroke={o.s.color} strokeWidth={o.s.width} strokeDasharray={dashOf(o.s.dash)}
              opacity={o.s.opacity} strokeLinejoin="round" />}
            {o.s.dots && !o.s.geomHidden ? o.all.map((q, i) => <circle key={i} cx={q.x} cy={q.y} r={2.4} fill={o.s.color} opacity={o.s.opacity} />) : null}
            <path d={o.d} fill="none" stroke="transparent" strokeWidth={HIT} pointerEvents="stroke" {...hoverProps(o.s.hover, o.s.color, o.s.id)} />
          </g>
        ) : null))}
        {ribbon.map((o) => (o ? (
          <rect key={`rb${o.r.id}`} data-chart-iq-ribbon={o.r.id} x={o.x} y={floor - o.r.h} width={o.w} height={o.r.h}
            fill={o.r.color} fillOpacity={o.r.opacity} pointerEvents="all" {...hoverProps(o.r.hover, o.r.color, o.r.id)} />
        ) : null))}
        {bands.map((o) => (o && o.ev && !o.b.geomHidden ? (
          <g key={`ev${o.b.id}`} data-chart-iq-event={o.ev.text} pointerEvents="all" {...hoverProps(o.b.hover, o.b.color, o.b.id)}>
            <circle cx={o.ev.x} cy={o.ev.y} r={HIT} fill="transparent" />
            <Glyph g={o.ev.at === 'low' ? 'down' : 'up'} x={o.ev.x} y={o.ev.y} color={o.b.color} size={7} pane={th.pane} />
          </g>
        ) : null))}
        {markers.map((o) => (o ? (
          <g key={o.m.id} data-chart-iq-marker={o.m.kind} data-mark-id={o.m.id} pointerEvents="all" {...hoverProps(o.m.hover, o.m.color, o.m.id)}>
            <circle cx={o.x} cy={o.y} r={HIT} fill="transparent" />
            <Glyph g={o.m.glyph} x={o.x} y={o.y} color={o.m.color} outline={o.m.outline} outlineWidth={o.m.outlineWidth} pane={th.pane}
              size={o.m.size || 7} r={o.m.r || 3} hollow={o.m.hollow} />
          </g>
        ) : null))}
        {P.tags.map((t, i) => {
          const r = tagRows[i]
          const raw = pyRaw(t.price)
          const label = r.pinned === 'top' ? `▲ ${t.text}` : r.pinned === 'bottom' ? `▼ ${t.text}` : t.text
          const w = textWidth(label, TAG_FONT, 600) + 10
          const x = plotRight - w - 2
          const fit = r.pinned ? { onClick: () => { fitTo(series, t.price, paneH); bump() }, style: { cursor: 'pointer' } } : hoverProps(t.hover, t.color, t.id)
          return (
            <g key={t.id} data-chart-iq-tag={t.role} data-pinned={r.pinned || undefined} pointerEvents="all" {...fit}>
              {r.moved && !r.pinned && raw != null ? <line x1={x} y1={r.y} x2={x - 8} y2={raw} stroke={t.color} strokeWidth={0.75} /> : null}
              <rect x={x} y={r.y - 8.5} width={w} height={STYLE.tag.h_px} rx={2}
                fill={t.filled ? t.color : th.pane} stroke={t.color} strokeWidth={1} />
              <text x={x + 5} y={r.y + 4} fill={t.filled ? (light ? STYLE.tag.text_light : STYLE.tag.text_dark) : t.color} fontSize={TAG_FONT} fontWeight={600} fontFamily={FAMILY}
                style={{ fontVariantNumeric: 'tabular-nums' }}>{label}</text>
              {r.pinned ? <title>{`${t.full}: click to bring it into view`}</title> : null}
            </g>
          )
        })}
        {want.map((w, i) => {
          if (laid[i].hidden) return null
          const L = laid[i]
          if (!w.chip) return text(`l${w.id}`, L.x, L.y, w.color, w.text, L.anchor, { 'data-chart-iq-label': w.id })
          const tw = textWidth(w.text) + 10
          const x0 = L.anchor === 'end' ? L.x - tw : L.anchor === 'middle' ? L.x - tw / 2 : L.x - 5
          return (
            <g key={`l${w.id}`} data-chart-iq-chip={w.id} pointerEvents="none">
              <rect x={x0} y={L.y - FONT - 1} width={tw} height={FONT + 6} rx={3} fill={th.chip_bg} fillOpacity={th.chip_alpha}
                stroke={w.color} strokeWidth={0.9} />
              <text x={x0 + 5} y={L.y + 1} fill={w.color} fontSize={FONT} fontFamily={FAMILY} data-chart-iq-label={w.id}>{w.text}</text>
            </g>
          )
        })}
      </svg>
      {pinMark ? null : <HoverCard hover={hover} width={W} />}
      {pinMark ? (
        <ChartIqMarkCard pin={pin} refMark={pinMark} width={W} height={size.height} source={P.source || plan.source}
          lastClose={lastClose} lastT={P.lastT} weekly={!!plan.weekly} onClose={closePin} />
      ) : null}
      {P.now || P.plan ? (
        <div ref={dockRef} data-testid="chart-iq-plan-dock" style={{ position: 'absolute', left: 8, top: Math.max(0, paneH - 8), transform: 'translateY(-100%)',
          zIndex: 6, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4, pointerEvents: 'none',
          maxWidth: Math.max(160, plotRight - 24), ...(dockMax != null ? { maxHeight: dockMax } : null) }}>
          {phone && !phoneDockOpen ? null : <ChartIqNowChip text={P.now} />}
          {phone && !phoneDockOpen ? null : <div data-testid="chart-iq-plan-scroll" style={{ minHeight: 0, flex: '0 1 auto', overflowY: dockMax != null ? 'auto' : 'visible',
            pointerEvents: 'auto', overscrollBehavior: 'contain' }}>
            <ChartIqPlanCard plan={P.plan} phone={phone} />
          </div>}
          {phone ? (
            <button type="button" data-testid="chart-iq-phone-fold" aria-expanded={phoneDockOpen}
              aria-label={phoneDockOpen ? 'Hide the Chart IQ read' : 'Show the Chart IQ read'}
              onPointerDown={(e) => e.stopPropagation()} onClick={() => setPhoneDockOpen((o) => !o)}
              style={{ pointerEvents: 'auto', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4,
                minWidth: 44, minHeight: 44, padding: '0 6px', margin: '0 0 -12px -6px', background: 'none', border: 0, cursor: 'pointer',
                font: 'inherit' }}>
              <span style={{ fontSize: 11, lineHeight: '20px', fontWeight: 600, padding: '0 8px', borderRadius: 7, color: '#a9a59b',
                background: 'rgba(17,18,20,0.88)', border: '1px solid #383b41' }}>IQ {phoneDockOpen ? '▾' : '▸'}</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  )
}
