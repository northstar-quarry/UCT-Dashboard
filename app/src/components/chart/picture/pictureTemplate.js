// A PICTURE OF A CHART → UCT CHART SETTINGS (owner 2026-12-30: "automatically create a chart template that exactly
// matches that"). `POST /api/chart-picture/read` answers with what the picture shows (`read`) and what its pixels
// measure (`measured`); this module turns the two into one settings object, the timeframe, and a plain list of what was
// matched, what was a guess and what UCT has no way to draw.
//
// ⛔ PURE: no React, no request, no write. It starts from CHART_DEFAULTS and never from the member's own chart, so nothing
// of theirs (an average, a level, a marker) leaks into a template that is meant to look like the picture. Indicators go
// on through the same writers the Indicators tab uses, so a value a definition refuses is refused here too.
import { CHART_DEFAULTS, mergeChartSettings } from '../chartDefaults'
import * as registry from '../engine/nativeRegistry'
import { addInstance, setInstanceDrawnColor, setInstanceInput, setInstanceAppearance, setInstanceDisplayTarget, findInstance } from '../engine/instanceControls'
import { setPaneSizes } from '../engine/paneSizes'
import { nameOfColour } from '../engine/drawnColours'
import { addCustomStatPatch } from '../headerCustomStats'
import { setPaneOrder, PRICE_PANE, VOLUME_PANE } from '../engine/paneOrder'
import { paneOfTarget, instanceSource } from '../engine/sourceRef'
import { gridPatchFor } from '../chartViewOptions'
import { HEADER_STAT_BY_KEY } from '../headerStatCatalog'
import { makeTfCode, isValidTf, tfLabel } from '../timeframes'
import { reservedBlock, watermarkFit, WM_BOX_WIDTHS } from '../watermarkPrimitive'

const HEX = /^#[0-9a-f]{6}$/i
const hex = (v, or = null) => (typeof v === 'string' && HEX.test(v) ? v.toLowerCase() : or)
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
const toHex = (c) => `#${c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`
const clone = (v) => JSON.parse(JSON.stringify(v))
const COLOR_RULES = { close_vs_open: 'openclose', close_vs_previous_close: 'netchange', one_color: 'onecolor' }
const WEIGHTS = { thin: 300, light: 400, regular: 500, medium: 600, bold: 700, heavy: 800 }
const WM_FIELDS = ['ticker', 'company', 'sector', 'industry', 'theme']
/** A chart about this big shows the template at the picture's proportions when the caller has no chart to measure. */
const USUAL_PANE = { w: 1000, h: 560 }

export function timeframeCode(tf) {
  if (tf?.code) return tf.code   // the member asked for it (pictureChanges.js)
  if (!tf || tf.unit === 'not_shown' || !(tf.count > 0)) return null
  const code = makeTfCode(tf.unit, tf.count)
  return code && isValidTf(code) ? code : null
}

/** `name`, or `name 2`, `name 3` …: saving under a taken name would replace that template. */
export function freeName(name, taken = []) {
  const used = new Set(taken.map((n) => String(n || '').toLowerCase()))
  if (!used.has(name.toLowerCase())) return name
  for (let i = 2; ; i++) if (!used.has(`${name} ${i}`.toLowerCase())) return `${name} ${i}`
}

/** A timeframe button as other platforms print it ("5m", "1h", "D", "1 day", "65") → our code, else null. */
export function buttonCode(text) {
  const m = /^\s*(\d*)\s*(minutes?|mins?|min|hours?|hr|days?|weeks?|months?|mo|m|h|d|w)?\s*$/i.exec(String(text || ''))
  if (!m || (!m[1] && !m[2])) return null
  const n = m[1] ? parseInt(m[1], 10) : 1
  const u = m[2] || ''
  const unit = u === 'M' || /^mo/i.test(u) ? 'months' : /^m/i.test(u) || !u ? 'minutes' : /^h/i.test(u) ? 'hours' : /^d/i.test(u) ? 'days' : 'weeks'
  if ((unit === 'minutes' && n > 480) || (unit !== 'minutes' && n > 12)) return null
  const code = makeTfCode(unit, n)
  return code && isValidTf(code) ? code : null
}

