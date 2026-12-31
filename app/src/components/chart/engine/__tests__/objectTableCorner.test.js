// @vitest-environment jsdom
// (2026-12-12, lane V) Where a table goes when nobody placed it, its edge, and a cell whose value does not exist yet.
import { describe, it, expect } from 'vitest'
import { cornerFor, boxAt, nudgeClear } from '../objectTableCorner.js'
import { tableMarksOf } from '../objectTableMarks.js'
import { withTableLook, tablePositionOf, tableRoomPx } from '../objectTableLook.js'
import { buildTable, nameTable, tightenTable } from '../objectTableDom.js'
import { setInstanceTable } from '../instanceControls'
import { withTablesPlaced } from '../drawnTables.js'
import { objectReaderFor } from '../objectColumns.js'
import { beginObjects } from '../objectRuntime.js'
import { parseFormula } from '../ast/parse'
import { tableProgram } from '../../builder/authoring/tables.js'

const area = { left: 0, top: 0, right: 800, bottom: 400 }
const size = { w: 200, h: 100 }
const marks = (y) => Array.from({ length: 80 }, (_, i) => ({ x: 5 + i * 10, top: y(i), bottom: y(i) + 10 }))

describe('the corner nobody chose', () => {
  it('a chart that rises to the top right puts it bottom right, never over the newest bars', () => {
    expect(cornerFor({ size, area, marks: marks((i) => 380 - i * 4.6) })).toBe('bottom_right')
  })
  it('a chart that falls keeps it top right', () => {
    expect(cornerFor({ size, area, marks: marks((i) => 10 + i * 4.6) })).toBe('top_right')
  })
  it('a legend and buttons are not covered while somewhere else is free', () => {
    const legend = { left: 0, top: 0, right: 150, bottom: 200 }
    const low = { left: 0, top: 360, right: 250, bottom: 390 }
    const newest = marks((i) => (i > 60 ? 10 : 200)).concat(Array.from({ length: 8 }, (_, i) => ({ x: 700 + i * 8, top: 0, bottom: 400 })))
    expect(cornerFor({ size, area, marks: newest, avoid: [legend, low] })).toBe('top_center')
  })
  it('it moves only for a clear gain', () => {
    const few = [...Array.from({ length: 5 }, (_, i) => ({ x: 700 + i, top: 20, bottom: 40 })), ...Array.from({ length: 10 }, (_, i) => ({ x: 300 + i, top: 200, bottom: 210 }))]
    // every corner hides a few old bars: top right a little more than bottom right, and it stays where it is
    const at = (x, y, n) => Array.from({ length: n }, (_, i) => ({ x: x + i, top: y, bottom: y + 10 }))
    const each = [...at(700, 20, 5), ...at(700, 350, 3), ...at(100, 350, 3), ...at(100, 20, 3), ...at(400, 200, 8)]
    expect(cornerFor({ size, area, marks: each, current: 'top_right' })).toBe('top_right')
    expect(cornerFor({ size, area, marks: each })).toBe('bottom_right')
    // ⭐⭐ (2026-12-16, capability K016: a results table left over the newest candles' highs beside an empty corner) a table
    // sitting on bars moves to a corner that hides NONE, however small the gain: it was placed before the view settled
    expect(cornerFor({ size, area, marks: few, current: 'top_right' })).toBe('bottom_right')
    expect(cornerFor({ size, area, marks: few })).toBe('bottom_right')
    expect(cornerFor({ size, area, marks: few, current: 'bottom_left' })).toBe('bottom_left')      // hiding nothing: it stays
    expect(cornerFor({ size, area, marks: marks((i) => 380 - i * 4.6), current: 'top_right' })).toBe('bottom_right')
  })
  it('a table over candles moves to an empty centre when no corner is empty', () => {
    // a chart that falls at its end (NVDA, Dec 2026): old highs under the top right, the newest bars under the bottom right,
    // the chart's own controls down the left, and nothing at all at the bottom centre
    const at = (x, y, n) => Array.from({ length: n }, (_, i) => ({ x: x + i * 5, top: y, bottom: y + 10 }))
    const falling = [...at(300, 60, 40), ...at(600, 60, 14), ...at(720, 340, 10)]
    const avoid = [{ left: 0, top: 0, right: 150, bottom: 150 }, { left: 0, top: 370, right: 210, bottom: 392 }]
    expect(cornerFor({ size, area, marks: falling, avoid })).toBe('bottom_center')
    expect(cornerFor({ size, area, marks: falling, avoid, current: 'top_right' })).toBe('bottom_center')
    // CONTROL: one bar in the centre too, and the gain is no longer worth a move
    expect(cornerFor({ size, area, marks: [{ x: 400, top: 340, bottom: 350 }, ...falling], avoid, current: 'top_right' })).toBe('top_right')
  })
  it('a gain of a few old bars is not a clear gain: it stays', () => {
    // every corner hides old bars, none is clear, and the newest stand in the middle at full height (the centres cost most):
    // top right hides a dozen old bars, bottom right three, a gain of several bars but under the bar it takes to move
    const at = (x, y, n) => Array.from({ length: n }, (_, i) => ({ x: x + i, top: y, bottom: y + 10 }))
    const each = [...at(700, 20, 12), ...at(700, 350, 3), ...at(100, 350, 3), ...at(100, 20, 3),
      ...Array.from({ length: 8 }, (_, i) => ({ x: 396 + i, top: 0, bottom: 400 }))]
    expect(cornerFor({ size, area, marks: each })).toBe('bottom_right')
    const gain = (place) => each.filter((m) => { const b = boxAt(place, size, area, 8); return m.x >= b.left && m.x <= b.right && m.bottom >= b.top && m.top <= b.bottom }).length
    expect([gain('top_right'), gain('bottom_right')]).toEqual([12, 3])                    // the control: the gain is real
    expect(cornerFor({ size, area, marks: each, current: 'top_right' })).toBe('top_right')
  })
  it('in a thin pane of its own it sits beside the indicator\'s name, over the oldest bars', () => {
    const thin = { left: 0, top: 0, right: 800, bottom: 60 }
    const name = { left: 8, top: 4, right: 160, bottom: 24 }
    const line = marks(() => 30)
    const at = { size: { w: 150, h: 44 }, area: thin, marks: line, avoid: [name] }
    expect(cornerFor({ ...at, beside: 172 })).toBe('top_beside')
    expect(cornerFor(at)).toBe('top_center')
    expect(cornerFor({ ...at, size: { w: 700, h: 44 }, beside: 172 })).not.toBe('top_beside')
  })
  it('the room between two lines far apart is room', () => {
    // one line along the top, one along the bottom: a table in the middle of a tall pane's height would hide neither, one at an edge hides one
    const both = marks(() => 0).map((m) => ({ x: m.x, top: 0, bottom: 400, spans: [{ top: 0, bottom: 4 }, { top: 396, bottom: 400 }] }))
    const free = { size: { w: 200, h: 100 }, area: { left: 0, top: 0, right: 800, bottom: 400 }, margin: 20 }
    const legend = { left: 0, top: 0, right: 150, bottom: 150 }
    // CONTROL: read as one piece from the top line to the bottom one, every place hides the newest or the older bars and a place on the left wins
    expect(cornerFor({ ...free, marks: both.map(({ x, top, bottom }) => ({ x, top, bottom })), avoid: [legend] })).toBe('bottom_left')
    expect(cornerFor({ ...free, marks: both, avoid: [legend] })).toBe('top_right')
  })
  it('keeps off the indicator\'s own labels, and off one at the newest bar as off the newest bar', () => {
    const flat = marks(() => 200)
    expect(cornerFor({ size, area, marks: flat })).toBe('top_right')                       // CONTROL: no labels, the first corner
    const end = { left: 730, top: 20, right: 790, bottom: 36 }
    expect(cornerFor({ size, area, marks: flat, labels: [end] })).toBe('bottom_right')
    expect(cornerFor({ size, area, marks: flat, labels: [end, { ...end, top: 360, bottom: 376 }] })).toBe('bottom_left')
    // old labels cost less than the newest bars: three of them on the left never send a table over the newest
    const old = [20, 60, 100].map((left) => ({ left, top: 350, right: left + 30, bottom: 366 }))
    const newest = marks((i) => (i > 71 ? 350 : 200)).map((m, i) => (i > 71 ? { ...m, top: 0, bottom: 400 } : m))
    expect(cornerFor({ size, area, marks: newest, labels: old, avoid: [{ left: 0, top: 0, right: 800, bottom: 30 }, { left: 300, top: 380, right: 500, bottom: 390 }] })).toBe('bottom_left')
  })
  it('the box it measures is the box it takes', () => {
    expect(boxAt('bottom_right', size, area, 8)).toEqual({ left: 592, top: 292, right: 792, bottom: 392 })
  })
})

