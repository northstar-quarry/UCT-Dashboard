// app/src/components/chart/chartIq/ChartIqOverlay.jsx — draws Chart IQ v6 marks (chartIqPlan.buildPlan) over a StockChart.
//
// Peer layer to PatternOverlay: an SVG inside the StockChart wrapper, sized to the chart container, pointer-events off at the
// root so the chart pans and drawings work underneath. A mark opts back in only on a thin hit stroke (6 px) or its glyph, to
// show its hover card. Coordinates come from the chart itself (timeScale().timeToCoordinate / series.priceToCoordinate) and
// reproject on every scroll / zoom.
//
// Draw order (BUILD-PLAN U8): bands -> shapes (box / bowl / W) -> EMA series -> lines and channels -> markers -> the tag column
// -> labels. The tag column (C7: S/R + pivot only) sits just left of the price scale, is pushed apart and NEVER hidden; a
// price off the pane becomes a pinned `▲ Pivot 453.40` tag that fits the scale to it on click. Labels are placed in priority
// order in up to 4 slots; one that still collides keeps its mark and its hover. No at-mark text over the last 5 bars (C6).
// The price-pane clip and the `py` off-pane rule (live site 2026-11-28: levels drawn in the VOLUME pane) are kept.
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { STYLE } from './chartIqPlan'

const FONT = STYLE.label.size_px              // 11
const TAG_FONT = STYLE.label.tag_size_px      // 10.5
const HALO = 'rgba(13,17,23,0.85)'
export const TAG_GAP = 16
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
      if (ctx2d) { ctx2d.font = `${weight} ${size}px Inter, system-ui, sans-serif`; w = ctx2d.measureText(String(text)).width }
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
 * sits inside the pane, clear of every placed label and every blocked rect (the last 5 bars, the tag column). One that
 * fits nowhere is dropped (its mark and hover stay). Pure: [{ text, slots }] in, [{ x, y, anchor, hidden }] out. */