/** The see-through color that shows as `seen` over `ground`: the least opacity that can, so it also sits right on a
 *  gradient, where the picture's own see-through mark changed shade from line to line. */
export function seeThrough(seen, ground) {
  if (!hex(seen)) return null
  if (!hex(ground)) return { color: seen, opacity: 1 }
  const s = rgb(seen), g = rgb(ground)
  let a = 0
  for (let i = 0; i < 3; i++) a = Math.max(a, s[i] < g[i] ? (g[i] - s[i]) / g[i] : s[i] > g[i] ? (s[i] - g[i]) / (255 - g[i]) : 0)
  a = Math.min(1, Math.max(0.02, Math.ceil(a * 1000) / 1000))
  if (a === 0.07) a = 0.071   // 0.07 is the untouched default, which the color control shows as 82%
  return { color: toHex(s.map((v, i) => (v - (1 - a) * g[i]) / a)), opacity: a }
}

function groundAt(background, share) {
  if (!background) return null
  if (background.mode !== 'gradient') return background.color
  const t = rgb(background.top), b = rgb(background.bottom)
  return toHex(t.map((v, i) => v + (b[i] - v) * Math.max(0, Math.min(1, share))))
}

const numbersOf = (def) => (def.inputs || []).filter((i) => i.type === 'int' || i.type === 'float').map((i) => i.key).filter((k) => k !== 'lineWidth' && k !== 'opacity')
const colorsOf = (def) => (def.inputs || []).filter((i) => i.type === 'color').map((i) => i.key)

/** A value some platforms print on the chart as a plain number: the header stat that shows it here. */
export const PRINTED = { dollarVolume: 'dolvol', relativeVolume: 'rvol', adrPercent: 'adr' }

/** A stat UCT prints over a fixed number of days, and the indicator that says it over the picture's own number. */
const OVER_DAYS = {
  avgvol: { days: 30, defId: 'movingAverage', plotKey: 'ma', inputs: (n) => ({ maType: 'sma', period: n, source: 'volume' }), name: (n) => `Avg Vol ${n}d` },
  rvol: { days: 30, defId: 'relativeVolume', plotKey: 'rvol', inputs: (n) => ({ period: n }), name: (n) => `RVol ${n}d` },
  adr: { days: 20, defId: 'adrPercent', plotKey: 'adrPct', inputs: (n) => ({ period: n }), name: (n) => `ADR% ${n}d` },
  avgdv: { days: 30 },
}

/** One read indicator onto the settings. Returns `{ cs, id }`, `id` null when UCT refused it. */
function addIndicator(cs, item, widthOf) {
  const def = registry.getDefinition(item.id)
  if (!def) return { cs, id: null }
  const next = addInstance(cs, item.id, registry)
  const had = new Set((cs.indicatorInstances || []).map((i) => i.instanceId))
  const id = (next.indicatorInstances || []).find((i) => !had.has(i.instanceId))?.instanceId || null
  if (!id) return { cs, id: null }
  let out = next
  const put = (key, value) => { if (value != null) out = setInstanceInput(out, id, key, value, registry) }
  numbersOf(def).forEach((key, i) => put(key, item.numbers?.[i]))
  if (item.average_type && item.average_type !== 'none') put('maType', item.average_type)
  if (item.of === 'volume') put('source', 'volume')
  colorsOf(def).forEach((key, i) => put(key, hex(item.colors?.[i])))
  const width = widthOf(item)
  put('lineWidth', width)
  put('lineStyle', item.line_style)
  out = setInstanceAppearance(out, id, 'lineWidth', width, registry)
  out = setInstanceAppearance(out, id, 'lineStyle', item.line_style, registry)
  // colors the definition writes into itself: a histogram's two, and its level lines'
  const paint = (plot, from, to) => { const was = nameOfColour(from); if (was && hex(to)) out = setInstanceDrawnColor(out, id, plot.key, was.name, hex(to)) }
  for (const plot of def.plots || []) {
    if (plot.style === 'histogram' && plot.colorMode === 'sign') {
      // `ff`: the picture's color is what is seen, so the definition's own see-through part goes
      const [above, below] = item.bar_colors || []
      if (hex(above)) out = setInstanceDrawnColor(out, id, plot.key, nameOfColour(plot.colorUp)?.name, `${hex(above)}ff`)
      if (hex(below)) out = setInstanceDrawnColor(out, id, plot.key, nameOfColour(plot.colorDown)?.name, `${hex(below)}ff`)
    } else if (plot.style === 'hlines') paint(plot, plot.color, item.level_color)
  }
  return { cs: out, id }
}