// ⭐⭐ (2026-12-19, dev asks M031, J028, M017) a table at a NAMED position keeps its corner and steps clear of the chart's own controls
describe('a named table and the chart\'s own controls', () => {
  const rangeBar = { left: 8, top: 366, right: 260, bottom: 392 }      // 3M / 6M / YTD ...
  const legend = { left: 8, top: 4, right: 300, bottom: 44 }
  const at = (place, avoid, more = {}) => nudgeClear({ place, size, area, avoid, margin: 8, ...more })
  it('bottom left sits just above the lookback buttons, in its own corner', () => {
    // its box is 292..392; the buttons start at 366: up 26 and the 4 px between them
    expect(at('bottom_left', [rangeBar, legend])).toEqual({ dx: 0, dy: -30 })
    const b = boxAt('bottom_left', size, area, 8)
    expect(b.bottom - 30).toBeLessThanOrEqual(rangeBar.top - 4)
  })
  it('top left sits just below the legend', () => {
    expect(at('top_left', [rangeBar, legend])).toEqual({ dx: 0, dy: 40 })      // 8..108 -> 48..148
  })
  it('a corner with none of them in it is left exactly where it was', () => {
    expect(at('top_right', [rangeBar, legend])).toEqual({ dx: 0, dy: 0 })
    expect(at('bottom_right', [rangeBar, legend])).toEqual({ dx: 0, dy: 0 })
    expect(at('bottom_left', [])).toEqual({ dx: 0, dy: 0 })
    expect(at('bottom_left', [{ ...rangeBar, left: 300, right: 500 }])).toEqual({ dx: 0, dy: 0 })
  })
  it('clears a second control the first step put it on', () => {
    const second = { left: 8, top: 50, right: 120, bottom: 70 }
    expect(at('top_left', [legend, second])).toEqual({ dx: 0, dy: 66 })
  })
  it('never leaves its pane', () => {
    const thin = { left: 0, top: 0, right: 800, bottom: 130 }           // 14 px of room under a 100 px table
    expect(at('top_left', [legend], { area: thin })).toEqual({ dx: 0, dy: 14 })
    expect(at('top_left', [legend], { area: { ...thin, bottom: 110 } })).toEqual({ dx: 0, dy: 0 })
  })
  it('never moves further than the control is tall, and the margin', () => {
    expect(at('bottom_left', [{ left: 0, top: 380, right: 100, bottom: 398 }])).toEqual({ dx: 0, dy: -16 })
    const wall = { left: 0, top: 386, right: 100, bottom: 390 }         // 4 px tall, 10 px into the table: 4 + 8 at most
    expect(at('bottom_left', [wall])).toEqual({ dx: 0, dy: -10 })
    // not an edge control: a 20 px bar 372 px inside a 400 px table. It moves 20 + 8 and no further
    expect(at('bottom_left', [{ left: 0, top: 500, right: 100, bottom: 520 }], { area: { ...area, bottom: 900 }, size: { w: 200, h: 400 } })).toEqual({ dx: 0, dy: -28 })
  })
  it('a table in the middle of an edge, or one not measured yet, is not nudged', () => {
    expect(at('middle_left', [{ left: 0, top: 100, right: 300, bottom: 300 }])).toEqual({ dx: 0, dy: 0 })
    expect(at('bottom_left', [rangeBar], { size: { w: 0, h: 0 } })).toEqual({ dx: 0, dy: 0 })
  })
  it('the corner nobody chose is still chosen the same way', () => {
    expect(cornerFor({ size, area, marks: marks((i) => 380 - i * 4.6), avoid: [rangeBar, legend] })).toBe('bottom_right')
  })
})