export function layoutLabels(labels, width, height, { blocked = [], measure = textWidth } = {}) {
  const placed = []
  return labels.map((l) => {
    const w = measure(String(l.text || ''))
    for (const s of l.slots || []) {
      const b = boxOf(s, w)
      if (b.x0 < 0 || b.x1 > width || b.y0 < 0 || b.y1 > height) continue
      if (blocked.some((r) => hit(r, b)) || placed.some((p) => hit(p, b))) continue
      placed.push(b)
      return { x: s.x, y: s.y, anchor: s.anchor, hidden: false }
    }
    return { x: 0, y: 0, anchor: 'start', hidden: true }
  })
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

function useRedraw(chart, containerRef) {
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

function Glyph({ g, x, y, color, outline, outlineWidth }) {
  const r = 4
  const stroke = outline ? { stroke: outline, strokeWidth: outlineWidth || 1 } : {}
  if (g === 'down') return <path d={`M ${x} ${y + r} L ${x - r} ${y - r} L ${x + r} ${y - r} Z`} fill={color} {...stroke} />
  if (g === 'arrow-up') return <path d={`M ${x} ${y - r} L ${x - r} ${y + 1} M ${x} ${y - r} L ${x + r} ${y + 1} M ${x} ${y - r} L ${x} ${y + r + 2}`} stroke={color} strokeWidth={1.25} fill="none" />
  if (g === 'arrow-down') return <path d={`M ${x} ${y + r} L ${x - r} ${y - 1} M ${x} ${y + r} L ${x + r} ${y - 1} M ${x} ${y + r} L ${x} ${y - r - 2}`} stroke={color} strokeWidth={1.25} fill="none" />
  return <path d={`M ${x} ${y - r} L ${x - r} ${y + r} L ${x + r} ${y + r} Z`} fill={color} {...stroke} />
}

export function HoverCard({ hover, width }) {
  if (!hover) return null
  const left = Math.max(4, Math.min(hover.x + 12, width - 268))
  return (
    <div data-testid="chart-iq-hover" role="tooltip"
      style={{ position: 'absolute', left, top: hover.y + 12, width: 260, zIndex: 7, pointerEvents: 'none',
        background: 'var(--bg-elevated, #161a1f)', border: '1px solid var(--border, #2a2f36)', borderRadius: 6,
        padding: '6px 8px', color: 'var(--text, #c9d1d9)', fontSize: 12, lineHeight: 1.35, boxShadow: '0 4px 16px rgba(0,0,0,0.35)' }}>
      <div style={{ fontWeight: 700 }}>{hover.title}</div>
      {hover.text ? <div style={{ overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>{hover.text}</div> : null}
    </div>
  )
}

export default function ChartIqOverlay({ chart, series, containerRef, plan, candles }) {
  const [size, bump] = useRedraw(chart, containerRef)
  const [hover, setHover] = useState(null)
  const pinnedHover = useRef(false)
  const svgRef = useRef(null)
  const clipId = `ciq-pane-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  if (!chart || !series || !plan || !size.width) return null
  const W = size.width
  const phone = W <= PHONE_W
  const P = typeof plan.variant === 'function' ? plan.variant({ phone, log: isLogScale(series) }) : plan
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
  const rightX = lastX == null ? plotRight : Math.min(plotRight, lastX + 3 * spacing)   // ui.md: lines run 3 bars past the last
  const bar = new Map((candles || []).map((c) => [c.time, c]))

  const show = (h, e) => {
    const r = svgRef.current && svgRef.current.getBoundingClientRect ? svgRef.current.getBoundingClientRect() : { left: 0, top: 0 }
    setHover({ ...h, x: (e && e.clientX != null ? e.clientX - r.left : 0), y: (e && e.clientY != null ? e.clientY - r.top : 0) })
  }
  const hoverProps = (h) => ({
    onPointerEnter: (e) => { if (e.pointerType !== 'touch') { pinnedHover.current = false; show(h, e) } },
    onPointerLeave: (e) => { if (e.pointerType !== 'touch' && !pinnedHover.current) setHover(null) },
    onClick: (e) => {                                       // touch: a tap opens the card, the next tap closes it
      if (pinnedHover.current && hover && hover.title === h.title) { pinnedHover.current = false; setHover(null); return }
      pinnedHover.current = true; show(h, e)
    },
    style: { cursor: 'help' },
  })
  const clip = `url(#${clipId})`

  // ---- bands (S/R zones, gaps) --------------------------------------------------------------------------------------
  const bands = P.bands.map((b) => {
    const yHi = pyRaw(b.hi), yLo = pyRaw(b.lo)
    if (yHi == null || yLo == null) return null
    if ((yHi < 0 && yLo < 0) || (yHi > paneH && yLo > paneH)) return null
    const x0 = tx(b.t0), xl = tx(b.tLine), x1 = b.t1 ? tx(b.t1) : plotRight
    if (x0 == null || x1 == null) return null
    let y = Math.min(yHi, yLo), h = Math.abs(yLo - yHi)
    if (h < (b.minHeight || 0)) { y -= ((b.minHeight || 0) - h) / 2; h = b.minHeight || 0 }
    const lineP = b.kind === 'gap' ? b.target : b.price
    const yl = lineP == null ? null : pyRaw(lineP)
    return { b, x0, xl: xl == null ? x0 : xl, x1, y, h: Math.max(1, h), yl }
  })
  // ---- shapes --------------------------------------------------------------------------------------------------------
  const shapes = P.shapes.map((s) => {
    const pts = s.pts.map((q) => ({ x: tx(q.t), y: pyRaw(q.p) })).filter((q) => q.x != null && q.y != null)
    if (pts.length < 2) return null
    let d
    if (s.kind === 'box' && pts.length === 2) {
      const x0 = Math.min(pts[0].x, pts[1].x), x1 = Math.max(pts[0].x, pts[1].x), y0 = Math.min(pts[0].y, pts[1].y), y1 = Math.max(pts[0].y, pts[1].y)
      d = `M ${x0} ${y0} H ${x1} V ${y1} H ${x0} Z`
    } else if (s.kind === 'box') d = `M ${pts.map((q) => `${q.x} ${q.y}`).join(' L ')} Z`
    else if (s.kind === 'bowl') d = monotonePath([...pts].sort((a, b) => a.x - b.x))
    else d = `M ${pts.map((q) => `${q.x} ${q.y}`).join(' L ')}`
    const top = Math.min(...pts.map((q) => q.y)), left = Math.min(...pts.map((q) => q.x))
    return { s, d, top, left, bottom: Math.max(...pts.map((q) => q.y)) }
  })
  // ---- lines (S/R levels, pivots, trendlines, channels) ---------------------------------------------------------------
  const railEnd = (l, pts) => {
    const a = pts[pts.length - 2], b = pts[pts.length - 1]
    const xa = tx(a.t), xb = tx(b.t)
    if (xa == null || xb == null) return null
    const endX = l.end ? tx(l.end) : l.extend ? rightX : xb
    if (endX == null) return null
    const along = (x) => (xb === xa ? b.p : a.p + (b.p - a.p) * (x - xa) / (xb - xa))
    const xy = pts.map((q) => ({ x: tx(q.t), y: pyRaw(q.p) })).filter((q) => q.x != null && q.y != null)
    if (endX > xb) xy.push({ x: endX, y: pyRaw(along(endX)) })
    return xy.every((q) => q.y != null) && xy.length >= 2 ? { xy, along, endX } : null
  }
  const lines = P.lines.map((l) => {
    if (l.kind === 'level' || l.kind === 'pivot') {
      const y = py(l.price), x0 = tx(l.t0), x1 = l.t1 ? tx(l.t1) : plotRight
      return y == null || x0 == null || x1 == null ? null : { l, d: `M ${x0} ${y} H ${x1}`, y }
    }
    const r1 = railEnd(l, l.pts)
    if (!r1) return null
    const ys = r1.xy.map((q) => q.y)
    if (ys.every((y) => y < 0) || ys.every((y) => y > paneH)) return null
    const out = { l, d: `M ${r1.xy.map((q) => `${q.x} ${q.y}`).join(' L ')}`, start: r1.xy[0] }
    if (l.pts2) {
      const r2 = railEnd({ ...l }, l.pts2)
      if (r2) {
        out.d2 = `M ${r2.xy.map((q) => `${q.x} ${q.y}`).join(' L ')}`
        const xs = Math.max(r1.xy[0].x, r2.xy[0].x), xe = Math.min(r1.endX, r2.endX)
        if (xe > xs) {
          const c = [[xs, r1.along(xs)], [xe, r1.along(xe)], [xe, r2.along(xe)], [xs, r2.along(xs)]].map(([x, p]) => [x, pyRaw(p)])
          if (c.every(([, y]) => y != null)) out.fill = `M ${c.map(([x, y]) => `${x} ${y}`).join(' L ')} Z`
        }
      }
    }
    return out
  })
  // ---- EMA series (Cycle on) ------------------------------------------------------------------------------------------
  const series2 = (P.series || []).map((s) => {
    const xy = s.pts.map((q) => ({ x: tx(q.t), y: pyRaw(q.v) })).filter((q) => q.x != null && q.y != null)
    return xy.length > 1 ? { s, d: `M ${xy.map((q) => `${q.x} ${q.y}`).join(' L ')}` } : null
  })
  // ---- markers --------------------------------------------------------------------------------------------------------
  const stacks = new Map()
  const markers = P.markers.map((m) => {
    const x = tx(m.t), c = bar.get(m.t)
    if (x == null || !c) return null
    const yb = py(m.at === 'high' ? c.high : c.low)
    if (yb == null) return null
    const key = `${m.t}|${m.at}`; const n = stacks.get(key) || 0; stacks.set(key, n + 1)
    const dir = m.at === 'high' ? -1 : 1
    const y = yb + dir * (8 + n * 11)
    return { m, x, y, yHigh: py(c.high), yLow: py(c.low), dir }
  })
  const markerAt = new Map(markers.filter(Boolean).map((o) => [o.m.id, o]))
  // ---- tag column (C7) ------------------------------------------------------------------------------------------------
  const tagW = Math.max(0, ...P.tags.map((t) => textWidth(t.text, TAG_FONT, 600) + 14))
  const tagLeft = plotRight - tagW - 4
  const tagRows = layoutTags(P.tags.map((t) => ({ y: pyRaw(t.price), price: t.price })), paneH)
  // ---- labels (C5 rank order from the plan; C6 edge and gutter zones) -------------------------------------------------
  const edgeX = (() => {                                 // left edge of the last 5 bars (C6)
    const x = tx(P.edgeT)
    if (x != null) return x - spacing / 2
    return lastX == null ? null : lastX - 4.5 * spacing
  })()
  const gutterX = lastX == null ? null : lastX + spacing
  const blocked = []
  if (edgeX != null && lastX != null) blocked.push({ x0: edgeX, x1: lastX + spacing / 2, y0: 0, y1: paneH })
  if (P.tags.length) blocked.push({ x0: tagLeft, x1: W, y0: 0, y1: paneH })
  // last resort for a label near the right edge: right-aligned, ending just left of the last 5 bars / the tag column
  const limitX = Math.min(edgeX ?? Infinity, P.tags.length ? tagLeft : Infinity, plotRight) - 3
  const want = []
  for (const l of P.labels) {
    let slots = []
    if (l.area === 'pattern' && l.rank === 0) {
      const s = shapes.find((o) => o && o.s.id === l.id)
      if (!s) continue
      const x = s.left + 2
      slots = [{ x, y: s.top - 4, anchor: 'start' }, { x, y: s.top + FONT + 3, anchor: 'start' },
        { x, y: s.top - 4 - LINE, anchor: 'start' }, { x, y: s.bottom + FONT + 4, anchor: 'start' }]
      if (Number.isFinite(limitX)) slots.push({ x: limitX, y: s.top - 4, anchor: 'end' }, { x: limitX, y: s.top - 4 - LINE, anchor: 'end' })
    } else if (l.area === 'trend') {
      const o = lines.find((q) => q && q.l.id === l.id)
      if (!o || !o.start) continue
      const { x, y } = o.start
      const below = { x: x + 2, y: y + FONT + 4, anchor: 'start' }, above = { x: x + 2, y: y - 5, anchor: 'start' }
      const first = l.side === 'above' ? [above, below] : [below, above]
      slots = [...first, { ...first[0], y: first[0].y + (l.side === 'above' ? -LINE : LINE) }, { ...first[1], y: first[1].y + (l.side === 'above' ? LINE : -LINE) }]
    } else if (l.area === 'gap') {
      const o = bands.find((q) => q && q.b.id === l.id)
      if (!o) continue
      const yA = o.y - 4, yB = o.y + o.h + FONT + 2
      if (l.zone === 'gutter') {
        if (gutterX == null) continue
        const x = gutterX
        slots = [{ x, y: l.side === 'above' ? yA : yB, anchor: 'start' }, { x, y: l.side === 'above' ? yB : yA, anchor: 'start' },
          { x, y: o.y + o.h / 2 + FONT / 2 - 1, anchor: 'start' }]
      } else {
        const x = o.xl + 2
        const first = l.side === 'above' ? yA : yB, second = l.side === 'above' ? yB : yA
        slots = [{ x, y: first, anchor: 'start' }, { x, y: second, anchor: 'start' },
          { x, y: first + (l.side === 'above' ? -LINE : LINE), anchor: 'start' }, { x, y: second + (l.side === 'above' ? LINE : -LINE), anchor: 'start' }]
        if (Number.isFinite(limitX)) slots.push({ x: limitX, y: first, anchor: 'end' }, { x: limitX, y: second, anchor: 'end' })
      }
    } else {
      const o = markerAt.get(l.id)
      if (!o) continue
      const below = (o.yLow ?? o.y) + 8 + 4 + FONT + 4, above = (o.yHigh ?? o.y) - 8 - 4 - 6
      const first = o.dir > 0 ? below : above, second = o.dir > 0 ? above : below
      const edge = l.zone === 'edge' && edgeX != null
      const x = edge ? edgeX - 3 : o.x
      const anchor = edge ? 'end' : o.x < 40 ? 'start' : 'middle'
      slots = [{ x, y: first, anchor }, { x, y: second, anchor }, { x, y: first + o.dir * LINE, anchor }, { x, y: second - o.dir * LINE, anchor }]
    }
    want.push({ id: l.id, text: l.text, color: l.color, slots, k: l.k })
  }
  // a gutter label may sit right of the last bar but never over the last 5 bars or the tag column: `blocked` covers both
  const laid = layoutLabels(want, W, paneH, { blocked })

  const text = (key, x, y, color, s, anchor = 'start', extra = {}) => (
    <text key={key} x={x} y={y} fill={color} fontSize={FONT} textAnchor={anchor}
      style={{ paintOrder: 'stroke', stroke: HALO, strokeWidth: 3, strokeLinejoin: 'round', pointerEvents: 'none' }} {...extra}>{s}</text>
  )
  return (
    <>
      <svg ref={svgRef} data-testid="chart-iq-overlay" width={W} height={size.height}
        style={{ position: 'absolute', top: 0, left: 0, pointerEvents: 'none', zIndex: 5, overflow: 'hidden' }}>
        <defs><clipPath id={clipId}><rect x={0} y={0} width={W} height={paneH} /></clipPath></defs>
        {bands.map((o) => (o ? (
          <g key={o.b.id} data-chart-iq-band={o.b.kind} data-mark-id={o.b.id} clipPath={clip}>
            {o.b.geomHidden ? null : (
              <>
                <rect x={Math.min(o.x0, o.x1)} y={o.y} width={Math.max(0, Math.abs(o.x1 - o.x0))} height={o.h} fill={o.b.color} fillOpacity={o.b.fill} />
                {o.yl != null ? <line x1={o.b.kind === 'gap' ? o.x0 : o.xl} y1={o.yl} x2={o.x1} y2={o.yl} stroke={o.b.color} strokeWidth={1}
                  strokeOpacity={o.b.opacity} /> : null}
              </>
            )}
            {o.yl != null ? <line x1={o.b.kind === 'gap' ? o.x0 : o.xl} y1={o.yl} x2={o.x1} y2={o.yl} stroke="transparent" strokeWidth={HIT}
              pointerEvents="stroke" {...hoverProps(o.b.hover)} /> : null}
          </g>
        ) : null))}
        {shapes.map((o) => (o ? (
          <g key={o.s.id} data-chart-iq-shape={o.s.kind} data-mark-id={o.s.id} clipPath={clip}>
            <path d={o.d} fill="none" stroke={o.s.color} strokeWidth={o.s.width} strokeDasharray={dashOf(o.s.dash)} opacity={o.s.opacity} />
            <path d={o.d} fill="none" stroke="transparent" strokeWidth={HIT} pointerEvents="stroke" {...hoverProps(o.s.hover)} />
          </g>
        ) : null))}
        {series2.map((o) => (o ? (
          <path key={o.s.key} data-chart-iq-series={o.s.key} d={o.d} fill="none" stroke={o.s.color} strokeWidth={o.s.width}
            strokeOpacity={o.s.opacity} clipPath={clip} />
        ) : null))}
        {lines.map((o) => (o ? (
          <g key={o.l.id} data-chart-iq-line={o.l.kind} data-mark-id={o.l.id} clipPath={clip}>
            {o.fill ? <path d={o.fill} fill={o.l.color} fillOpacity={o.l.fill} stroke="none" /> : null}
            <path d={o.d} fill="none" stroke={o.l.color} strokeWidth={o.l.width} strokeDasharray={dashOf(o.l.dash)} opacity={o.l.opacity} />
            {o.d2 ? <path d={o.d2} fill="none" stroke={o.l.color} strokeWidth={o.l.width} strokeDasharray={dashOf(o.l.dash)} opacity={o.l.opacity} /> : null}
            <path d={o.d} fill="none" stroke="transparent" strokeWidth={HIT} pointerEvents="stroke" {...hoverProps(o.l.hover)} />
          </g>
        ) : null))}
        {markers.map((o) => (o ? (
          <g key={o.m.id} data-chart-iq-marker={o.m.kind} data-mark-id={o.m.id} pointerEvents="all" {...hoverProps(o.m.hover)}>
            <circle cx={o.x} cy={o.y} r={HIT} fill="transparent" />
            <Glyph g={o.m.glyph} x={o.x} y={o.y} color={o.m.color} outline={o.m.outline} outlineWidth={o.m.outlineWidth} />
          </g>
        ) : null))}
        {P.tags.map((t, i) => {
          const r = tagRows[i]
          const raw = pyRaw(t.price)
          const label = r.pinned === 'top' ? `▲ ${t.text}` : r.pinned === 'bottom' ? `▼ ${t.text}` : t.text
          const w = textWidth(label, TAG_FONT, 600) + 10
          const x = plotRight - w - 2
          const fit = r.pinned ? { onClick: () => { fitTo(series, t.price, paneH); bump() }, style: { cursor: 'pointer' } } : hoverProps(t.hover)
          return (
            <g key={t.id} data-chart-iq-tag={t.role} data-pinned={r.pinned || undefined} pointerEvents="all" {...fit}>
              {r.moved && !r.pinned && raw != null ? <line x1={x} y1={r.y} x2={x - 8} y2={raw} stroke={t.color} strokeWidth={0.75} /> : null}
              <rect x={x} y={r.y - 8} width={w} height={16} rx={3} fill={t.color} />
              <text x={x + 5} y={r.y + 4} fill="#0d1117" fontSize={TAG_FONT} fontWeight={600}
                style={{ fontVariantNumeric: 'tabular-nums' }}>{label}</text>
              {r.pinned ? <title>{`${t.full}: click to bring it into view`}</title> : null}
            </g>
          )
        })}
        {want.map((w, i) => (laid[i].hidden ? null : text(`l${w.id}`, laid[i].x, laid[i].y, w.color, w.text, laid[i].anchor,
          { 'data-chart-iq-label': w.id })))}
      </svg>
      <HoverCard hover={hover} width={W} />
    </>
  )
}
