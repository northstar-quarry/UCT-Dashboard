// app/src/components/chart/chartIq/chartIqLight.js — Chart IQ on a LIGHT chart background (owner 12/11: "yes do it all").
//
// The style authority stays chartIqStyle.json (== api/services/chart_iq/v6/common.py STYLE), and chartIqPlan.styleOf stays the
// one place a mark's look is decided. A light chart DERIVES from it: every overlay colour goes through LIGHT_INK, a table keyed
// on the dark palette's own hex values, so a mark keeps its role (up / down, the greys, gold only on the key call, steel-blue
// for the event AVWAP) and only its shade moves: darker and a little more saturated, so it reads on white. Nothing here
// restates a role; the rail in chartIqLight.test.js fails by name when the dark palette gains a colour this table lacks.
//
// Which chart is light is the CHART's question, not the app theme's: a member picks the chart background in chart settings
// (lightweight-charts `layout.background`), and the app theme can be light over a dark chart and the other way round.
//
// The zones change blend too: on the dark pane they use `screen` (a zone only lifts the background, candles keep their
// colour); on a light pane `screen` lifts white to white and the zone vanishes, so it is `multiply` there (the dual: a zone
// only darkens the background, candles keep their colour). The DOM chrome (strip, settings, levels card, mark card) keeps its
// own graphite Signature panel: it carries its background with it and reads on any chart.

/** dark palette hex -> light-chart hex. Keys are lower case. */
export const LIGHT_INK = Object.freeze({
  '#3fbf9a': '#12936d',   // up: support, bullish candle / cycle / concept, up gaps
  '#e8665a': '#cf4436',   // down: resistance, bearish pattern / candle / cycle / concept, down gaps
  '#a9a59b': '#77736a',   // trendline, anchored AVWAP, muted text
  '#c9c6be': '#8f8b81',   // the current pattern's outline
  '#93939a': '#6b6b73',   // neutral candle / cycle / concept, untagged gaps
  '#55544f': '#b8b5ad',   // faint (on dark it is dim; on light it is pale)
  '#dcbb5e': '#a8831f',   // UCT gold: the pivot and the setup (still exactly two)
  '#6ba3be': '#3a7899',   // steel-blue: the event AVWAP
  '#ededed': '#1f2328',   // text
  '#ffffff': '#1f2328',   // the pending candle's ring (white on the dark pane)
  '#5b9cf6': '#2f6fd6',   // the cycle's 10 EMA
  '#b48ef5': '#7a4fd0',   // the cycle's 20 EMA
  '#e8a33d': '#b8740f',   // SMA 50 (engine render only; mapped so the table covers the section)
  '#c9d1d9': '#6e7781',   // SMA 200 (as above)
})

/** Theme swaps for the overlay's own constants on a light chart. `pane` is replaced by the chart's real background. */
export const LIGHT_THEME = Object.freeze({
  text: '#1f2328', muted: '#5f5b52', faint: '#b8b5ad',
  pane: '#ffffff', halo: '#ffffff', chip_bg: '#ffffff', axis_line: '#d0d3d8',
})

/** One colour on a light chart: its LIGHT_INK twin, or itself (not a palette colour, e.g. a vendor's). */
export function toLight(color) {
  if (typeof color !== 'string') return color
  const k = color.trim().toLowerCase()
  return Object.prototype.hasOwnProperty.call(LIGHT_INK, k) ? LIGHT_INK[k] : color
}

/** "#rgb" / "#rrggbb" / "#rrggbbaa" / "rgb(a)(...)" -> [r, g, b] (0-255), or null. */
export function parseColor(c) {
  if (typeof c !== 'string') return null
  const s = c.trim().toLowerCase()
  let m = /^#([0-9a-f]{3})$/.exec(s)
  if (m) return m[1].split('').map((h) => parseInt(h + h, 16))
  m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(s)
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16))
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(s)
  if (m) return [m[1], m[2], m[3]].map(Number)
  return null
}

/** WCAG relative luminance of an [r, g, b], 0 (black) .. 1 (white). */
export function luminance([r, g, b]) {
  const ch = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)
}

/** The chart pane's background colour as lightweight-charts holds it (solid, or a gradient's midpoint), or null. */
export function paneColor(chart) {
  try {
    const lay = chart && typeof chart.options === 'function' ? chart.options().layout : null
    if (!lay) return null
    const bg = lay.background
    if (bg && typeof bg === 'object') {
      if (bg.color) return bg.color
      const top = parseColor(bg.topColor), bot = parseColor(bg.bottomColor)
      if (top && bot) return `rgb(${top.map((v, i) => Math.round((v + bot[i]) / 2)).join(',')})`
      return bg.topColor || bg.bottomColor || null
    }
    return lay.backgroundColor || null
  } catch { return null }
}

/** True when the chart pane is light (relative luminance over one half). Unknown -> false: the dark look is the default.
 *  `canvas` is StockChart's own sample ({ top, low }, chart/canvasSample.js) and wins when given: the chart's light theme
 *  (Shift+T), Sunrise and a gradient background all paint a TRANSPARENT chart over CSS, so the library's background is not
 *  the colour on screen. A gradient is judged on the mean of its top and its low sample (where the marks sit). */
export function chartIsLight(chart, canvas = null) {
  const top = parseColor(canvas && canvas.top), low = parseColor(canvas && canvas.low)
  if (top || low) {
    const ls = [top, low].filter(Boolean).map(luminance)
    return ls.reduce((a, b) => a + b, 0) / ls.length > 0.5
  }
  const rgb = parseColor(paneColor(chart))
  return !!rgb && luminance(rgb) > 0.5
}

// A plan re-derived on every redraw is a new object each time; the cache only spares a repeat walk of the same object.
const CACHE = new WeakMap()

/** The plan with every palette colour string swapped for its light twin. Plain objects and arrays are copied, the rest kept. */
export function relightPlan(plan) {
  if (!plan || typeof plan !== 'object') return plan
  const hit = CACHE.get(plan)
  if (hit) return hit
  const walk = (v) => {
    if (typeof v === 'string') return toLight(v)
    if (Array.isArray(v)) return v.map(walk)
    if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
      const o = {}
      for (const k of Object.keys(v)) o[k] = walk(v[k])
      return o
    }
    return v
  }
  const out = walk(plan)
  CACHE.set(plan, out)
  return out
}
