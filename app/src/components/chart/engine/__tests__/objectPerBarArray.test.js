// app/src/components/chart/engine/__tests__/objectPerBarArray.test.js
//
// ─── ⭐⭐ CENSUS-ARRAYS — AN ARRAY REBUILT EACH BAR, READ BY A COUNTED LOOP ─────
//
// The census's `loop:bounds` / `pine:collection` sole-blocker shape: a NON-`var`
// array made again on every bar, filled by top-level pushes, then walked by a
// loop bounded by its size, feeding table cells or labels:
//
//     vals = array.new_string(0)
//     array.push(vals, close > open ? "Up" : "Dn")
//     array.push(vals, "x")
//     if barstate.islast
//         for i = 0 to array.size(vals) - 1
//             table.cell(tb, 0, i, array.get(vals, i))   ← dropped `loop:bounds`
//
// Pine: a non-`var` array is fresh each bar; its contents are that bar's pushes in
// statement order; the loop walks them; each read is that bar's value.
//
// ⭐ Every expectation is Pine's rule run by hand over the same bars — never our
// runtime read back. Synthetic fixtures only. Each case goes through the MEMBER DOOR.
import { describe, it, expect } from 'vitest'

import { memberPaneDefinition } from '../../builder/memberPane/memberPaneDefinition'
import { objectReaderFor } from '../objectColumns'
import { evaluateObjects } from '../objectRuntime'
import { translatePine } from '../ast/pine'
import { MAX_PER_BAR_SLOTS } from '../ast/arrayVectors'

const N = 40
const BARS = Array.from({ length: N }, (_, i) => {
  const base = 100 + 10 * Math.sin(i / 5)
  const o = base + 2 * Math.sin(i * 1.7)
  const c = base + 2 * Math.cos(i * 1.3)
  return {
    t: new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10),
    o, h: Math.max(o, c) + 1, l: Math.min(o, c) - 1, c, v: 1e6,
  }
})
const Q = String.fromCharCode(34)
const HEAD = `//@version=5\nindicator(${Q}t${Q}, overlay=true, max_labels_count=500)\nplot(close)\n`
const LAST = N - 1

function run(body) {
  const d = memberPaneDefinition({ source: HEAD + body, id: 'u_per_bar_array', name: 'perbar' })
  expect(d.ok, d.reason).toBe(true)
  const diag = d.translation.objectDiagnostics || {}
  const reader = objectReaderFor(d.definition, BARS, { tf: 'D', symbol: 'TEST' })
  if (!reader) return { diag, live: [] }
  const r = evaluateObjects(reader.program, { barCount: N, readNode: reader.readNode, readTime: (i) => BARS[i].t })
  return { diag, live: r.live }
}
const cellText = (live, col, row) => {
  const tbl = live.find((o) => o.family === 'table')
  const c = tbl && (tbl.cells || []).find((x) => x.col === col && x.row === row)
  return c ? (c.props || c).text : undefined
}
const TABLE = 'var table tb = table.new(position.top_right, 2, 12)'

