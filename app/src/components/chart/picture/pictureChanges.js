// "REMOVE THE EMA 2, MAKE THE BACKGROUND BLACK" (owner 2026-12-31): a change to what was read from a picture, before the
// template is saved. A change is `{ settings: [{ what, value }], lines: [{ number, remove, … }] }`, the shape
// `POST /api/chart-picture/change` answers with and a row's own × sends. It is applied to the ANSWER (what the picture
// was read as), and `templateFromPicture` builds the chart from that as it always does: one way to a template, and undo
// is the answer without the last change.
//
// ⛔ PURE. A name or a value it does not know changes nothing.
import * as registry from '../engine/nativeRegistry'
import { HEADER_STAT_BY_KEY } from '../headerStatCatalog'
import { buttonCode, PRINTED } from './pictureTemplate'

const color = (v) => (/^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : null)
const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase()
const oneOf = (...all) => (v) => (all.includes(v) ? v : null)
const onOff = (v) => (v === 'on' ? true : v === 'off' ? false : null)

/** A candle's color takes along the outline and wick that were the same color. */
const candle = (side) => (a, v) => {
  const c = a.read.candles, was = c[side]
  for (const k of [`${side}_border`, `${side}_wick`]) if (!c[k] || same(c[k], was)) c[k] = v
  c[side] = v
}
const outline = (side) => (a, v) => { a.read.candles[`${side}_border`] = v; a.read.candles[`${side}_wick`] = v }

/** Each setting: how its value is read (null = not a value), and what it writes. The names are `CHANGES` on the server. */
const SETTINGS = {
  candle_type: [oneOf('candles', 'hollow', 'bars', 'hlc', 'line', 'area'), (a, v) => { a.read.candles.type = v }],
  up_candles: [color, candle('up')],
  down_candles: [color, candle('down')],
  up_outline: [color, outline('up')],
  down_outline: [color, outline('down')],
  inside_candles: [(v) => (v === 'off' ? '' : color(v)), (a, v) => {
    a.read.candles.special = v
    a.measured.special_candles = v ? { is_inside_bar: true } : null
  }],
  background: [color, (a, v) => { a.measured.background = { mode: 'solid', color: v } }],
  background_bottom: [(v) => (v === 'off' ? '' : color(v)), (a, v) => {
    const top = a.measured.background?.color || a.measured.background?.top
    if (top) a.measured.background = v ? { mode: 'gradient', top, bottom: v } : { mode: 'solid', color: top }
  }],
  grid: [oneOf('off', 'both', 'horizontal', 'vertical'), (a, v) => {
    const on = { horizontal: v === 'both' || v === 'horizontal', vertical: v === 'both' || v === 'vertical' }
    a.read.grid = { ...a.read.grid, ...on }
    a.measured.grid = { ...a.measured.grid, ...on }
  }],
  grid_color: [color, (a, v) => { a.measured.grid = { ...a.measured.grid, color: v } }],
  axis_labels: [color, (a, v) => { a.read.axes = { ...a.read.axes, price_label_color: v, date_label_color: v } }],
  scale: [oneOf('linear', 'log', 'percent'), (a, v) => { a.read.axes = { ...a.read.axes, scale: v } }],
  last_price_line: [onOff, (a, v) => { a.read.axes = { ...a.read.axes, last_price_line: v } }],
  volume: [onOff, (a, v) => { a.read.volume.visible = v }],
  volume_up: [color, (a, v) => { a.read.volume.up = v }],
  volume_down: [color, (a, v) => { a.read.volume.down = v }],
  volume_place: [oneOf('price', 'pane'), (a, v) => { a.read.volume.on_price_pane = v === 'price' }],
  event_markers: [onOff, (a, v) => { a.read.markers = { earnings: v, dividends: v, splits: v } }],
  watermark: [onOff, (a, v) => { a.read.watermark = { ...a.read.watermark, visible: v, added: v } }],
  watermark_color: [color, (a, v) => { a.read.watermark = { ...a.read.watermark, color: v } }],
  timeframe: [buttonCode, (a, v) => { a.read.timeframe = { code: v } }],
  title: [oneOf('ticker', 'both'), (a, v) => { a.read.header.title = v }],
  stats: [(v) => (v === 'off' ? [] : v.split(/[\s,]+/).filter((k) => HEADER_STAT_BY_KEY[k])), (a, v) => {
    a.read.header.stats = v
    // a number the picture printed for an indicator is a stat too, and the new list is the whole list
    for (const i of a.read.indicators) if (i.pane_number === 0 && PRINTED[i.id]) i.removed = true
  }],
}
export const CHANGE_NAMES = Object.keys(SETTINGS)