describe('the bars it looks at', () => {
  const series = { data: () => ['2026-01-01', '2026-01-02', '2026-01-05'].map((time, i) => ({ time, high: 10 + i, low: 5 + i })), priceToCoordinate: (p) => 100 - p }
  it('are the ones in view, in the container\'s pixels', () => {
    const ts = { getVisibleRange: () => ({ from: '2026-01-02', to: '2026-01-05' }), timeToCoordinate: (t) => Number(t.slice(-2)) }
    expect(tableMarksOf([series], ts, 50)).toEqual([{ x: 2, top: 139, bottom: 144 }, { x: 5, top: 138, bottom: 143 }])
  })
})

describe('several lines in one pane', () => {
  const ts = { getVisibleRange: () => ({ from: '2026-01-01', to: '2026-01-05' }), timeToCoordinate: (t) => Number(t.slice(-2)) }
  const line = (values) => ({ data: () => ['2026-01-01', '2026-01-02', '2026-01-05'].map((time, i) => ({ time, ...(values[i] === null ? {} : { value: values[i] }) })),
    priceToCoordinate: (p) => 100 - p })          // a blank point is placed at NaN, as the library places it
  it('a blank in one never hides the others: the newest bars still count', () => {
    // ⚰️ a table stood on the newest values of three lines because a fourth had none there
    const got = tableMarksOf([line([10, 11, 12]), line([50, 51, null])], ts)
    expect(got.map((m) => [m.x, m.top, m.bottom])).toEqual([[1, 50, 90], [2, 49, 89], [5, 88, 88]])
    expect(tableMarksOf([line([50, 51, null]), line([10, 11, 12])], ts).at(-1)).toEqual({ x: 5, top: 88, bottom: 88 })
  })
  it('each keeps its own piece of a bar', () => {
    const got = tableMarksOf([line([10, 11, 12]), line([50, 51, 52]), line([30, 31, 32])], ts, 5)
    expect(got[2]).toEqual({ x: 5, top: 53, bottom: 93, spans: [{ top: 93, bottom: 93 }, { top: 53, bottom: 53 }, { top: 73, bottom: 73 }] })
  })
})

