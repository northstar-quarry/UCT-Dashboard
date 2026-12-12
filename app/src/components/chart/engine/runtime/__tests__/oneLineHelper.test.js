// ⭐⭐ (2026-12-12) A HELPER WHOSE WHOLE BODY IS ONE CALL THAT RETURNS NOTHING: `head(row, txt) => table.cell(t, 0, row, txt)`.
// ⚰️ Each call of it threw away a value no one had pushed, and the script stopped on its first bar ("the program left -6 value(s) on
// the stack"); the same body on a line of its own ran. Here the one-line form draws exactly what the two-line form draws.
import { beforeEach, describe, expect, it } from 'vitest'
import { computeRuntimeColumns } from '../runtimeColumns.js'
import { __permitRuntimePaneForTests } from '../../runtimePaneGate.js'
import { __allowEveryRuntimeScriptForTests } from '../../runtimeKill.js'

const BARS = Array.from({ length: 40 }, (_, i) => ({ t: new Date(Date.UTC(2024, 0, 2) + i * 86400000).toISOString().slice(0, 10), o: 10 + i, h: 12 + i, l: 9 + i, c: 11 + i, v: 100 }))
const run = (body, objects = true) => {
  const cols = computeRuntimeColumns({ id: 'u_h', meta: {}, plots: [], compute: { kind: 'runtime', fn: 'x', rev: 1, ...(objects ? { objects: true } : {}), outputs: { p: 0 },
    source: `//@version=5\nindicator("t", overlay=true)\n${body}` } }, BARS,
  { tf: 'D', newestBarIsForming: false, symbol: { ticker: 'SPY', exchange: 'AMEX' }, historyFromListing: true })
  const o = cols.__runtimeObjects
  return { p: Array.from(cols.p), live: o && o.live.map((x) => [x.family, x.props, x.cells]) }
}
const TABLE = 'var table t = table.new(position.top_right, 2, 4)\n'
/** [name, one line, two lines, the rest] */
const HELPERS = [
  ['a table cell', 'head(row, txt) => table.cell(t, 0, row, txt)', 'head(row, txt) =>\n    table.cell(t, 0, row, txt)', `head(0, "a")\nhead(1, "b")\nif barstate.islast\n    head(2, str.tostring(close))\nplot(close)`, TABLE],
  ['a label deleted', 'rm(x) => label.delete(x)', 'rm(x) =>\n    label.delete(x)', 'l = label.new(bar_index, high, "a")\nrm(l[1])\nplot(close)', ''],
  ['a list written', 'add(x) => array.push(a, x)', 'add(x) =>\n    array.push(a, x)', 'add(close)\nadd(open)\nplot(array.size(a) + array.get(a, 0))', 'var a = array.new_float(0)\n'],
  ['a helper of a helper', 'cell(c, r, x) => table.cell(t, c, r, x)\nhead(row, txt) => cell(0, row, txt)', 'cell(c, r, x) =>\n    table.cell(t, c, r, x)\nhead(row, txt) =>\n    cell(0, row, txt)', 'head(0, "a")\nhead(1, str.tostring(close))\nplot(close)', TABLE],
]
beforeEach(() => { __permitRuntimePaneForTests(); __allowEveryRuntimeScriptForTests() })

describe('a one-line helper that returns nothing', () => {
  it.each(HELPERS)('%s: the same as on a line of its own', (_name, one, two, rest, before) => {
    const a = run(`${before}${one}\n${rest}`)
    expect(a).toEqual(run(`${before}${two}\n${rest}`))
    expect(a.p.every(Number.isFinite)).toBe(true)
  })
  it('what it wrote is there', () => {
    const { live } = run(`${TABLE}head(row, txt) => table.cell(t, 0, row, txt)\nhead(0, "a")\nhead(1, str.tostring(close))\nplot(close)`)
    expect(live[0][2].map((c) => c.props.text)).toEqual(['a', '50'])
  })
  it('and in the build that leaves drawings to the object program', () => {
    expect(run(`${TABLE}head(row, txt) => table.cell(t, 0, row, txt)\nhead(0, "a")\nplot(close)`, false).p.slice(0, 2)).toEqual([11, 12])
  })
  it('⛔ one that returns a drawing keeps its value', () => {
    const { live } = run('mk(x) => label.new(bar_index, x, "a")\nl = mk(high)\nlabel.delete(l[1])\nplot(label.get_y(l))')
    expect(live).toHaveLength(1)
    expect(live[0][1].y).toBe(51)
  })
  it('⛔ and reading the value of one that has none is refused by name', () => {
    let why = null
    try { run(`${TABLE}head(row) => table.cell(t, 0, row, "a")\nx = head(0)\nplot(na(x) ? 1 : 0)`) } catch (e) { why = e.message }
    expect(why).toMatch(/`head` ends in a drawing/)
  })
})
