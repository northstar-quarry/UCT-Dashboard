// (2026-12-21, rig ask capability N535) The words beside two marks on neighbouring bars do not lie on each other; a text
// that overlaps nothing is written exactly where it was.
import { describe, it, expect } from 'vitest'
import { createTextLedgers, createTextRows, TEXT_ROW_PX, MAX_ROWS_OUT } from '../markerTextRows.js'
import { paintGlyphMarkers } from '../markerPrimitive'

describe('where a mark\'s text goes', () => {
  it('⛔ CONTROL: texts that overlap nothing do not move', () => {
    const rows = createTextRows()
    expect([rows.offset(30, 100, 50, false), rows.offset(30, 140, 50, false), rows.offset(30, 100, 80, false)]).toEqual([0, 0, 0])
    const under = createTextRows()
    expect([under.offset(30, 100, 50, true), under.offset(30, 132, 50, true)]).toEqual([0, 0])   // side by side, 2 px between
  })
  it('one that would lie on a neighbour\'s stands a row further from its bar: up above a bar, down under one', () => {
    const above = createTextRows()
    expect([above.offset(30, 100, 50, false), above.offset(30, 110, 50, false)]).toEqual([0, -TEXT_ROW_PX])
    const under = createTextRows()
    expect([under.offset(30, 100, 50, true), under.offset(30, 110, 52, true), under.offset(30, 120, 51, true)]).toEqual([0, TEXT_ROW_PX, 2 * TEXT_ROW_PX])
  })
  it('a text above a bar and one under it never meet, though one bar apart', () => {
    const rows = createTextRows()
    expect([rows.offset(30, 100, 50, false), rows.offset(30, 110, 60, true)]).toEqual([0, 0])
  })
  it('⛔ it goes no further than a few rows: in a run too dense to set apart, a text stays where it was', () => {
    const rows = createTextRows()
    const out = Array.from({ length: 8 }, (_, i) => rows.offset(60, 100 + i * 4, 50, false))
    expect(out.slice(0, MAX_ROWS_OUT + 1)).toEqual([0, -12, -24, -36])
    expect(Math.min(...out)).toBe(-MAX_ROWS_OUT * TEXT_ROW_PX)
    expect(out[MAX_ROWS_OUT + 1]).toBe(0)
  })
  it('a width or a place that is no number moves nothing', () => {
    const rows = createTextRows()
    expect([rows.offset(0, 100, 50, false), rows.offset(NaN, 100, 50, false), rows.offset(30, null, 50, false), rows.offset(30, 100, NaN, false)]).toEqual([0, 0, 0, 0])
  })
  it('thousands of marks are one short scan each', () => {
    const rows = createTextRows()
    const t0 = performance.now()
    for (let i = 0; i < 20000; i += 1) rows.offset(30, i * 8, 50 + (i % 3), i % 2 === 0)
    expect(performance.now() - t0).toBeLessThan(250)
  })
})