describe('the edge', () => {
  const look = (t) => withTableLook({ cells: [], ...t }, [], { fg: '#706B5E', bg: '#17181A' })
  it('a panel that draws no lines gets a quiet one and room inside', () => {
    expect(look({})).toMatchObject({ frame_color: '#706B5E80', frame_width: 1, padded: true })
  })
  it('one that draws its own lines keeps them and gets no second edge', () => {
    expect(look({ border_color: '#FF9800', border_width: 1 }).frame_color).toBeUndefined()
    expect(look({ frame_color: '#FF9800', frame_width: 2 })).toMatchObject({ frame_color: '#FF9800', frame_width: 2 })
  })
})

describe('the member places it', () => {
  it('per table, in settings: the corner the chart picked gives way to the one the member picked, and comes back', () => {
    const def = { compute: { kind: 'script' }, meta: { tableCorner: 'free' } }
    const state = { tables: [{ id: 1, position: tablePositionOf(def), cells: [{ row: 0, col: 0, text: 'x' }] }] }
    const cs = { indicatorInstances: [{ instanceId: 'a', defId: 'd' }] }
    const set = setInstanceTable(cs, 'a', 'top_right', 'position', 'bottom_left')
    expect(withTablesPlaced(state, set.indicatorInstances[0]).tables[0].position).toBe('bottom_left')
    expect(withTablesPlaced(state, cs.indicatorInstances[0]).tables[0].position).toBe('auto')
    expect(setInstanceTable(set, 'a', 'top_right', 'position', 'top_right')).toEqual(cs)
  })
})