function indicatorName(item, instance) {
  const n = numbersOf(registry.getDefinition(item.id)).map((k) => instance?.inputs?.[k]).filter((v) => v != null)
  if (item.id === 'movingAverage') return `${String(instance?.inputs?.maType || 'sma').toUpperCase()} ${n[0]}${item.of === 'volume' ? ' of volume' : ''}`
  const name = registry.getDefinition(item.id)?.meta?.name || item.label
  return n.length ? `${name} (${n.join(', ')})` : name
}

/**
 * @param {object} answer the route's answer: `{ read, measured }`
 * @param {{ pane?: {w:number,h:number}|null, timeframes?: string[] }} [opts] `pane`: the price area of the chart the
 *   template is made on, so the watermark has the same size against the chart as in the picture.
 *   `custom`: a member indicator per read indicator UCT has no built-in for, `{ [index in read.indicators]: { defId?, name } }`;
 *   one with no `defId` yet is listed and not placed.
 * @returns {{ settings, tf, name, items, missing: string[], unmatched: Array<{index,label,where,colors}> }} `items` are the
 *   window's rows: `{ group, name, value, colors, line?, guess?, drop? }`, `line` an indicator's index in `read.indicators`,
 *   `drop` the change that takes the row off (pictureChanges.js).
 */