describe('drawn', () => {
  const paint = (markers, bars = {}) => {
    const texts = []; const shapes = []
    const ctx = new Proxy({ measureText: (t) => ({ width: String(t).length * 6 }), fillText: (t, x, y) => texts.push([t, x, y]), moveTo: (x, y) => shapes.push([x, y]) },
      { get: (o, k) => (k in o ? o[k] : () => {}), set: (o, k, v) => { o[k] = v; return true } })
    paintGlyphMarkers(ctx, markers, { timeToX: (t) => t * 8, priceToY: (p) => 1000 - p, height: 600, margins: null,
      barAt: (t) => bars[t] || { high: 110, low: 90, value: 100 } })
    return { texts, shapes }
  }
  const loss = (time, text, more = {}) => ({ time, shape: 'xcross', position: 'aboveBar', color: '#ef5350', text, ...more })
  it('the results of two exits on neighbouring bars are both readable, the later one a row higher', () => {
    const { texts } = paint([loss(10, '-0.30'), loss(11, '-0.19')])
    expect(texts.map((t) => t[0])).toEqual(['-0.30', '-0.19'])
    expect(texts[1][2]).toBe(texts[0][2] - TEXT_ROW_PX)
    expect(texts.map((t) => t[1])).toEqual([80, 88])                                  // neither moved sideways
  })
  it('and under the bars, a row lower', () => {
    const { texts } = paint([loss(10, '-0.30', { position: 'belowBar' }), loss(11, '-0.19', { position: 'belowBar' })])
    expect(texts[1][2]).toBe(texts[0][2] + TEXT_ROW_PX)
  })
  it('⛔ CONTROL: the marks themselves never move', () => {
    const one = paint([loss(11, '-0.19')]); const two = paint([loss(10, '-0.30'), loss(11, '-0.19')])
    expect(two.shapes.slice(one.shapes.length)).toEqual(one.shapes)
  })
  it('⛔ CONTROL: marks far enough apart, or at bars of different heights, are written exactly where they were', () => {
    const alone = (m) => paint([m]).texts[0]
    const far = [loss(10, '-0.30'), loss(20, '-0.19')]
    expect(paint(far).texts).toEqual(far.map(alone))
    const steps = [loss(10, '-0.30'), loss(11, '-0.19')]
    expect(paint(steps, { 11: { high: 150, low: 130, value: 140 } }).texts).toEqual([alone(steps[0]), paint([steps[1]], { 11: { high: 150, low: 130, value: 140 } }).texts[0]])
  })
  it('⛔ CONTROL: a mark with no text, and a context that cannot measure, paint as before', () => {
    expect(paint([loss(10, ''), loss(11, '')]).texts).toEqual([])
    const texts = []
    const ctx = new Proxy({ fillText: (t, x, y) => texts.push([t, x, y]) }, { get: (o, k) => (k in o ? o[k] : () => {}), set: (o, k, v) => { o[k] = v; return true } })
    ctx.measureText = undefined
    paintGlyphMarkers(ctx, [loss(10, '-0.30'), loss(11, '-0.19')], { timeToX: (t) => t * 8, priceToY: (p) => 1000 - p, height: 600, margins: null, barAt: () => ({ high: 110, low: 90, value: 100 }) })
    expect(texts[0][2]).toBe(texts[1][2])
  })
})

// ⭐⭐ (2027-01-01, a fresh blind set: a weather strip, one icon a day) a row of symbols along the edge is read AS a row
describe('a symbol in a row along the top or bottom edge', () => {
  const day = (time, char, more = {}) => ({ time, pine: 'small', char, edge: 'bottom', color: '#facc15', ...more })
  const ys = (marks) => {
    const texts = []
    const ctx = new Proxy({ measureText: (t) => ({ width: [...String(t)].length * 20 }), fillText: (t, x, y) => texts.push(y) },
      { get: (o, k) => (k in o ? o[k] : () => {}), set: (o, k, v) => { o[k] = v; return true } })
    const seat = createTextLedgers()
    for (const list of marks) {
      paintGlyphMarkers(ctx, list, { timeToX: (t) => t * 8, priceToY: (p) => 1000 - p, height: 600, margins: null, barSpacing: 8,
        barAt: () => ({ high: 110, low: 90, value: 100 }), seat: seat.seat('bottom') })
    }
    return texts
  }
  it('stays on the row beside another kind of symbol, so the strip is one line', () => {
    const y = ys([[day(10, '☀'), day(12, '☀')], [day(11, '⛅')], [day(13, '⛈\ufe0f')]])
    expect(y).toHaveLength(4)
    expect(new Set(y).size).toBe(1)
  })
  it('⛔ CONTROL: a WORD on the edge still gives way to the one beside it', () => {
    expect(new Set(ys([[day(10, 'EXP')], [day(11, 'BLD')]])).size).toBe(2)
  })
  it('⛔ CONTROL: a symbol that stands on its bar still gives way too', () => {
    const on = (t, c) => day(t, c, { edge: undefined, position: 'belowBar' })
    expect(new Set(ys([[on(10, '☀')], [on(11, '⛅')]])).size).toBe(2)
  })
})