describe('a table and its own indicator', () => {
  const table = (name) => {
    const { el } = buildTable({ id: 1, rows: 2, cols: 2, padded: true, position: 'top_right', name, bgcolor: '#17181AEB',
      grid: [0, 1].map((r) => [0, 1].map((c) => ({ row: r, col: c, text: `${r}${c}`, text_color: '#FFFFFF' }))) }, document)
    return el
  }
  const look = (el) => [el.style.padding, el.querySelector('td').style.fontSize, el.querySelector('td').style.padding]
  it('gives up its inner room, then its text size, and takes both back', () => {
    const el = table('Gain since'); const built = look(el)
    tightenTable(el, 1); expect(look(el)).toEqual(['0px 4px', built[1], built[2]])
    tightenTable(el, 2); expect(parseFloat(look(el)[1])).toBeLessThan(parseFloat(built[1]))
    tightenTable(el, 0); expect(look(el)).toEqual(built)
  })
  it('a table of a Pine script is never made smaller or named', () => {
    const el = table(undefined); const built = el.outerHTML
    tightenTable(el, 2); nameTable(el, true)
    expect(el.outerHTML).toBe(built)
  })
  it('says whose it is only while it is away from its pane', () => {
    const el = table('Gain since')
    nameTable(el, true); nameTable(el, true)
    expect([...el.querySelectorAll('caption')].map((c) => c.textContent)).toEqual(['Gain since'])
    nameTable(el, false)
    expect(el.querySelector('caption')).toBeNull()
  })
  it('asks its pane for the room its rows need, and a long one or a script does not', () => {
    const rows = (n, meta) => ({ compute: { kind: 'ast' }, meta, objects: { ops: Array.from({ length: n }, (_, i) => ({ k: 'cell', row: { v: 'const', value: i } })) } })
    expect(tableRoomPx(rows(2))).toBe(62)
    expect([tableRoomPx(rows(12)), tableRoomPx(rows(2, { recurrenceOrigin: 'pine' })), tableRoomPx({ compute: { kind: 'ast' } })]).toEqual([null, null, null])
  })
})

describe('a cell whose value does not exist', () => {
  const none = { type: 'op', name: '/', args: [{ type: 'num', value: 0 }, { type: 'num', value: 0 }] }
  // a count since a running low that has no certain start: the engine answers "not known" for it
  const unsettled = parseFormula('cumSince(1, close <= accum(close, min(self, close), 30))').ast
  const bars = Array.from({ length: 40 }, (_, i) => ({ t: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), o: 1, h: 2, l: 1, c: 1 + i, v: 1 }))
  const said = (tree, meta = {}) => {
    const objects = tableProgram({ position: 'auto', cells: [{ row: 0, col: 0, output: 'x' }] }, () => tree, () => 'series')
    const r = objectReaderFor({ id: 'd', meta, compute: { kind: 'ast' }, plots: [], inputs: [], objects }, bars, { tf: 'D' })
    const run = beginObjects(r.program, { ...r, barCount: bars.length })
    bars.forEach((_, i) => run.step(i))
    const t = run.finish().live.find((o) => o.family === 'table')
    return t && t.cells.length ? t.cells[0].props.text : undefined
  }
  it('says a dash for "none", and "not available" where the engine does not know: never a blank', () => {
    expect(said(none)).toBe('\u2014')
    expect(said(unsettled)).toBe('not available')
    expect(said({ type: 'series', name: 'close' })).toBe('40')
  })
  it('a Pine script\'s table still withholds what it cannot know', () => {
    expect(said(unsettled, { recurrenceOrigin: 'pine' })).not.toBe('\u2014')
    expect(said(unsettled, { recurrenceOrigin: 'pine' })).not.toBe('not available')
  })
})
