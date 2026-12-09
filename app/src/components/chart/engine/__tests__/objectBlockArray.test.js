// app/src/components/chart/engine/__tests__/objectBlockArray.test.js
//
// ─── ⭐⭐ CENSUS-WAVE2 — A NON-`var` ARRAY MADE AND PUSHED INSIDE A BLOCK ─────
//
// `if barstate.islast` / `v = array.new_string(0)` (or `array.from(...)`) / pushes / a loop over
// `array.size(v)` filling cells. Pine makes `v` again each time the block runs; its contents are
// that run's pushes in statement order. Expectations are Pine's rule by hand; synthetic only.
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
  const d = memberPaneDefinition({ source: HEAD + body, id: 'u_block_array', name: 'blockarr' })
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
const dropsOf = (body) => (translatePine(HEAD + body.join('\n') + '\n').objectDiagnostics || {}).dropReasons || {}
const total = (d) => Object.values(d).reduce((s, v) => s + v, 0)

describe('⭐⭐ a non-`var` array made and pushed INSIDE a block is read in that block', () => {
  it('text cells: `array.new_string(0)` + pushes under `if barstate.islast`, in push order', () => {
    const { diag, live } = run([
      TABLE,
      'if barstate.islast',
      '    v = array.new_string(0)',
      `    array.push(v, close > open ? ${Q}Up${Q} : ${Q}Dn${Q})`,
      `    v.push(${Q}mid${Q})`,
      '    for i = 0 to array.size(v) - 1',
      '        table.cell(tb, 0, i, array.get(v, i))',
    ].join('\n') + '\n')
    expect(diag.dropReasons || {}).toEqual({})
    const b = BARS[LAST]
    expect(cellText(live, 0, 0)).toBe(b.c > b.o ? 'Up' : 'Dn')
    expect(cellText(live, 0, 1)).toBe('mid')
    expect(cellText(live, 0, 2)).toBeUndefined()
  })

  it('block-local `array.from(...)` then a push: from-slots first, the push after', () => {
    const { diag, live } = run([
      TABLE,
      'if barstate.islast',
      `    v = array.from(${Q}a${Q}, ${Q}b${Q})`,
      `    array.push(v, ${Q}c${Q})`,
      '    for i = 0 to array.size(v) - 1',
      '        table.cell(tb, 1, i, array.get(v, i))',
    ].join('\n') + '\n')
    expect(diag.dropReasons || {}).toEqual({})
    expect([0, 1, 2, 3].map((r) => cellText(live, 1, r))).toEqual(['a', 'b', 'c', undefined])
  })

  it('numbers: a block that runs on some bars reads that bar\'s pushes (labels)', () => {
    const { diag, live } = run([
      'if close > open',
      '    v = array.new_float(0)',
      '    array.push(v, high)',
      '    array.push(v, low)',
      '    for i = 0 to array.size(v) - 1',
      `        label.new(bar_index, array.get(v, i), ${Q}p${Q})`,
    ].join('\n') + '\n')
    expect(diag.dropReasons || {}).toEqual({})
    const labels = live.filter((o) => o.family === 'label')
    let want = 0
    for (let i = 0; i < N; i += 1) {
      const ys = labels.filter((l) => l.createdBar === i).map((l) => l.props.y)
      // Pine: the block runs only where close > open, and there the array is [high, low].
      const b = BARS[i]
      if (b.c > b.o) { want += 2; expect(ys, `bar ${i}`).toEqual([b.h, b.l]) } else expect(ys, `bar ${i}`).toEqual([])
    }
    expect(labels.length).toBe(want)
    expect(want).toBeGreaterThan(0)
  })

  it('statement order: a loop between two pushes walks one slot, the loop after them two', () => {
    const { diag, live } = run([
      TABLE,
      'if barstate.islast',
      '    v = array.new_float(0)',
      '    array.push(v, 7)',
      '    for i = 0 to array.size(v) - 1',
      `        table.cell(tb, 0, i, str.tostring(array.get(v, i)))`,
      '    array.push(v, 9)',
      '    for i = 0 to array.size(v) - 1',
      `        table.cell(tb, 1, i, str.tostring(array.get(v, i)))`,
    ].join('\n') + '\n')
    expect(diag.dropReasons || {}).toEqual({})
    expect([0, 1].map((r) => cellText(live, 0, r))).toEqual(['7', undefined])
    expect([0, 1, 2].map((r) => cellText(live, 1, r))).toEqual(['7', '9', undefined])
  })

  it('⛔ a push in a nested block keeps its refusal (counted)', () => {
    expect(total(dropsOf([TABLE, 'if barstate.islast', '    v = array.new_float(0)', '    if close > open',
      '        array.push(v, close)', '    for i = 0 to array.size(v) - 1',
      '        table.cell(tb, 0, i, str.tostring(array.get(v, i)))']))).toBeGreaterThan(0)
  })

  it('⛔ any other write (`array.set`, `array.clear`) keeps its refusal (counted)', () => {
    for (const w of ['    array.set(v, 0, 1.0)', '    array.clear(v)']) {
      expect(total(dropsOf([TABLE, 'if barstate.islast', '    v = array.new_float(0)', '    array.push(v, close)',
        w, '    for i = 0 to array.size(v) - 1',
        '        table.cell(tb, 0, i, str.tostring(array.get(v, i)))'])), w).toBeGreaterThan(0)
    }
  })

  it('⛔ a history-keeping call pushed under a guard that varies keeps its refusal (counted)', () => {
    expect(total(dropsOf(['if close > open', '    v = array.new_float(0)', '    array.push(v, ta.sma(close, 3))',
      '    for i = 0 to array.size(v) - 1', `        label.new(bar_index, array.get(v, i), ${Q}p${Q})`]))).toBeGreaterThan(0)
  })

})