const given = (v) => (v && v !== 'same' ? v : undefined)

function changeLine(answer, line) {
  const list = answer.read.indicators
  const own = {
    average_type: given(line.average_type), of: given(line.of), line_style: given(line.style),
    ...(line.width >= 1 ? { line_width: Math.min(4, Math.round(line.width)), thickness: null } : {}),
    ...(line.numbers?.length ? { numbers: line.numbers } : {}),
  }
  for (const k of Object.keys(own)) if (own[k] === undefined) delete own[k]
  const shade = color(line.color || '')
  if (!line.number) {
    if (line.remove || !registry.getDefinition(given(line.id))) return
    list.push({
      id: line.id, label: '', numbers: [], average_type: 'none', of: 'price', line_width: 1, line_style: 'solid',
      pane: line.id === 'movingAverage' && own.of !== 'volume' ? 'price' : undefined, certain: true, ...own, colors: shade ? [shade] : [],
    })
    return
  }
  const was = list[line.number - 1]
  if (!was || was.removed) return
  if (line.remove) { was.removed = true; return }
  if (was.id === 'not_available') return
  Object.assign(was, own)
  if (own.numbers || own.average_type) was.certain = true   // the member said it
  if (shade) was.colors = [shade, ...(was.colors || []).slice(1)]
}

/** `answer` with `change` made, as a new object. */
export function applyChange(answer, change) {
  const next = JSON.parse(JSON.stringify(answer))
  next.measured = next.measured || {}
  for (const k of ['candles', 'volume', 'header']) next.read[k] = next.read[k] || {}
  next.read.indicators = next.read.indicators || []
  for (const { what, value } of change?.settings || []) {
    const [parse, write] = Object.hasOwn(SETTINGS, what) ? SETTINGS[what] : []
    const v = parse ? parse(String(value ?? '').trim()) : null
    if (v != null) write(next, v)
  }
  for (const line of change?.lines || []) changeLine(next, line)
  return next
}

const GRID_SAID = { 'Both ways': 'both', Horizontal: 'horizontal', Vertical: 'vertical' }

/** The chart as it is now, for a question in words: every line by the number a change names it with. */
export function chartNow(answer, made) {
  const cs = made.settings, list = answer.read.indicators || []
  return {
    settings: {
      candle_type: cs.chartType, up_candles: cs.candles.upColor, down_candles: cs.candles.downColor,
      up_outline: cs.candles.upBorder, down_outline: cs.candles.downBorder, inside_candles: cs.candles.insideColor || 'off',
      background: cs.bgMode === 'gradient' ? cs.bgGradient.top : cs.background, background_bottom: cs.bgMode === 'gradient' ? cs.bgGradient.bottom : 'off',
      grid: GRID_SAID[made.items.find((i) => i.name === 'Grid')?.value] || 'off', grid_color: cs.grid.color, axis_labels: cs.grid.priceLabelColor,
      scale: cs.logScale ? 'log' : cs.percentScale ? 'percent' : 'linear', last_price_line: cs.candles.priceLine ? 'on' : 'off',
      volume: cs.volume.visible ? 'on' : 'off', volume_up: cs.volume.upColor, volume_down: cs.volume.downColor,
      volume_place: cs.volume.displayIn, event_markers: cs.markers.earnings || cs.markers.dividends || cs.markers.splits ? 'on' : 'off',
      watermark: cs.watermark.visible ? 'on' : 'off', timeframe: made.tf, title: cs.header.titleMode,
      stats: (answer.read.header?.stats || []).join(' ') || 'off',
    },
    lines: made.items.filter((i) => i.line != null).map((i) => ({
      number: i.line + 1, name: i.name, id: list[i.line].id === 'not_available' ? 'custom' : list[i.line].id, color: i.colors[0] || '', width: i.value,
    })),
  }
}