describe('⭐⭐ a non-`var` array rebuilt each bar is read per bar by a counted loop', () => {
  it('text cells: a string array of per-bar texts, in push order, on the last bar', () => {
    const { diag, live } = run([
      'vals = array.new_string(0)',
      `array.push(vals, close > open ? ${Q}Up${Q} : ${Q}Dn${Q})`,
      `array.push(vals, ${Q}mid${Q})`,
      `vals.push(high > high[1] ? ${Q}HH${Q} : ${Q}no${Q})`,
      TABLE,
      'if barstate.islast',
      '    for i = 0 to array.size(vals) - 1',
      '        table.cell(tb, 0, i, array.get(vals, i))',
    ].join('\n') + '\n')
    expect(diag.dropReasons || {}).toEqual({})
    const b = BARS[LAST]
    expect(cellText(live, 0, 0)).toBe(b.c > b.o ? 'Up' : 'Dn')
    expect(cellText(live, 0, 1)).toBe('mid')
    expect(cellText(live, 0, 2)).toBe(b.h > BARS[LAST - 1].h ? 'HH' : 'no')
    expect(cellText(live, 0, 3)).toBeUndefined()
  })

  it('numbers: `str.tostring(array.get(vals, i))` and a label price per pass, every bar', () => {
    const { diag, live } = run([
      'vals = array.new_float(0)',
      'array.push(vals, close)',
      'array.push(vals, open)',
      TABLE,
      'if barstate.islast',
      '    for i = 0 to array.size(vals) - 1',
      `        table.cell(tb, 0, i, str.tostring(array.get(vals, i), ${Q}#.##${Q}))`,
      'for i = 0 to array.size(vals) - 1',
      `    label.new(bar_index, array.get(vals, i), ${Q}p${Q})`,
    ].join('\n') + '\n')
    expect(diag.dropReasons || {}).toEqual({})
    const b = BARS[LAST]
    const fmt = (x) => String(Math.round(x * 100) / 100)
    expect(cellText(live, 0, 0)).toBe(fmt(b.c))
    expect(cellText(live, 0, 1)).toBe(fmt(b.o))
    const labels = live.filter((o) => o.family === 'label')
    expect(labels.length).toBe(2 * N)
    for (let i = 0; i < N; i += 1) {
      const ys = labels.filter((l) => l.createdBar === i).map((l) => l.props.y)
      expect(ys, `bar ${i}`).toEqual([BARS[i].c, BARS[i].o])
    }
  })

  it('a TOP-LEVEL loop body local (`v = array.get(vals, i)`) is read by its cell, every row', () => {
    const { diag, live } = run([
      'vals = array.new_string(0)',
      `array.push(vals, close > open ? ${Q}Up${Q} : ${Q}Dn${Q})`,
      `array.push(vals, ${Q}two${Q})`,
      TABLE,
      'for i = 0 to array.size(vals) - 1',
      '    v = array.get(vals, i)',
      '    table.cell(tb, 1, i, v)',
    ].join('\n') + '\n')
    expect(diag.dropReasons || {}).toEqual({})
    const b = BARS[LAST]
    expect(cellText(live, 1, 0)).toBe(b.c > b.o ? 'Up' : 'Dn')
    expect(cellText(live, 1, 1)).toBe('two')
  })

  it('statement order: a read ABOVE a push sees the shorter array (Pine reads the array as it stands)', () => {
    const { diag, live } = run([
      'vals = array.new_float(0)',
      'array.push(vals, close)',
      TABLE,
      'if barstate.islast',
      '    table.cell(tb, 1, 0, str.tostring(array.size(vals)))',
      'array.push(vals, open)',
      'if barstate.islast',
      '    table.cell(tb, 1, 1, str.tostring(array.size(vals)))',
    ].join('\n') + '\n')
    expect(diag.dropReasons || {}).toEqual({})
    expect(cellText(live, 1, 0)).toBe('1')
    expect(cellText(live, 1, 1)).toBe('2')
  })

  it('⛔ a `var` array pushed each bar is STATE, and keeps its refusal (counted)', () => {
    const t = translatePine(HEAD + [
      'var vals = array.new_float(0)', 'array.push(vals, close)', TABLE,
      'if barstate.islast', '    for i = 0 to array.size(vals) - 1',
      '        table.cell(tb, 0, i, str.tostring(array.get(vals, i)))'].join('\n') + '\n')
    const d = t.objectDiagnostics || {}
    expect(d.dropReasons['loop:bounds']).toBe(1)
  })

  it('⛔ a push inside a block keeps its refusal (counted)', () => {
    const t = translatePine(HEAD + [
      'vals = array.new_float(0)', 'if close > open', '    array.push(vals, close)', TABLE,
      'if barstate.islast', '    for i = 0 to array.size(vals) - 1',
      '        table.cell(tb, 0, i, str.tostring(array.get(vals, i)))'].join('\n') + '\n')
    const d = t.objectDiagnostics || {}
    expect(d.dropReasons['loop:bounds']).toBe(1)
  })

  it(`⛔ past ${MAX_PER_BAR_SLOTS} per-bar pushes the array is refused BY NAME, counted`, () => {
    const pushes = Array.from({ length: MAX_PER_BAR_SLOTS + 1 }, (_, k) => `array.push(vals, close + ${k})`)
    const t = translatePine(HEAD + ['vals = array.new_float(0)', ...pushes, TABLE,
      'if barstate.islast', '    for i = 0 to array.size(vals) - 1',
      '        table.cell(tb, 0, i, str.tostring(array.get(vals, i)))'].join('\n') + '\n')
    const d = t.objectDiagnostics || {}
    expect(d.dropReasons['loop:bounds']).toBe(1)
    expect((d.loopBoundsWhy || []).join(' ')).toMatch(new RegExp(`pushed to ${MAX_PER_BAR_SLOTS + 1} times on one bar; this engine reads at most ${MAX_PER_BAR_SLOTS}`))
  })

  it(`CONTROL — exactly ${MAX_PER_BAR_SLOTS} per-bar pushes are read`, () => {
    const pushes = Array.from({ length: MAX_PER_BAR_SLOTS }, (_, k) => `array.push(vals, close + ${k})`)
    const t = translatePine(HEAD + ['vals = array.new_float(0)', ...pushes, TABLE,
      'if barstate.islast', '    for i = 0 to array.size(vals) - 1',
      '        table.cell(tb, 0, i, str.tostring(array.get(vals, i)))'].join('\n') + '\n')
    expect((t.objectDiagnostics || {}).dropReasons || {}).toEqual({})
  })
})
