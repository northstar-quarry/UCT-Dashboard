// ⭐⭐ (2026-12-16, capability K027 / K028: "a forward-shifted cloud is cut off at the last bar") THE PART OF A LINE DRAWN AHEAD
// THAT FALLS PAST THE NEWEST BAR IS DRAWN. A series holds no point where the chart has no bar, so the sandbox hands the
// tail to the drawing layer: each line as a path by bar index, a fill between two lines as closed shapes in its colours.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { DRAWING_CAPS } from './jsLane/jsRun.js'
import './jsLane/install.js'
import { scriptObjectsPayload } from './jsLane/scriptDrawings.js'

let Q
beforeAll(async () => { Q = await loadSandbox() })
const N = 40
const BARS = Array.from({ length: N }, (_, i) => ({ t: 1700000000 + 86400 * i, o: 100 + i, h: 101 + i, l: 99 + i, c: 100 + i, v: 1000 }))
const run = (src, opts = {}) => runScript(Q, src, { bars: BARS, ...opts })
const ahead = (r, id) => r.drawings.find((d) => d.id === id)

const CLOUD = `indicator({ name: 'Cloud', inputs: { shift: { type: 'int', default: 5, min: 1, label: 'Displacement' } },
  outputs: { a: { type: 'line', color: '#26a69a', offset: 'shift' }, b: { type: 'line', color: '#ef5350', width: 1, offset: 'shift' },
    cloud: { type: 'fill', between: ['a', 'b'] }, plain: { type: 'line' } },
  compute(bar) { const up = bar.index % 8 < 4; return { a: bar.close + (up ? 2 : -2), b: bar.close, cloud: up ? '#26a69a40' : '#ef535040', plain: bar.close } } })`

describe('a line shifted ahead by a setting', () => {
  it('THE FINDING: its newest values are drawn past the last bar, from the value on the last bar on', () => {
    const r = run(CLOUD)
    const a = ahead(r, 'ahead:a')
    expect(a.kind).toBe('polyline')
    expect(a.props.points.map((p) => p.x)).toEqual([39, 40, 41, 42, 43, 44])   // the last bar, then 5 ahead
    expect(a.props.points.map((p) => p.y)).toEqual(Array.from(r.columns.a).slice(-6))   // the column's own newest values
    expect(a.props.line_color).toBe('#26A69A')
    expect([a.props.line_width, ahead(r, 'ahead:b').props.line_width]).toEqual([2, 1])
    expect(ahead(r, 'ahead:plain')).toBeUndefined()                            // an unshifted line has no tail
    expect(Array.from(r.columns.a)).toHaveLength(N)                            // the column itself is untouched
  })

  it('follows the member\'s setting, and a shift back or of zero draws nothing ahead', () => {
    expect(ahead(run(CLOUD, { inputs: { shift: 12 } }), 'ahead:a').props.points.at(-1).x).toBe(39 + 12)
    const back = run(CLOUD.replace(/offset: 'shift'/g, "offset: '-shift'"))
    expect(back.drawings.filter((d) => String(d.id).startsWith('ahead:'))).toEqual([])
  })

  it('the fill between two such lines is drawn ahead in its own colours, one closed shape per run of a colour', () => {
    const r = run(CLOUD)
    const shapes = r.drawings.filter((d) => String(d.id).startsWith('ahead:cloud:'))
    expect(shapes.length).toBeGreaterThanOrEqual(2)                            // the colour changes inside the last 5 bars
    for (const s of shapes) {
      expect(s.props.closed).toBe(true)
      expect(['#26A69A40', '#EF535040']).toContain(s.props.fill_color)
      expect(s.props.points.length % 2).toBe(0)                                // one edge out, the other back
      expect(Math.max(...s.props.points.map((p) => p.x))).toBeLessThanOrEqual(39 + 5)
    }
    // together they cover the last bar to the newest value, with no gap between runs
    const xs = shapes.flatMap((s) => s.props.points.map((p) => p.x))
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([39, 44])
  })

  it('a tail is never called a drawing on the forming bar, and reaches the chart as a polyline', () => {
    const r = run(CLOUD)
    const payload = scriptObjectsPayload(r.drawings, { barCount: N, forming: true })
    expect(payload.formingIds).toEqual([])
    expect(payload.live.filter((o) => o.family === 'polyline').length).toBeGreaterThanOrEqual(4)
  })
})

