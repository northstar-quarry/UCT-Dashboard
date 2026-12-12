// (2026-12-12, lane V) Where a table goes when nobody placed it, its edge, and a cell whose value does not exist yet.
import { describe, it, expect } from 'vitest'
import { cornerFor, boxAt } from '../objectTableCorner.js'
import { tableMarksOf } from '../objectTableMarks.js'
import { withTableLook, tablePositionOf } from '../objectTableLook.js'
import { setInstanceTablePosition } from '../instanceControls'
import { objectReaderFor } from '../objectColumns.js'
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
    const few = [{ x: 700, top: 20, bottom: 40 }, ...Array.from({ length: 10 }, (_, i) => ({ x: 300 + i, top: 200, bottom: 210 }))]
    expect(cornerFor({ size, area, marks: few, current: 'top_right' })).toBe('top_right')
    expect(cornerFor({ size, area, marks: few })).toBe('bottom_right')
    expect(cornerFor({ size, area, marks: marks((i) => 380 - i * 4.6), current: 'top_right' })).toBe('bottom_right')
  })
  it('the box it measures is the box it takes', () => {
    expect(boxAt('bottom_right', size, area, 8)).toEqual({ left: 592, top: 292, right: 792, bottom: 392 })
  })
})

describe('the bars it looks at', () => {
  const series = { data: () => ['2026-01-01', '2026-01-02', '2026-01-05'].map((time, i) => ({ time, high: 10 + i, low: 5 + i })), priceToCoordinate: (p) => 100 - p }
  it('are the ones in view, in the container\'s pixels', () => {
    const ts = { getVisibleRange: () => ({ from: '2026-01-02', to: '2026-01-05' }), timeToCoordinate: (t) => Number(t.slice(-2)) }
    expect(tableMarksOf([series], ts, 50)).toEqual([{ x: 2, top: 139, bottom: 144 }, { x: 5, top: 138, bottom: 143 }])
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
  it('in settings, and back to as built', () => {
    const def = { compute: { kind: 'script' } }
    const cs = { indicatorInstances: [{ instanceId: 'a', defId: 'd' }] }
    const set = setInstanceTablePosition(cs, 'a', 'bottom_left')
    expect(tablePositionOf(def, set.indicatorInstances[0])).toBe('bottom_left')
    expect(setInstanceTablePosition(set, 'a', null)).toEqual(cs)
    expect(tablePositionOf(def, { presentation: { tablePosition: 'nowhere' } })).toBeNull()
  })
})

describe('a cell whose value does not exist', () => {
  const none = { type: 'op', name: '/', args: [{ type: 'num', value: 0 }, { type: 'num', value: 0 }] }
  // a running value this lane cannot settle in the bars it has
  const unsettled = { type: 'call', name: 'accum', args: [{ type: 'series', name: 'close' }, { type: 'op', name: '+', args: [{ type: 'series', name: 'self' }, { type: 'num', value: 1 }] }, { type: 'num', value: 300 }] }
  const bars = Array.from({ length: 40 }, (_, i) => ({ t: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), o: 1, h: 2, l: 1, c: 1 + i, v: 1 }))
  const read = (tree, meta) => {
    const objects = tableProgram({ position: 'auto', cells: [{ row: 0, col: 0, output: 'x' }] }, () => tree, () => 'series')
    const r = objectReaderFor({ id: 'd', meta, compute: { kind: 'ast' }, plots: [], inputs: [], objects }, bars, { tf: 'D' })
    const at = objects.trees.findIndex((t) => t.name === 'na')
    return { na: r.readNode(at, 39), withheld: !!(r.readUnknown && r.readUnknown(at, 39)) }
  }
  it('answers "none" in a formula\'s own table, so the dash is drawn', () => {
    expect(read(none, {})).toEqual({ na: 1, withheld: false })
    expect(read(unsettled, {})).toEqual({ na: 1, withheld: false })
  })
  it('a Pine script\'s table still withholds what it cannot know', () => {
    expect(read(unsettled, { recurrenceOrigin: 'pine' }).withheld).toBe(true)
  })
})