export function templateFromPicture(answer, { pane = null, custom = {} } = {}) {
  const read = answer?.read || {}
  const measured = answer?.measured || {}
  const items = [], missing = []
  const row = (group) => (name, value, colors = [], more = {}) => items.push({ group, name, value, colors: [...new Set([].concat(colors).filter(Boolean))], ...more })
  const candleRow = row('Candles'), lineRow = row('Lines'), canvasRow = row('Canvas')
  const without = (what) => ({ drop: { settings: [{ what, value: 'off' }] } })
  const indicatorRow = (index, name, value, colors, guess) => lineRow(name, value, colors, { line: index, ...(guess ? { guess: true } : {}), drop: { lines: [{ number: index + 1, remove: true }] } })
  let cs = clone(CHART_DEFAULTS)
  cs.preset = 'custom'
  cs.overlays = cs.overlays.map((o) => ({ ...o, removed: true }))
  cs = mergeChartSettings(cs)

  // ── timeframe ──
  const tf = timeframeCode(read.timeframe)

  // ── candles ──
  const c = read.candles || {}
  const up = hex(c.up) || hex(c.up_border) || cs.candles.upColor
  const down = hex(c.down) || hex(c.down_border) || cs.candles.downColor
  cs.chartType = ['candles', 'hollow', 'bars', 'hlc', 'line', 'area'].includes(c.type) ? c.type : 'candles'
  cs.candleColorMode = COLOR_RULES[c.color_rule] || 'openclose'
  cs.candles = {
    ...cs.candles, upColor: up, downColor: down, oneColor: up,
    upBorder: hex(c.up_border, up), downBorder: hex(c.down_border, down), upWick: hex(c.up_wick, up), downWick: hex(c.down_wick, down),
  }
  const kind = { candles: 'Filled', hollow: 'Hollow', bars: 'Bars', hlc: 'HLC bars', line: 'Line', area: 'Area' }[cs.chartType]
  if (cs.candleColorMode === 'onecolor' || cs.chartType === 'line' || cs.chartType === 'area') candleRow('Price', kind, up)
  else { candleRow('Up candles', kind, up); candleRow('Down candles', kind, down) }
  const edges = [cs.candles.upBorder, cs.candles.upWick, cs.candles.downBorder, cs.candles.downWick]
  if (edges.some((e, i) => e !== (i < 2 ? up : down))) candleRow('Outline and wicks', 'Solid', edges)
  const special = hex(c.special)
  if (special && special !== up && special !== down) {
    const seen = measured.special_candles
    const enough = seen && seen.special >= 3
    if (seen?.is_inside_bar || (!enough && c.special_meaning === 'inside_bar')) {
      cs.candles.insideColor = special
      candleRow('Inside candles', kind, special, { ...(seen?.is_inside_bar ? {} : { guess: true }), ...without('inside_candles') })
    } else {
      missing.push(`Some candles are ${special} and the rule behind them could not be worked out from the picture`)
    }
  }

  // ── canvas ──
  const bg = measured.background
  if (bg?.mode === 'gradient') {
    cs.bgMode = 'gradient'
    cs.bgGradient = { top: bg.top, bottom: bg.bottom }
    cs.background = bg.bottom
    canvasRow('Background', 'Gradient', [bg.top, bg.bottom])
  } else if (bg?.color) {
    cs.bgMode = 'solid'
    cs.background = bg.color
    canvasRow('Background', 'Solid', bg.color)
  }
  const across = !!(measured.grid?.horizontal || read.grid?.horizontal), along = !!(measured.grid?.vertical || read.grid?.vertical)
  cs.grid = gridPatchFor(cs.grid, across && along ? 'both' : across ? 'horizontal' : along ? 'vertical' : 'off')
  const gridColor = hex(measured.grid?.color) || hex(read.grid?.color)
  if (across || along) {
    if (gridColor) cs.grid.color = gridColor
    if (measured.grid?.style === 'dashed') cs.grid.style = 'dashed'
    canvasRow('Grid', across && along ? 'Both ways' : across ? 'Horizontal' : 'Vertical', gridColor, without('grid'))
  } else canvasRow('Grid', 'Off')
  const axes = read.axes || {}
  if (hex(axes.price_label_color)) { cs.grid.priceLabelColor = hex(axes.price_label_color) }
  if (hex(axes.date_label_color)) { cs.grid.dateLabelColor = hex(axes.date_label_color) }
  if (hex(axes.price_label_color) || hex(axes.date_label_color)) canvasRow('Price and date labels', 'Text', [hex(axes.price_label_color), hex(axes.date_label_color)])
  cs.logScale = axes.scale === 'log'
  cs.percentScale = axes.scale === 'percent'
  if (cs.logScale || cs.percentScale) canvasRow('Scale', cs.logScale ? 'Log' : 'Percent')
  cs.showPriceLabels = axes.last_price_tag !== false
  cs.showMaLabels = axes.average_price_tags === true
  cs.straightAverages = true   // every other platform draws its averages point to point
  cs.candles.priceLine = axes.last_price_line === true
  cs.extendedHoursShading = read.extended_hours_shading === true
  for (const k of ['high', 'low', 'close']) cs.prevDayLevels[k] = { ...cs.prevDayLevels[k], enabled: read.previous_day_levels === true }
  const marks = read.markers || {}
  cs.markers = { ...cs.markers, earnings: !!marks.earnings, dividends: !!marks.dividends, splits: !!marks.splits, ipo: false,
    // the markers wear the candles' colors (owner 2026-12-31)
    earningsBeat: cs.candles.upBorder, earningsMiss: cs.candles.downBorder, dividendColor: cs.candles.upBorder, splitColor: cs.candles.upBorder }
  if (marks.earnings || marks.dividends || marks.splits) canvasRow('Event markers', 'Candle colors', [cs.candles.upBorder, cs.candles.downBorder], without('event_markers'))

  // ── volume ──
  const v = read.volume || {}
  cs.volume = {
    ...cs.volume, visible: !!v.visible, upColor: hex(v.up, up), downColor: hex(v.down, down), hvcEnabled: false,
    barStyle: v.thin_bars ? 'histogram' : 'columns', displayIn: v.on_price_pane ? 'price' : 'pane', separatePane: !v.on_price_pane,
    ...(v.on_price_pane ? { fullColor: true } : {}),   // these are the colors as drawn: never faded a second time
  }

  // ── averages and indicators ──
  const price = measured.price_pane
  const lower = measured.lower_panes || []
  // A line is as thick against the chart as in the picture; one the pixels can't say takes the reader's word.
  const room = pane?.w > 0 && pane?.h > 0 ? pane : USUAL_PANE
  const shrink = price ? Math.min(room.w / (price[2] - price[0]), room.h / (price[3] - price[1])) : 1
  // Lines that measure within an eighth of the next one were drawn the same: they share one width, never one rounded up
  // beside one rounded down.
  const sizes = [...new Set((read.indicators || []).map((i) => i.thickness).filter((t) => t > 0))].sort((a, b) => a - b)
  const alike = sizes.reduce((sets, t) => { const last = sets.at(-1); if (last && t <= last.at(-1) * 1.125) last.push(t); else sets.push([t]); return sets }, [])
  const drawn = (t) => { const set = alike.find((s) => s.includes(t)) || [t]; return set[Math.floor((set.length - 1) / 2)] }
  const widthOf = (item) => Math.max(1, Math.min(4, Math.round(item.thickness > 0 && price ? drawn(item.thickness) * shrink : item.line_width || 1)))
  const holds = (n) => read.lower_panes?.[n - 1]?.holds || []
  const hosts = {}         // pane number in the picture → the key of the pane that stands for it here
  ;(read.lower_panes || []).forEach((p, i) => { if (v.visible && !v.on_price_pane && holds(i + 1).includes('volume')) hosts[i + 1] = VOLUME_PANE })
  // the first free pane under the candles, for a read that did not say which one
  const freePane = () => (read.lower_panes || []).findIndex((p, i) => !hosts[i + 1]) + 1
  /** `id` into the picture's pane `n`: it opens that pane, or joins what already stands there. */
  const settle = (id, item) => {
    const n = item.pane_number >= 1 ? item.pane_number : item.pane === 'volume' ? Number(Object.keys(hosts).find((k) => hosts[k] === VOLUME_PANE)) || 0 : freePane()
    const host = hosts[n]
    if (host === VOLUME_PANE) cs = setInstanceDisplayTarget(cs, id, 'volume', registry)
    else if (host) cs = setInstanceDisplayTarget(cs, id, paneOfTarget(host), registry)
    else if (n) { hosts[n] = id; if (registry.getDefinition(findInstance(cs, id).defId).placement?.target !== 'pane') cs = setInstanceDisplayTarget(cs, id, 'pane', registry) }
  }
  const unmatched = [], printed = []
  ;(read.indicators || []).forEach((raw, index) => {
    if (raw.removed) return   // its place in the list stays, so every other line keeps its number
    const item = { ...raw }
    const colors = (item.colors || []).map((x) => hex(x)).filter(Boolean)
    let def = item.id === 'not_available' ? null : registry.getDefinition(item.id)
    if (!def) {
      const label = item.label || 'An indicator with no name'
      const mine = custom[index]
      if (!mine) {
        unmatched.push({ index, label: [label, (item.numbers || []).join(', ')].filter(Boolean).join(' '), colors: colors.join(' '),
          where: item.pane_number >= 1 ? `its own pane, number ${item.pane_number} below the candles` : 'drawn over the candles' })
        missing.push(label)
        return
      }
      indicatorRow(index, mine.name || label, 'Custom', colors, true)
      if (!mine.defId) return
      const next = addInstance(cs, mine.defId, registry)
      const had = new Set(cs.indicatorInstances.map((i) => i.instanceId))
      const id = next.indicatorInstances.find((i) => !had.has(i.instanceId))?.instanceId
      if (!id) { missing.push(label); return }
      cs = next
      if (item.pane_number >= 1) settle(id, item)
      return
    }
    if (item.id === 'avwap') { missing.push('Anchored VWAP starts from a date on one stock, so a template can\'t hold it. Add it with the Anchored VWAP drawing tool'); return }
    const inPane = def.placement?.target === 'pane'
    // a pane study with no pane in the picture is only a number printed on the chart
    // (a dollar volume in the volume bars' own legend is a number too: nothing is drawn for it)
    if (inPane && (item.pane_number === 0 || (PRINTED[item.id] && hosts[item.pane_number] === VOLUME_PANE))) {
      if (PRINTED[item.id]) printed.push(PRINTED[item.id])
      else missing.push(`${def.meta?.name || item.label}: the picture shows only its number`)
      return
    }
    // The chart's own volume average stands on the volume bars' scale wherever the bars are drawn.
    if (item.id === 'movingAverage' && item.of === 'volume' && !cs.volume.maPeriod && (v.on_price_pane || !['ema', 'wma', 'vwma', 'hma', 'smma', 'dema', 'tema'].includes(item.average_type))) {
      const period = Math.max(2, Math.min(500, Math.round(item.numbers?.[0] || 50)))
      cs.volume = { ...cs.volume, maPeriod: period, maLineWidth: widthOf(item), ...(colors[0] ? { maColor: colors[0] } : {}) }
      indicatorRow(index, `SMA ${period} of volume`, `${widthOf(item)} px`, colors[0], !item.certain || !['sma', 'none'].includes(item.average_type || 'none'))
      return
    }
    if (item.of === 'volume' && v.on_price_pane) { missing.push('A second average of volume'); return }
    const put = addIndicator(cs, item, widthOf)
    if (!put.id) { missing.push(item.label || item.id); return }
    cs = put.cs
    if (item.pane !== 'price' && item.of !== 'volume' && (inPane || item.pane_number >= 1)) {
      const host = hosts[item.pane_number]
      // an average drawn in another indicator's pane averages that indicator (TradingView's line over its RSI)
      if (item.id === 'movingAverage' && host && host !== VOLUME_PANE) {
        const owner = registry.getDefinition(findInstance(cs, host).defId)
        const plot = owner.plots.find((p) => p.role === 'primary') || owner.plots[0]
        cs = setInstanceInput(cs, put.id, 'source', instanceSource(host, plot.key), registry)
      }
      settle(put.id, item)
    }
    indicatorRow(index, indicatorName(item, findInstance(cs, put.id)), `${widthOf(item)} px`, colors, !item.certain)
    if (item.id === 'vwap' && !/^\d+$/.test(tf || '')) missing.push('VWAP is on, and UCT draws it on intraday charts only')
  })
  for (const n of read.not_matched || []) if (typeof n === 'string' && n.trim()) missing.push(n.trim().slice(0, 120))

  if (v.visible) lineRow('Volume', v.on_price_pane ? 'Under the price' : 'Own pane', [cs.volume.upColor, cs.volume.downColor], without('volume'))

  // ── panes: the picture's own order, each at the picture's own share of the height ──
  if (price && lower.length) {
    const stack = [[PRICE_PANE, price], ...lower.map((b, i) => [hosts[i + 1], b])].filter(([k]) => k).sort((p, q) => p[1][1] - q[1][1])
    const total = stack.reduce((s, [, b]) => s + b[3] - b[1], 0)
    cs = setPaneOrder(cs, stack.map(([k]) => k))
    cs = setPaneSizes(cs, Object.fromEntries(stack.map(([k, b]) => [k, (b[3] - b[1]) / total])))
  }

  // ── watermark: which lines, their exact sizes, where they sit ──
  const w = read.watermark || {}
  const watermarkRow = (fields, color) => {
    const said = WM_FIELDS.filter((f) => fields[f]).join(', ')
    canvasRow('Watermark', said.charAt(0).toUpperCase() + said.slice(1), color, without('watermark'))
  }
  const lines = (measured.watermark?.lines || []).filter((l) => WM_FIELDS.includes(l.field))
  const first = {}
  for (const l of lines) first[l.field] = first[l.field] || l
  if (w.visible && lines.length && price) {
    const pw = price[2] - price[0], ph = price[3] - price[1]
    const box = pane?.w > 0 && pane?.h > 0 ? pane : USUAL_PANE
    const zoom = Math.min(box.w / pw, box.h / ph)
    // the chart draws a mark smaller in a small pane (watermarkFit); divided out, it lands at the picture's size here
    const scale = zoom / watermarkFit(box.w, box.h)
    const fields = Object.fromEntries(WM_FIELDS.map((f) => [f, !!first[f]]))
    const lineSizes = Object.fromEntries(Object.entries(first).map(([f, l]) => [f, Math.round(Math.max(6, Math.min(240, l.font_px * scale)) * 10) / 10]))
    const top = Math.min(...lines.map((l) => l.top)), bottom = Math.max(...lines.map((l) => l.bottom))
    const left = Math.min(...lines.map((l) => l.left)), right = Math.max(...lines.map((l) => l.right))
    const widest = (right - left) * scale * 1.06
    const middle = (top + bottom) / 2
    const lowest = lower.length ? Math.max(...lower.map((b) => b[3])) : price[3]
    const ink = seeThrough(hex(w.color), hex(groundAt(bg, (middle - price[1]) / Math.max(1, lowest - price[1]))))
    const reserved = reservedBlock(fields, watermarkFit(box.w, box.h), lineSizes)
    const share = (n) => Math.round(Math.max(0, Math.min(1, n)) * 1000) / 1000
    cs.watermark = {
      ...cs.watermark, visible: true, sizeScale: 1, lineSizes, weight: WEIGHTS[w.weight] || 500,
      ...(ink ? { color: ink.color, opacity: ink.opacity } : {}),
      align: ['left', 'center', 'right'].includes(w.align) ? w.align : 'center',
      boxW: (WM_BOX_WIDTHS.find(([n]) => n >= widest) || WM_BOX_WIDTHS[WM_BOX_WIDTHS.length - 1])[0],
      lines: { ...fields, interval: w.ticker_line_has_timeframe === true, logo: w.has_logo === true },
      x: share(((left + right) / 2 - price[0]) / pw),
      y: share(((top - price[1]) * zoom + reserved / 2) / box.h),
    }
    watermarkRow(fields, hex(w.color))
  } else if (w.added) {
    // asked for in words, on a picture that has none: UCT's own, in the color asked for
    cs.watermark = { ...cs.watermark, visible: true, ...(hex(w.color) ? { color: hex(w.color) } : {}) }
    watermarkRow(cs.watermark.lines, hex(w.color))
  } else {
    cs.watermark = { ...cs.watermark, visible: false }
    if (w.visible) missing.push('A watermark is there, and its size could not be measured')
  }

  // ── header ──
  const h = read.header || {}
  const stats = [...new Set([...(h.stats || []), ...printed])].filter((k) => HEADER_STAT_BY_KEY[k])
  const buttons = [...new Set((read.timeframe_buttons || []).map(buttonCode).filter(Boolean))]
  if (tf && buttons.length && !buttons.includes(tf)) buttons.push(tf)
  cs.header = {
    ...cs.header, fields: stats, showChange: h.shows_change !== false,
    // a chart that names only the company still says its ticker here: the template is for every symbol
    titleMode: h.title === 'ticker' ? 'ticker' : 'both',
    ...(buttons.length >= 2 ? {
      timeframes: buttons,
      customTimeframes: buttons.filter((b) => !CHART_DEFAULTS.header.timeframes.includes(b)),
    } : {}),
  }
  for (const { stat, days } of h.stat_days || []) {
    const own = OVER_DAYS[stat], at = cs.header.fields.indexOf(stat)
    if (!own || at < 0 || !(days >= 2 && days <= 250) || days === own.days) continue
    if (!own.defId) { missing.push(`${HEADER_STAT_BY_KEY[stat].label} is over ${own.days} days here, ${days} in the picture`); continue }
    const patch = addCustomStatPatch(cs.header, { defId: own.defId, plotKey: own.plotKey, inputs: own.inputs(days), name: own.name(days) }, cs.header.fields)
    if (!patch.fields) continue
    const key = patch.fields[patch.fields.length - 1]
    const fields = patch.fields.slice(0, -1)
    fields[at] = key   // in the stat's own place in the row
    cs.header = { ...cs.header, ...patch, fields, statLabels: { ...cs.header.statLabels, [key]: own.name(days) } }
  }
  if (tf) canvasRow('Timeframe', tfLabel(tf))
  if (stats.length) canvasRow('Stats', cs.header.fields.map((k) => cs.header.statLabels?.[k] || HEADER_STAT_BY_KEY[k]?.label).join(', '), [], without('stats'))

  const place = { tradingview: 'TradingView', deepvue: 'DeepVue', tc2000: 'TC2000', thinkorswim: 'thinkorswim', stockcharts: 'StockCharts', marketsurge: 'MarketSurge' }[read.platform]
  return { settings: mergeChartSettings(cs), tf, name: `${place || 'Picture'}${tf ? ` ${tfLabel(tf)}` : ''}`, items, missing: [...new Set(missing)], unmatched }
}
