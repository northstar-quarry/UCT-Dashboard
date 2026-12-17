// ⭐⭐ (2026-12-13, path 69-99 M3) TWO THINGS A PINE PLOT DRAWS THAT A JAVASCRIPT INDICATOR COULD NOT.
//
//   1. AN OUTPUT DRAWN SHIFTED (Pine's `plot(close, offset = -26)`). ⚰️ multi_part-016: "add the lagging span back" to a
//      JavaScript Ichimoku was declined (`unsupported:js-declined`: "a JavaScript indicator only draws each value on its
//      own bar"). Now `offset: -26` draws each bar's value 26 bars back (`plots[].displace`), `offset: '<int input>'` at the
//      member's setting (`plots[].displaceInput`); the column keeps each value on the bar that computed it. A positive
//      literal is the tree's `x[N]`: the column itself moves N bars later.
//   2. A MARKER AT A PRICE, WITH A SIZE (Pine's `plotshape(cond ? 0 : na, location = location.absolute, size = size.large)`).
//      ⚰️ edit_followup-005 / house_gallery-014: squeeze dots asked "on the zero line, larger, squares" rode each histogram
//      bar ('above' / 'below' markers) and could not be sized. Now `position: 'value'` draws the mark at the number the
//      script returns (0 is the zero line) and `size` is Pine's five sizes or a multiplier. The mark is still an event
//      column (1 where it marks), so an alert on it reads the bars the chart marks.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import { loadSandbox, runScript, ScriptLaneError } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { validateDefinition } from './defSchema'
import { drawShiftOf, displacedColumn } from './binder'
import { markersFor, paintGlyphMarkers } from './markerPrimitive'
import { chartSignalBars } from './alertMarks.js'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import './jsLane/install.js'

const ROOT = path.resolve(globalThis.process.cwd(), '..')
const BARS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/js_drawings_parity.json'), 'utf8')).bars
const CONTRACT = fs.readFileSync(path.join(ROOT, 'api/data/script_lane_contract.md'), 'utf8')
let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

const run = (source) => {
  const r = runScript(Q, source, { bars: BARS })
  const def = definitionFromScript({ source }, r.meta, { id: 'u_jsm3000001' })
  return { r, def, plot: (k) => def.plots.find((p) => p.key === k) }
}
const refusal = (source) => {
  try { runScript(Q, source, { bars: BARS }); return null } catch (e) { return e instanceof ScriptLaneError ? e.code : String(e) }
}
const ICHI = (lag) => `indicator({ pane: 'price', inputs: { lagLen: { type: 'int', default: -26, min: -200, max: 0 } },
  outputs: { lag: { type: 'line', color: '#7e57c2', offset: ${lag} } }, compute(bar) { return { lag: bar.close } } })`

