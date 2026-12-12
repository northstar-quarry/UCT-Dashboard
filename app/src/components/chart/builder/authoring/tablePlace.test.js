import { describe, it, expect } from 'vitest'
import { parseFormula } from '../../engine/ast/parse'
import { tablePositionOf } from '../../engine/objectTableLook.js'
import { applyPatch, applyTurn, openAuthoringState } from './index'
import { tableSpecOfDefinition } from './tables'
import { cornerLine, cornerMetaOf, cornerOfTable, namesAPlace } from './tablePlace'
import { scriptOfDefinition } from './workingScript'

describe('a place is the member\'s when their words name it', () => {
  it('reads the ways a place is said', () => {
    for (const w of ['table in the top left corner please', 'put it at the bottom right', 'Bottom-left dashboard', 'upper right hand corner', 'on the left side', 'a table on the right', 'centre top', 'in the middle of the chart', ['Show ADR', 'move it to the top']]) expect(namesAPlace(w), String(w)).toBe(true)
  })
  it('and not words that only sound like one', () => {
    for (const w of ['close in the bottom third of the range', 'top 10 stocks by volume', 'right after the open', 'the last 20 days', 'how far price is from the upper band', 'left over', 'a table of returns', null, undefined, []]) expect(namesAPlace(w), String(w)).toBe(false)
  })
})

describe('the corner a table gets', () => {
  const T = (position) => ({ op: 'set_table', position, cells: [{ row: 0, col: 0, text: 'ADR' }, { row: 0, col: 1, output: 'n1' }] })
  const env = (rev, ops) => ({ contract: 'uct.authoring.patch/1', baseRevision: rev, ops, assumptions: [] })
  const GATE = { tf: 'D', symbol: 'AAPL' }
  const first = (position, memberWords) => { const r = applyPatch(null, env(0, [{ op: 'create', name: 'Range', placement: 'price', outputs: [{ key: 'n1', label: 'ADR', tree: parseFormula('high - low').ast }] }, T(position)]), { gateCtx: GATE, memberWords }); expect(r.status, JSON.stringify(r.errors)).toBe('applied'); return r.definition }
  const next = (def, position, memberWords) => { const st = openAuthoringState(def, { defId: 'u_0a1b2c3d4e5f', version: 1 }); const op = T(position); op.cells[0].text = 'Range'; const t = applyTurn(st, env(st.revision, [op]), { gateCtx: GATE, memberWords }); expect(t.result.status, JSON.stringify(t.result.errors)).toBe('applied'); return tableSpecOfDefinition(t.state.working).position }
  const at = (d) => tableSpecOfDefinition(d).position
  it('the assistant\'s corner is the chart\'s to choose, the member\'s is kept, and with no words known it stands', () => {
    expect(at(first('top_right', 'a table with the ADR'))).toBe('auto'); expect(at(first('top_right', 'a table at the top right'))).toBe('top_right'); expect(at(first('top_right', undefined))).toBe('top_right')
    expect(cornerOfTable(undefined, null, 'x')).toBe('auto')
  })
  it('a placed table stays through an edit that names no place, whatever the assistant writes, and moves when asked', () => {
    const placed = first('top_left', 'table top left'); expect(next(placed, 'top_right', 'call it Range')).toBe('top_left'); expect(next(placed, 'bottom_right', 'move it to the bottom right')).toBe('bottom_right')
    expect(next(first('top_right', 'a table'), 'top_right', 'call it Range')).toBe('auto')
  })
})

describe('the same for a JavaScript table, whose program names the corner', () => {
  const JS = (n) => `indicator({ compute(bar) { if (bar.isLast) bar.table('t', 'top_right', [['${n}', 1]]); return {} } })`
  const meta = (n, o) => cornerMetaOf(JS(n), o)
  it('free when nobody named it; not when the member did, when it draws no table, or when their words are not known', () => {
    expect(meta(1, { words: 'a table of returns' })).toEqual({ tableCorner: 'free' })
    expect([meta(1, { words: 'a table at the bottom left' }), meta(1, {}), cornerMetaOf('indicator({})', { words: 'x' })]).toEqual([{}, {}, {}])
  })
  it('through a rewrite it keeps what it was, also one saved and opened again', () => {
    expect(meta(3, { words: 'make it green', prior: JS(2) })).toEqual({})
    scriptOfDefinition({ compute: { kind: 'script', source: JS(2) }, meta: { name: 'x', tableCorner: 'free' } })
    expect(meta(3, { words: 'make it green', prior: JS(2) })).toEqual({ tableCorner: 'free' }); expect(meta(3, { words: 'put it top left', prior: JS(2) })).toEqual({})
    expect(meta(3, { words: 'add a table', prior: 'indicator({})' })).toEqual({ tableCorner: 'free' })
  })
  it('the carried program says nothing of it to the server', () => {
    expect(Object.keys(scriptOfDefinition({ compute: { kind: 'script', source: JS(5) }, meta: { name: 'x', tableCorner: 'free' } })).sort()).toEqual(['lane', 'name', 'source'])
  })
  it('the chart picks the corner of a free one, the member\'s own setting before it', () => {
    const d = (m) => ({ compute: { kind: 'script' }, meta: m }); expect(tablePositionOf(d({ tableCorner: 'free' }), {})).toBe('auto'); expect(tablePositionOf(d({}), {})).toBeNull()
    expect(tablePositionOf(d({ tableCorner: 'free' }), { presentation: { tablePosition: 'bottom_left' } })).toBe('bottom_left')
  })
  it('a reply that names a corner is set right beside it', () => {
    expect(cornerLine({ tableCorner: 'free' }, 'The table is in the top right corner.')).toHaveLength(1); expect(cornerLine({ tableCorner: 'free' }, 'A table of returns.')).toEqual([]); expect(cornerLine({}, 'top right corner')).toEqual([])
  })
})
