// app/src/components/chart/builder/memberPane/settingsOffered.test.js
//
// ─── ⭐⭐ WHICH OF A SCRIPT'S SETTINGS THE MEMBER CAN MOVE (engine 162) ────
//
// ⚰️ A published position-size table drew five of its nine rows blank, and offered 2 of its 18 settings. Four causes, one test each:
// a name that starts with a capital was never a setting; `input.price` was "ships later"; a switch that chooses a cell's colour made
// every drawing setting drop out; and a setting only a switched-off line had claimed was read by the table and held by nobody.
// ⭐ As in `drawingOnlyInputs.test.js`, what is told apart is the PICTURE at a moved value, not the row alone.
import { describe, it, expect } from 'vitest'

import { memberPaneDefinition } from './memberPaneDefinition'
import { objectReaderFor } from '../../engine/objectColumns'
import { evaluateObjects } from '../../engine/objectRuntime'
import { computeFor } from '../../engine/nativeRegistry'

const B = Array.from({ length: 30 }, (_, i) => ({ t: 1_700_000_000 + i * 86400, o: 10 + i, h: 12 + i, l: 9 + i, c: 11 + i, v: 1000 }))
const HEAD = '//@version=5\nindicator("t", overlay = true)\n'
const TABLE = 'var table t = table.new(position.top_right, 1, 9)\nif barstate.islast\n'

const door = (body) => {
  const r = memberPaneDefinition({ source: HEAD + body, id: 'u_t', name: 'T' })
  expect(r.ok, r.reason).toBe(true)
  return r.definition
}
const setting = (def, key) => def.inputs.find((x) => x.key === key)
const cells = (def, inputs, family = 'table') => {
  const reader = objectReaderFor(def, B, { inputs, tf: 'D' })
  expect(reader.failed).toEqual([])
  const run = evaluateObjects(reader.program, { barCount: B.length, readNode: reader.readNode, readUnknown: reader.readUnknown, readTime: (i) => B[i].t })
  return JSON.stringify(run.live.filter((o) => o.family === family))
}

describe('a setting whose name starts with a capital', () => {
  it('⭐⭐ a switch and a number a drawing reads are offered under the author\'s own names, and the line follows them', () => {
    const def = door('Show = input.bool(true, "Show it")\nLevel = input.float(3, "Level", minval = 1, maxval = 9)\nplot(Show ? close : na)\n' + TABLE + '    table.cell(t, 0, 0, "x " + str.tostring(Level))\n')
    expect(setting(def, 'Show')).toMatchObject({ default: 1, label: 'Show it' })
    expect(setting(def, 'Level')).toEqual({ key: 'Level', type: 'float', label: 'Level', default: 3, min: 1, max: 9 })
    const last = (inputs) => [...Object.values(computeFor(def, B, inputs, { tf: 'D' }))][0].at(-1)
    expect(last({})).toBe(40)
    expect([cells(def, {}).includes('x 3'), cells(def, { Level: 5 }).includes('x 5')]).toEqual([true, true])
    expect(last({ Show: 0 })).toBeNaN()
  })

  it('⛔ beside a name of the engine\'s own, or its own small-letter twin, each is itself', () => {
    const def = door('Close = input.float(3, "a")\nlen = input.float(4, "b")\nLen = input.float(5, "c")\nplot(close)\nif close > Close\n    label.new(bar_index, len * Len, "x " + str.tostring(Close + len * Len))\n')
    expect(def.inputs.map((x) => x.key)).toEqual(expect.arrayContaining(['Close', 'len', 'Len']))
    expect(cells(def, {}, 'label')).toContain('x 23')
    expect(cells(def, { Len: 1 }, 'label')).toContain('x 7')
  })

  it('⛔⛔ a number in a plotted value keeps the numbered address its saved copies hold it by, and gets no second control', () => {
    const def = door('Mult = input.float(2, "Mult")\nShow = input.bool(false, "Show")\nplot(close * Mult)\nplot(Show ? open : na)\n')
    expect(Object.values(def.compute.paramManifest).map((p) => p.sourceName)).toEqual(['Mult'])
    expect(setting(def, 'Mult')).toBeUndefined()
    expect(setting(def, 'Show')).toMatchObject({ default: 0 })
  })
})

describe('a price', () => {
  it('⭐ `input.price` is a number the member may type', () => {
    const def = door('entry = input.price(5, "Entry")\nplot(close - entry)\n')
    expect(setting(def, 'entry')).toMatchObject({ type: 'float', default: 5, label: 'Entry' })
    const last = (inputs) => [...Object.values(computeFor(def, B, inputs, { tf: 'D' }))][0].at(-1)
    expect([last({}), last({ entry: 7 })]).toEqual([35, 33])
  })
})

describe('settings only a table reads', () => {
  it('⭐⭐ a switch that also chooses the cell\'s colour is offered, with every other one beside it', () => {
    const def = door('A = input.bool(true, "A")\nE = input.bool(true, "E")\nD = input.bool(false, "D")\nv = input.float(3, "V")\nplot(close)\n' + TABLE
      + '    table.cell(t, 0, 0, A ? "x " + str.tostring(v) : na, text_color = A ? color.red : na)\n'
      + '    table.cell(t, 0, 1, E ? "y" : na, text_color = not E ? na : D ? color.red : color.blue)\n'
      + '    table.cell(t, 0, 2, str.tostring(D ? v * 100 : v))\n')
    expect(def.inputs.map((x) => x.key)).toEqual(expect.arrayContaining(['A', 'E', 'D', 'v']))
    expect(cells(def, {})).toContain('x 3')
    expect(cells(def, { v: 4 })).toContain('x 4')
    expect(cells(def, { A: 0 })).not.toContain('x 3')
    expect(cells(def, { D: 1 })).toContain('300')
  })

  it('⭐⭐ one that a switched-off line had claimed is still the table\'s', () => {
    // (`_show` can be no setting here, so the line is nothing at all and offers nothing)
    const def = door('avg = input.float(3, "Average")\n_show = input.bool(false, "Show")\nplot(close)\nplot(_show ? avg : na)\n' + TABLE
      + '    table.cell(t, 0, 0, "x " + str.tostring(avg))\n')
    expect(setting(def, 'avg')).toMatchObject({ default: 3 })
    expect(def.inputs.filter((x) => x.key === 'avg')).toHaveLength(1)
    expect(cells(def, {})).toContain('x 3')
    expect(cells(def, { avg: 8 })).toContain('x 8')
  })
})