describe('1. an output drawn shifted (offset)', () => {
  it('⭐⭐ THE CASE: the lagging span is the close drawn 26 bars back; its column stays on its own bar', () => {
    const { r, def, plot } = run(ICHI(-26))
    expect(validateDefinition(def).errors || []).toEqual([])
    const p = plot('lag')
    expect(p.displace).toBe(-26)
    expect(drawShiftOf(p, def, {})).toBe(-26)
    const col = r.columns.lag
    expect(Array.from(col)).toEqual(BARS.map((b) => b.c))                  // the column: each bar's own close
    const drawn = displacedColumn(col, drawShiftOf(p, def, {}))
    expect(drawn[0]).toBe(BARS[26].c)                                      // bar 0 shows the close 26 bars later
    expect(Number.isNaN(drawn[BARS.length - 1])).toBe(true)                // the newest 26 bars carry nothing
  })

  it('an offset the member sets: an int input names it, and the drawing follows the setting', () => {
    const { def, plot } = run(ICHI("'lagLen'"))
    expect(validateDefinition(def).errors || []).toEqual([])
    expect(plot('lag').displaceInput).toEqual({ key: 'lagLen', scale: 1, add: 0 })
    expect(drawShiftOf(plot('lag'), def, {})).toBe(-26)
    expect(drawShiftOf(plot('lag'), def, { lagLen: -9 })).toBe(-9)
  })

  // ⭐⭐ (2026-12-14, set d drawing_set-D001) a pivot confirmed 'right' bars later, drawn on the pivot's own bar while
  // 'right' is a setting: '-right' is that setting's value BACK ('right' alone moves it that many bars later)
  it('a pivot marker drawn back by a positive setting: offset \'-right\'', () => {
    const src = (off) => `indicator({ pane: 'price', inputs: { right: { type: 'int', default: 2, min: 1, max: 10 } },
  outputs: { piv: { type: 'marker', position: 'above', offset: ${off} } },
  compute(bar) { return { piv: bar.index % 7 === 0 } } })`
    const { def, plot } = run(src("'-right'"))
    expect(validateDefinition(def).errors || []).toEqual([])
    expect(plot('piv').displaceInput).toEqual({ key: 'right', scale: -1, add: 0 })
    expect(drawShiftOf(plot('piv'), def, {})).toBe(-2)
    expect(drawShiftOf(plot('piv'), def, { right: 5 })).toBe(-5)
    const fwd = run(src("'right'"))                                  // CONTROL: the plain name moves it later
    expect(drawShiftOf(fwd.plot('piv'), fwd.def, {})).toBe(2)
    expect(refusal(src("'-nope'"))).toBe('script:output')            // ⛔ a name no int setting has: refused by name
  })

  it('a positive offset is the tree\'s x[N]: the column moves N bars later, and nothing else is stored', () => {
    const { r, plot } = run(ICHI(3))
    expect(plot('lag').displace).toBe(undefined)
    expect(Number.isNaN(r.columns.lag[2])).toBe(true)
    expect(r.columns.lag[3]).toBe(BARS[0].c)
  })

  it('CONTROL: no offset draws on its own bar, as before', () => {
    const { plot } = run(ICHI(0))
    expect(plot('lag').displace).toBe(undefined)
    expect(plot('lag').displaceInput).toBe(undefined)
  })

  it('⛔ an offset that is not a whole number of bars, a setting that is not an int, or on an output that cannot shift: refused by name', () => {
    expect(refusal(ICHI(1.5))).toBe('script:output')
    expect(refusal(ICHI(501))).toBe('script:output')
    expect(refusal(ICHI("'nope'"))).toBe('script:output')
    expect(refusal(`indicator({ outputs: { z: { type: 'hline', price: 0, offset: -2 } }, compute() { return {} } })`)).toBe('script:output')
  })
})

const SQZ = (ret, extra = '') => `indicator({ pane: 'own', outputs: {
    mom: { type: 'histogram', color: '#26a69a' },
    on: { type: 'marker', position: 'value', shape: 'square', size: 'large', color: '#f23645'${extra} } },
  compute(bar) { const m = bar.close - bar.open; return { mom: m, on: ${ret} } } })`

describe('2. a marker at a value, with a size', () => {
  it('⭐⭐ THE CASE: squeeze squares sit ON the zero line, large, and only on the bars they mark', () => {
    const { r, def, plot } = run(SQZ('bar.close > bar.open ? 0 : null'))
    expect(validateDefinition(def).errors || []).toEqual([])
    const p = plot('on')
    expect(p.marker).toMatchObject({ shape: 'square', size: 1.5, at: 'on__at' })
    expect(plot('on__at')).toMatchObject({ hidden: true })
    const marks = markersFor({ column: r.columns.on, times: BARS.map((_, i) => i), marker: p.marker, color: '#f23645', atColumn: r.columns.on__at })
    const want = BARS.map((b, i) => (b.c > b.o ? i : -1)).filter((i) => i >= 0)
    expect(want.length).toBeGreaterThan(0)
    expect(marks.map((m) => m.time)).toEqual(want)
    for (const m of marks) expect(m).toMatchObject({ position: 'atPriceMiddle', price: 0, size: 1.5, shape: 'square' })
    // the alert reads the bars the chart marks: the event column, never the price (0 would read "not marked")
    expect(chartSignalBars(r.columns.on, { kind: 'event', policy: 'is_true' })).toEqual(want)
  })

  it('the glyph painter stands an extended shape on its own price', () => {
    const ys = []
    const ctx = { save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {}, stroke() {}, fillRect() {}, strokeRect() {},
      arc() {}, rect() {}, translate() {}, rotate() {}, fillText() {}, set fillStyle(v) {}, set strokeStyle(v) {}, set lineWidth(v) {}, set font(v) {}, set textAlign(v) {}, set textBaseline(v) {} }
    paintGlyphMarkers(ctx, [{ time: 1, shape: 'diamond', position: 'atPriceMiddle', price: 0, color: '#fff' }], {
      timeToX: () => 10, priceToY: (p) => { ys.push(p); return 50 }, barAt: () => ({ high: 5, low: -5, value: 3 }), height: 100 })
    expect(ys).toEqual([0])
  })

  it('CONTROL: an above / below marker has no price, and the size of a signal that names none (2026-12-16: 1.5)', () => {
    const { plot } = run(`indicator({ outputs: { d: { type: 'marker', position: 'below' }, s: { type: 'marker', position: 'above', size: 'small' },
      t: { type: 'marker', position: 'below', char: 'B' } }, compute(bar) { return { d: bar.close > bar.open, s: bar.close < bar.open, t: bar.close > bar.open } } })`)
    expect(plot('d').marker.at).toBe(undefined)
    expect(plot('d').marker.size).toBe(1.5)
    expect(plot('s').marker.size).not.toBe(1.5)                                 // a size the script names is drawn as named
    expect(plot('t').marker.size).toBe(undefined)                               // a marker with text keeps the chart's own
  })

  it('a numeric size is the chart\'s multiplier', () => {
    expect(run(SQZ('0', '').replace("size: 'large'", 'size: 2.5')).plot('on').marker.size).toBe(2.5)
  })

  it('⛔ a value marker returning true (no price), or a size outside the chart\'s: refused by name', () => {
    expect(refusal(SQZ('true'))).toBe('script:output')
    // (2026-12-14, set d stats_table-D005) an above/below marker returning a colour string never fired, and nothing refused
    expect(refusal(`indicator({ pane: 'price', outputs: { f: { type: 'marker', position: 'below' } }, compute(bar) { return { f: bar.close > bar.open ? '#26a69a' : null } } })`)).toBe('script:output')
    expect(refusal(`indicator({ pane: 'price', outputs: { f: { type: 'marker', position: 'below' } }, compute(bar) { return { f: bar.close > bar.open } } })`)).toBe(null)   // CONTROL
    // (2026-12-14, set d picture-D005) { value, color } was DROPPED with no refusal: the dots never drew and no check saw it
    expect(refusal(SQZ("bar.close > bar.open ? { value: 0, color: '#ff0000' } : null"))).toBe('script:output')
    expect(refusal(SQZ('0').replace("size: 'large'", 'size: 9'))).toBe('script:output')
  })

  it('the writer is told both, one line each', () => {
    expect(CONTRACT).toMatch(/offset: -26/)
    expect(CONTRACT).toMatch(/position: 'value'/)
    expect(CONTRACT).toMatch(/bar\.tf\(code, src = 'close', k = 0\)/)
  })
})

