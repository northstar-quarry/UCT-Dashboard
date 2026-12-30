// (2026-12-30) A JavaScript table's cells that draw: a small chart, a gauge, a cell across columns. Run in the real
// sandbox and drawn through the path the chart and the board's table share.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import './jsLane/install.js'
import { scriptObjectsPayload } from './jsLane/scriptDrawings.js'
import { toRenderState } from './objectRenderState'
import { layoutTables } from './objectCanvas'
import { buildTable } from './objectTableDom.js'
import { sparkScale } from './tableCellDrawing.js'

const BARS = Array.from({ length: 30 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 10 + i, h: 11 + i, l: 9 + i, c: 10 + i, v: 1000 }))
let Q
beforeAll(async () => { Q = await loadSandbox() })

const program = (rows) => `indicator({ outputs: { x: { type: 'value' } }, compute(bar) { if (bar.isLast) bar.table('t', null, ${rows}); return { x: 1 } } })`
const records = (rows) => runScript(Q, program(rows), { bars: BARS }).drawings
const drawn = (rows) => {
  const payload = scriptObjectsPayload(records(rows), { barCount: BARS.length, forming: false })
  const state = toRenderState(payload.live, { bars: [], tf: 'D', theme: { fg: '#111111', bg: '#FFFFFF' }, readableText: payload.readableText, tablePanel: true })
  return buildTable(layoutTables(state)[0], document).el
}
const td = (el, row, col) => el.querySelectorAll('tr')[row].querySelector(`[data-uct-cell-col="${col}"]`)
const pointsOf = (line) => line.getAttribute('points').split(' ').map((p) => p.split(',').map(Number))

describe('a cell that holds a small chart', () => {
  it('CD1 the list is drawn in order, highest at the top, beside the cell’s text', () => {
    const el = drawn(`[['Close', { text: '39', spark: [1, 3, 2] }]]`)
    const cell = td(el, 0, 1)
    const pts = pointsOf(cell.querySelector('polyline'))
    expect(pts).toHaveLength(3)
    expect(pts[0][0]).toBeLessThan(pts[1][0])
    expect(pts[1][1]).toBeLessThan(pts[2][1])       // 3 above 2
    expect(pts[2][1]).toBeLessThan(pts[0][1])       // 2 above 1
    expect(cell.textContent).toBe('39')
    expect(cell.querySelector('svg').getAttribute('aria-label')).toBe('Small chart of 3 values, the last 2')
  })
  it('CD2 a cell with a small chart and no text is still a cell', () => {
    expect(td(drawn(`[['Trend', { spark: [1, 2, 3] }]]`), 0, 1).querySelector('svg')).toBeTruthy()
  })
  it('CD3 a gap in the list is a gap in the line', () => {
    const lines = td(drawn(`[[{ spark: [1, 2, null, 4, 5] }]]`), 0, 0).querySelectorAll('polyline')
    expect([...lines].map((l) => pointsOf(l).length)).toEqual([2, 2])
  })
  it('CD4 bars stand on zero, and one below it takes the other colour', () => {
    const rects = [...td(drawn(`[[{ spark: { values: [2, -1], style: 'bars', color: '#26a69a', down: '#ef5350' } }]]`), 0, 0).querySelectorAll('rect')]
    expect(rects.map((r) => r.getAttribute('fill').toLowerCase())).toEqual(['#26a69a', '#ef5350'])
    const [up, down] = rects.map((r) => ({ y: +r.getAttribute('y'), h: +r.getAttribute('height') }))
    expect(up.y + up.h).toBeCloseTo(down.y, 1)
    expect(up.h / down.h).toBeCloseTo(2, 1)
  })
  it('CD5 a line is framed on its own values, bars always include zero', () => {
    expect(sparkScale([500, 501], 'line').y(500)).toBeGreaterThan(sparkScale([500, 501], 'line').y(501) + 10)
    expect(Math.abs(sparkScale([500, 501], 'bars').y(500) - sparkScale([500, 501], 'bars').y(501))).toBeLessThan(0.1)
  })
  it('CD6 what is not a list of numbers is refused by name', () => {
    expect(() => records(`[[{ spark: 5 }]]`)).toThrow(/cell \[0\]\[0\]'s spark is a list of numbers/)
    expect(() => records(`[[{ spark: Array(121).fill(1) }]]`)).toThrow(/at most 120 values, not 121/)
    expect(() => records(`[[{ spark: { values: [1], style: 'pie' } }]]`)).toThrow(/spark style is one of line, area, bars/)
  })
  it('CD7 a list with no value in it draws nothing', () => {
    expect(td(drawn(`[['a', { text: 'n/a', spark: [null, NaN] }]]`), 0, 1).querySelector('svg')).toBeNull()
  })
})

describe('a cell that holds a gauge', () => {
  const at = (m) => { const g = td(drawn(`[['a', { text: 'x', meter: ${m} }]]`), 0, 1).querySelector('[data-uct-cell-meter]'); return g && g.lastChild.style.width }
  it('CD8 a number is out of 100; a range may be named; past an end it stops at the end', () => {
    expect(at('62')).toBe('62%')
    expect(at('{ value: 3, min: 1, max: 5 }')).toBe('50%')
    expect(at('140')).toBe('100%')
    expect(at('-5')).toBe('0%')
  })
  it('CD9 no value draws no gauge, never an empty one that reads as zero', () => {
    expect(at('null')).toBeNull()
    expect(at('{ value: null }')).toBeNull()
  })
  it('CD10 a range that runs backwards is refused', () => {
    expect(() => records(`[[{ meter: { value: 1, min: 5, max: 5 } }]]`)).toThrow(/meter needs a max above its min/)
  })
})

describe('a cell across columns', () => {
  it('CD11 it covers them, and the cells after it move along', () => {
    const el = drawn(`[[{ text: 'Head', span: 2 }, 'last'], ['a', 'b', 'c']]`)
    expect(td(el, 0, 0).colSpan).toBe(2)
    expect(td(el, 0, 2).textContent).toBe('last')
    expect(el.querySelectorAll('tr')[0].querySelectorAll('td')).toHaveLength(2)
  })
  it('CD12 a span is a whole number of columns', () => {
    expect(() => records(`[[{ text: 'a', span: 1.5 }]]`)).toThrow(/span is how many columns the cell covers/)
  })
})

it('CD13 CONTROL: a table of plain cells is built with no drawing and no span', () => {
  const el = drawn(`[['a', 1], ['b', 2]]`)
  expect(el.querySelectorAll('svg, [data-uct-cell-meter], [colspan]')).toHaveLength(0)
  expect(el.textContent).toBe('a1b2')
})
