// app/src/components/chart/engine/tableCellDrawing.js
//
// ⭐⭐ (2026-12-30) WHAT A TABLE CELL DRAWS BESIDE ITS TEXT: a small chart of a list of numbers, and a gauge.
//
// `bar.table`'s cell takes `spark` and `meter` (`jsLane/prelude.js::__ospark` / `__ometer` check and shape them once). The
// render state carries them through `cellDrawing`, and `objectTableDom.js`, the one builder of our tables, puts them in the
// cell, so the chart and the board's table show one picture.
//
// ⛔ SIZED IN `em`. A table is written smaller when it is long, scaled to fit a phone and tightened to stay in its pane, all
// by its type: a drawing in pixels would keep its size and push the numbers out.
// ⛔ ONLY A CSS COLOUR REACHES THE PAGE (`objectColour.js`); with none named it is the cell's own ink.
import { cssColourOrNone } from './objectColour.js'

const SVG = 'http://www.w3.org/2000/svg'
const W = 100
const H = 20
const PAD = 1.5
const n2 = (v) => Math.round(v * 100) / 100
const isNum = (v) => typeof v === 'number' && Number.isFinite(v)

/** The drawing part of one cell's props, its colours resolved by `paint`: `{}` for a cell that draws nothing. */
export function cellDrawing(props, paint) {
  const out = {}
  const { spark, meter } = props || {}
  if (spark && Array.isArray(spark.values) && spark.values.some(isNum)) {
    out.spark = { values: spark.values.map((v) => (isNum(v) ? v : null)), style: spark.style || 'line',
      color: paint(spark.color, undefined), down: paint(spark.down, undefined) }
  }
  if (meter && isNum(meter.at)) out.meter = { at: Math.max(0, Math.min(1, meter.at)), color: paint(meter.color, undefined) }
  return out
}

export const cellDraws = (cell) => !!(cell && (cell.spark || cell.meter))

/** Where the list's values sit in the `W` by `H` box: `{x(i), y(v), zero}`. Bars always include zero, a line never does
 *  (a price near 500 would be a flat one). A list of one value, or of equal ones, sits in the middle. */
export function sparkScale(values, style) {
  const held = values.filter(isNum)
  let lo = Math.min(...held)
  let hi = Math.max(...held)
  if (style === 'bars') { lo = Math.min(lo, 0); hi = Math.max(hi, 0) }
  const flat = hi === lo
  const y = (v) => (flat ? H / 2 : PAD + (1 - (v - lo) / (hi - lo)) * (H - 2 * PAD))
  const x = (i) => (values.length < 2 ? W / 2 : PAD + (i / (values.length - 1)) * (W - 2 * PAD))
  return { x, y, zero: style === 'bars' && !flat ? y(0) : H - PAD }
}

/** The runs of neighbouring values: a gap in the list is a gap in the line. */
function runsOf(values) {
  const runs = []
  let run = null
  values.forEach((v, i) => {
    if (!isNum(v)) { run = null; return }
    if (!run) { run = []; runs.push(run) }
    run.push([i, v])
  })
  return runs
}

const make = (doc, tag, attrs, parent) => {
  const el = doc.createElementNS(SVG, tag)
  for (const k of Object.keys(attrs)) el.setAttribute(k, String(attrs[k]))
  if (parent) parent.appendChild(el)
  return el
}

function sparkElement(spark, doc) {
  const { values, style } = spark
  const ink = cssColourOrNone(spark.color) || 'currentColor'
  const below = cssColourOrNone(spark.down) || ink
  const at = sparkScale(values, style)
  const last = [...values].reverse().find(isNum)
  const svg = make(doc, 'svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img', 'data-uct-cell-spark': style,
    'aria-label': `Small chart of ${values.length} values, the last ${n2(last)}` })
  svg.style.width = '6em'
  svg.style.height = '1.2em'
  if (style === 'bars') {
    const step = W / values.length
    values.forEach((v, i) => {
      if (!isNum(v)) return
      const top = Math.min(at.y(v), at.zero)
      make(doc, 'rect', { x: n2(i * step + step * 0.1), y: n2(top), width: n2(step * 0.8), height: n2(Math.max(0.6, Math.abs(at.y(v) - at.zero))),
        fill: v < 0 ? below : ink }, svg)
    })
    return svg
  }
  for (const run of runsOf(values)) {
    const pts = run.map(([i, v]) => `${n2(at.x(i))},${n2(at.y(v))}`)
    // a value alone between two gaps is a dash, or it would not be seen
    if (run.length === 1) pts.push(`${n2(at.x(run[0][0]) + 1.5)},${n2(at.y(run[0][1]))}`)
    if (style === 'area') {
      make(doc, 'polygon', { points: `${pts[0].split(',')[0]},${H} ${pts.join(' ')} ${pts[pts.length - 1].split(',')[0]},${H}`, fill: ink, 'fill-opacity': 0.25 }, svg)
    }
    make(doc, 'polyline', { points: pts.join(' '), fill: 'none', stroke: ink, 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke',
      'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg)
  }
  return svg
}

function meterElement(meter, doc) {
  const el = doc.createElement('span')
  el.setAttribute('role', 'img')
  el.setAttribute('aria-label', `Gauge at ${Math.round(meter.at * 100)}%`)
  el.setAttribute('data-uct-cell-meter', String(n2(meter.at * 100)))
  const track = doc.createElement('span')
  const bar = doc.createElement('span')
  Object.assign(el.style, { position: 'relative', width: '5em', height: '0.6em', borderRadius: '0.3em', overflow: 'hidden' })
  Object.assign(track.style, { position: 'absolute', left: '0', top: '0', right: '0', bottom: '0', background: 'currentColor', opacity: '0.18' })
  Object.assign(bar.style, { position: 'absolute', left: '0', top: '0', bottom: '0', width: `${n2(meter.at * 100)}%`, borderRadius: '0.3em',
    background: cssColourOrNone(meter.color) || 'currentColor' })
  el.appendChild(track)
  el.appendChild(bar)
  return el
}

/** Put the cell's drawings before its text, on one line with it. */
export function putCellDrawing(td, cell, doc) {
  const first = td.firstChild
  const put = (el) => {
    el.style.display = 'inline-block'
    el.style.verticalAlign = 'middle'
    if (first) el.style.marginRight = '0.4em'
    td.insertBefore(el, first)
  }
  if (cell.spark) put(sparkElement(cell.spark, doc))
  if (cell.meter) put(meterElement(cell.meter, doc))
}
