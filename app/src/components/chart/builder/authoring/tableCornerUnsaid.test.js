// (2026-12-12, lane V) THE CORNER A TABLE TAKES BY ITSELF IS THE CHART'S BUSINESS. A table placed by nobody takes the corner that
// hides the fewest bars. The assistant's prompt, its patch schema and the script contract do not speak of it, so the view it is
// handed must not either: a place it never heard of would come back in a patch and be refused.
import { describe, it, expect } from 'vitest'
import { parseFormula } from '../../engine/ast/parse'
import { applyPatch, applyTurn, openAuthoringState } from './index'
import { compactView } from './compactView'
import { tableSpecOfDefinition } from './tables'
import schema from './patchSchema.json'

const P = (src) => parseFormula(src).ast
const env = (rev, ops) => ({ contract: 'uct.authoring.patch/1', baseRevision: rev, ops, assumptions: [] })
const GATE = { tf: 'D', symbol: 'AAPL' }
const create = { op: 'create', name: 'Range', placement: 'price', outputs: [{ key: 'n1', label: 'ADR', tree: P('high - low') }] }
const table = (position) => ({ op: 'set_table', ...(position ? { position } : {}), cells: [{ row: 0, col: 0, text: 'ADR' }, { row: 0, col: 1, output: 'n1' }] })
const built = (position) => { const r = applyPatch(null, env(0, [create, table(position)]), { gateCtx: GATE }); expect(r.status, JSON.stringify(r.errors)).toBe('applied'); return r.definition }

describe('a table nobody placed', () => {
  it('takes the chart\'s own corner, and the assistant is not told a word it does not know', () => {
    const def = built(); expect(tableSpecOfDefinition(def).position).toBe('auto')
    const view = compactView(def, openAuthoringState(def, { defId: 'u_0a1b2c3d4e5f', version: 1 }), GATE)
    expect(view.definition.table.cells).toHaveLength(2); expect('position' in view.definition.table).toBe(false)
    expect(view.capabilities.tablePositions).toHaveLength(9); expect(view.capabilities.tablePositions).not.toContain('auto')
    expect(schema.$defs.op_set_table.properties.position.enum).not.toContain('auto')
  })
  it('keeps it when the assistant rewrites the cells, and gives it up for a place the member named', () => {
    const turn = (def, op) => { const st = openAuthoringState(def, { defId: 'u_0a1b2c3d4e5f', version: 1 }); const t = applyTurn(st, env(st.revision, [op]), { gateCtx: GATE }); expect(t.result.status, JSON.stringify(t.result.errors)).toBe('applied'); return tableSpecOfDefinition(t.state.working).position }
    const other = (op) => ({ ...op, cells: op.cells.map((c) => (c.text ? { ...c, text: 'Daily range' } : c)) })
    expect(turn(built(), other(table()))).toBe('auto'); expect(turn(built(), other(table('bottom_left')))).toBe('bottom_left'); expect(turn(built('top_left'), other(table()))).toBe('top_left')
  })
  it('a table somebody placed stays where it is when something else is edited', () => {
    const after = (def, op) => { const st = openAuthoringState(def, { defId: 'u_0a1b2c3d4e5f', version: 1 }); const t = applyTurn(st, env(st.revision, [op]), { gateCtx: GATE }); expect(t.result.status, JSON.stringify(t.result.errors)).toBe('applied'); return tableSpecOfDefinition(t.state.working) }
    for (const at of ['top_left', 'top_right', 'bottom_right']) for (const op of [{ op: 'set_style', output: 'n1', color: '#ff0000' }, { op: 'set_output_tree', output: 'n1', tree: P('high - close') }, { op: 'rename_definition', name: 'Another name' }])
      expect(after(built(at), op).position, `${at} after ${op.op}`).toBe(at)
  })
  it('CONTROL: a named place is in the view as it was', () => {
    const def = built('top_left'); expect(compactView(def, openAuthoringState(def, { defId: 'u_0a1b2c3d4e5f', version: 1 }), GATE).definition.table.position).toBe('top_left')
  })
})
