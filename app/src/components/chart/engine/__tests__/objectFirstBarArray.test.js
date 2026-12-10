// app/src/components/chart/engine/__tests__/objectFirstBarArray.test.js
//
//
// ─── ⭐⭐ CENSUS-WAVE2 — A `var` ARRAY FILLED ONCE ON THE FIRST BAR ─────
//
// `var a = array.new_string(0)` / `if barstate.isfirst` / pushes of constants or inputs / later
// reads by a loop counter. Pine runs the body on bar 0 only and `var` keeps the slots, so below
// the fill every bar reads the same array. Expectations are Pine's rule by hand; synthetic only.
import { describe, it, expect } from 'vitest'

import { memberPaneDefinition } from '../../builder/memberPane/memberPaneDefinition'
import { objectReaderFor } from '../objectColumns'
import { evaluateObjects } from '../objectRuntime'
import { translatePine } from '../ast/pine'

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
  const d = memberPaneDefinition({ source: HEAD + body, id: 'u_first_bar_array', name: 'firstbar' })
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
const READ = [
  TABLE,
  'if barstate.islast',
  '    for i = 0 to array.size(a) - 1',
  '        table.cell(tb, 0, i, array.get(a, i))',
]
const dropsOf = (body) => (translatePine(HEAD + body.join('\n') + '\n').objectDiagnostics || {}).dropReasons || {}

describe('⭐⭐ a `var` array filled once under `if barstate.isfirst` is read on every later bar', () => {
  it('text cells: literal and input values, in push order, by the loop counter', () => {
    const { diag, live } = run([
      `sym = input.string(${Q}SPY${Q})`,
      'var a = array.new_string(0)',
      'if barstate.isfirst',
      `    array.push(a, ${Q}one${Q})`,
      '    array.push(a, sym)',
      `    a.push(${Q}three${Q})`,
      ...READ,
    ].join('\n') + '\n')
    expect(diag.dropReasons || {}).toEqual({})
    // Pine: the body ran on bar 0 only; `var` keeps [one, SPY, three] to the last bar.
    expect(cellText(live, 0, 0)).toBe('one')
    expect(cellText(live, 0, 1)).toBe('SPY')
    expect(cellText(live, 0, 2)).toBe('three')
    expect(cellText(live, 0, 3)).toBeUndefined()
  })

  it('numbers: an input length and constants, read on every bar by a label loop', () => {
    const { diag, live } = run([
      'len = input.int(14)',
      'var a = array.new_float(0)',
      'if (barstate.isfirst)',
      '    array.push(a, 10)',
      '    array.push(a, len * 2)',
      'for i = 0 to array.size(a) - 1',
      `    label.new(bar_index, close + array.get(a, i), ${Q}p${Q})`,
    ].join('\n') + '\n')
    expect(diag.dropReasons || {}).toEqual({})
    const labels = live.filter((o) => o.family === 'label')
    expect(labels.length).toBe(2 * N)
    for (let i = 0; i < N; i += 1) {
      const ys = labels.filter((l) => l.createdBar === i).map((l) => l.props.y)
      expect(ys, `bar ${i}`).toEqual([BARS[i].c + 10, BARS[i].c + 28])
    }
  })

  it('⛔ a value that varies by bar (`close`) is bar 0\'s close forever: refused, counted', () => {
    expect(dropsOf(['var a = array.new_float(0)', 'if barstate.isfirst', '    array.push(a, close)',
      TABLE, 'if barstate.islast', '    for i = 0 to array.size(a) - 1',
      '        table.cell(tb, 0, i, str.tostring(array.get(a, i)))'])['loop:bounds']).toBe(1)
  })

  it('⛔ a read ABOVE the fill (empty on bar 0 only) keeps its refusal, counted', () => {
    const d = dropsOf(['var a = array.new_string(0)', TABLE, 'if barstate.islast',
      '    table.cell(tb, 1, 0, str.tostring(array.size(a)))',
      'if barstate.isfirst', `    array.push(a, ${Q}x${Q})`])
    expect(Object.values(d).reduce((s, v) => s + v, 0)).toBeGreaterThan(0)
  })

  it('⛔ an `else` arm, another statement in the body, or a later push: each keeps its refusal', () => {
    expect(dropsOf(['var a = array.new_string(0)', 'if barstate.isfirst', `    array.push(a, ${Q}x${Q})`,
      'else', `    array.push(a, ${Q}y${Q})`, ...READ])['loop:bounds']).toBe(1)
    expect(dropsOf(['var a = array.new_string(0)', 'if barstate.isfirst', `    array.push(a, ${Q}x${Q})`,
      '    array.clear(a)', ...READ])['loop:bounds']).toBe(1)
    expect(dropsOf(['var a = array.new_string(0)', 'if barstate.isfirst', `    array.push(a, ${Q}x${Q})`,
      `array.push(a, ${Q}z${Q})`, ...READ])['loop:bounds']).toBe(1)
  })

  it('⛔ a guard other than the first bar (`barstate.islast`) keeps its refusal', () => {
    expect(dropsOf(['var a = array.new_string(0)', 'if barstate.islast', `    array.push(a, ${Q}x${Q})`,
      ...READ])['loop:bounds']).toBe(1)
  })
})