describe('a literal offset ahead', () => {
  const SRC = `indicator({ name: 'x', outputs: { a: { type: 'line', color: '#2962ff', offset: 3 } }, compute(bar) { return { a: bar.close } } })`
  it('moves the column 3 bars later, and the 3 values that fell off its end are drawn ahead', () => {
    const r = run(SRC)
    expect(Array.from(r.columns.a).slice(-2)).toEqual([135, 136])              // bar 39 shows bar 36's close
    expect(ahead(r, 'ahead:a').props.points).toEqual([{ x: 39, y: 136 }, { x: 40, y: 137 }, { x: 41, y: 138 }, { x: 42, y: 139 }])
  })
})

describe('where nothing is drawn', () => {
  it('CONTROL: never further ahead than the chart places a drawing, nor than the bars it has values for', () => {
    const r = run(CLOUD.replace('min: 1,', 'min: 1, max: 5000,'), { inputs: { shift: 2000 } })
    const xs = ahead(r, 'ahead:a').props.points.map((p) => p.x)
    expect(Math.max(...xs)).toBeLessThanOrEqual(39 + DRAWING_CAPS.maxFutureBars)
    expect(xs.length).toBeLessThanOrEqual(N)
  })
  it('CONTROL: a marker or a histogram shifted ahead has no path, and an id the script already uses is the script\'s', () => {
    const r = run(`indicator({ name: 'x', outputs: { m: { type: 'marker', offset: 2 }, h: { type: 'histogram', offset: 2 }, a: { type: 'line', offset: 2 } },
      compute(bar) { if (bar.isLast) bar.label('ahead:a', bar.index, bar.close, 'mine'); return { m: bar.index % 5 === 0, h: bar.close, a: bar.close } } })`)
    expect(r.drawings.map((d) => [d.id, d.kind])).toEqual([['ahead:a', 'label']])
  })
})

// (2026-12-16, capability K028: "the part of an offset line drawn past the last bar changes to blue") a line coloured bar by
// bar handed its continuation over with no colour at all, so the drawing layer used its own default.
describe('a shifted line coloured bar by bar', () => {
  const SRC = (ret) => `indicator({ name: 'C', inputs: { shift: { type: 'int', default: 6, min: 1, label: 'Displacement' } },
    outputs: { a: { type: 'line', color: '#787b86', offset: 'shift', barColor: true } },
    compute(bar) { return { a: ${ret} } } })`
  const tails = (r) => r.drawings.filter((d) => d.id === 'ahead:a' || d.id.startsWith('ahead:a:'))
  it('THE FINDING: one colour on every bar is the continuation\'s colour, in one path', () => {
    const t = tails(run(SRC(`{ value: bar.close, color: '#ff9800' }`)))
    expect(t.map((d) => d.id)).toEqual(['ahead:a'])
    expect(t[0].props.line_color).toBe('#FF9800FF')
    expect(t[0].props.points.map((p) => p.x)).toEqual([39, 40, 41, 42, 43, 44, 45])
  })
  it('two colours are two paths that meet, each stretch in the colour of the bar it runs into', () => {
    const t = tails(run(SRC(`{ value: bar.close, color: bar.index < 37 ? '#ff9800' : '#2962ff' }`)))
    // source bars 33..39 are drawn at 39..45; bars 33..36 orange, 37..39 blue
    expect(t.map((d) => [d.id, d.props.line_color, d.props.points.map((p) => p.x)])).toEqual([
      ['ahead:a', '#FF9800FF', [39, 40, 41, 42]], ['ahead:a:c1', '#2962FFFF', [42, 43, 44, 45]]])
  })
  it('a bar that returns no colour is drawn in the declared one', () => {
    const t = tails(run(SRC(`bar.close`)))
    expect(t.map((d) => [d.id, d.props.line_color])).toEqual([['ahead:a', '#787B86FF']])
  })
  it('CONTROL: a line with one declared colour is still one path in that colour', () => {
    const t = tails(run(SRC(`bar.close`).replace(', barColor: true', '')))
    expect(t.map((d) => [d.id, d.props.line_color, d.props.points.length])).toEqual([['ahead:a', '#787B86', 7]])
  })
})