// ⭐⭐ (2026-12-16, capability set K027: an Ichimoku cloud whose green / red ran 25 bars out of step with the spans it shades)
// A FILL BETWEEN TWO SHIFTED LINES IS SHIFTED WITH THEM. The band's first edge and its colour were written on the bar that
// computed them while the lines themselves were drawn 25 bars later.
describe('3. a fill between shifted lines moves with them', () => {
  const CLOUD = (off) => `indicator({ pane: 'price', inputs: { ahead: { type: 'int', default: 3, min: 0, max: 50 } },
    outputs: { a: { type: 'line', offset: ${off} }, b: { type: 'line', offset: ${off} },
      cloud: { type: 'fill', between: ['a', 'b'], color: '#26a69a33' } },
    compute(bar) { const a = bar.close, b = bar.open
      return { a, b, cloud: a >= b ? '#26a69a33' : '#ef535033' } } })`
  it('⭐ a literal offset ahead: the band edge and its colour sit on the bar the lines are drawn on', () => {
    const { r } = run(CLOUD(3))
    const plain = runScript(Q, CLOUD(0), { bars: BARS })
    for (const i of [3, 10, BARS.length - 1]) {
      expect(r.columns.a[i]).toBe(BARS[i - 3].c)                            // the line: moved 3 bars later
      expect(r.columns.cloud[i]).toBe(r.columns.a[i])                       // the band's edge: the line it rides, where it is drawn
      expect(r.columns.cloud__color[i]).toBe(plain.columns.cloud__color[i - 3])   // and the colour computed for that value
    }
    expect(r.columns.cloud[0] === null || Number.isNaN(r.columns.cloud[0])).toBe(true)
  })
  it('⭐ an offset the member sets, or one drawn back: the band is drawn shifted as its first edge is', () => {
    const set = run(CLOUD("'ahead'"))
    expect(set.plot('cloud').displaceInput).toEqual(set.plot('a').displaceInput)
    expect(drawShiftOf(set.plot('cloud'), set.def, { ahead: 7 })).toBe(7)
    const back = run(CLOUD(-4))
    expect(back.plot('cloud').displace).toBe(-4)
  })
  it('a fill between lines that are not shifted is untouched', () => {
    const { r, plot } = run(CLOUD(0))
    expect(r.columns.cloud[5]).toBe(BARS[5].c)
    expect(plot('cloud').displace).toBeUndefined(); expect(plot('cloud').displaceInput).toBeUndefined()
  })
})
