// ⭐⭐ (2026-12-11, lane V, visual quality) A TABLE-ONLY BUILD NEVER OPENS AN EMPTY PANE.
//
// Dev set A stats_table-015 / stats_table-029: the door built a statistics table from hidden outputs with
// `create placement: 'pane'` and then `set_table`. Nothing draws in that pane, so the member gets a blank strip under
// the chart (graded "a table-only build opens an empty lower pane"). The build now sits on the price chart, said as
// an engine note, unless the member named the pane or the build draws something there.
import { describe, it, expect } from 'vitest'
import { parseFormula } from '../../engine/ast/parse'
import { applyPatch, applyTurn, openAuthoringState } from './index'
import { tableSpecOfDefinition } from './tables'

const P = (src) => { const r = parseFormula(src); if (!r.ok) throw new Error(`${src}: ${r.error}`); return r.ast }
const env = (rev, ops) => ({ contract: 'uct.authoring.patch/1', baseRevision: rev, ops, assumptions: [] })
const GATE = { tf: 'D', symbol: 'AAPL' }
const applied = (r) => { expect(r.status, JSON.stringify(r.errors)).toBe('applied'); return r }
const onPrice = (def) => !!(def.placement && def.placement.target === 'price')

const statsCreate = (extra = {}) => ({ op: 'create', name: 'Return distribution', placement: 'pane', outputs: [
  { key: 'n1', label: 'Down days', tree: P('sum(close < close[1] ? 1 : 0, 252)'), hidden: true },
  { key: 'n2', label: 'Up days', tree: P('sum(close > close[1] ? 1 : 0, 252)'), hidden: true, ...extra }] })
const table = { op: 'set_table', position: 'top_right', cells: [
  { row: 0, col: 0, text: 'Down days' }, { row: 0, col: 1, output: 'n1' },
  { row: 1, col: 0, text: 'Up days' }, { row: 1, col: 1, output: 'n2' }] }

describe('a build that draws only a table', () => {
  it('THE FINDING: every output hidden + a table -> it sits on the price chart, not in an empty pane', () => {
    const r = applied(applyPatch(null, env(0, [statsCreate(), table]), { gateCtx: GATE }))
    expect(onPrice(r.definition)).toBe(true)
    expect(tableSpecOfDefinition(r.definition).cells).toEqual(table.cells)      // the table itself is untouched
    expect(r.changes).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'placement-set', to: 'price', reason: 'table-only' })]))
    expect(r.assumptions.some((a) => a.source === 'engine' && /empty pane/.test(a.text))).toBe(true)
  })

  it('THE FINDING on a follow-up: a table added to a hidden-only build moves it too', () => {
    const first = applied(applyPatch(null, env(0, [statsCreate()]), { gateCtx: GATE })).definition
    const st = openAuthoringState(first, { defId: 'u_0a1b2c3d4e5f', version: 1 })
    const t = applyTurn(st, env(st.revision, [table]), { gateCtx: GATE })
    expect(t.result.status, JSON.stringify(t.result.errors)).toBe('applied')
    expect(onPrice(t.state.working)).toBe(true)
  })

  it('CONTROL: a build that DRAWS a line keeps its pane, table or not', () => {
    const r = applied(applyPatch(null, env(0, [statsCreate({ hidden: false }), table]), { gateCtx: GATE }))
    expect(onPrice(r.definition)).toBe(false)
  })

  it('CONTROL: a marker draws in the pane, so the pane stays', () => {
    const r = applied(applyPatch(null, env(0, [statsCreate(), table,
      { op: 'add_output', key: 'up', label: 'Up', tree: P('close > close[1]') },
      { op: 'set_marker', output: 'up', shape: 'circle', position: 'aboveBar' }]), { gateCtx: GATE }))
    expect(onPrice(r.definition)).toBe(false)
  })

  it('CONTROL: a level draws in the pane, so the pane stays', () => {
    const r = applied(applyPatch(null, env(0, [statsCreate(), table, { op: 'set_levels', values: [100] }]), { gateCtx: GATE }))
    expect(onPrice(r.definition)).toBe(false)
  })

  it('CONTROL: a pane the member named in this change is never overruled', () => {
    const r = applied(applyPatch(null, env(0, [statsCreate(), table, { op: 'set_placement', target: 'pane' }]), { gateCtx: GATE }))
    expect(onPrice(r.definition)).toBe(false)
  })

  it('CONTROL: hidden outputs with NO table are left alone (that build is a refusal question elsewhere)', () => {
    const r = applyPatch(null, env(0, [statsCreate()]), { gateCtx: GATE })
    if (r.status === 'applied') expect(onPrice(r.definition)).toBe(false)
  })
})
