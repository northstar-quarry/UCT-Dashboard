// The width of a bounded reading's range, added to it or taken from it, is how the formula is written: never a setting.
// ⚰️ "Williams %R 14 (0-100) number", set to 100, stood in the member's Inputs (rig lane_specific-D004).
import { describe, it, expect } from 'vitest'
import { applyPatch } from './index'
import { panelNumbers } from './panelNumbers'
import { parseFormula } from '../../engine/ast/parse'

const G = { tf: 'D', symbol: 'AAPL' }
const P = (s) => { const r = parseFormula(s); if (!r.ok) throw new Error(`${s}: ${r.error}`); return r.ast }
const build = (outputs, ...ops) => {
  const r = applyPatch(null, { contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [], ops: [{ op: 'create', name: 'x', placement: 'pane',
    outputs: Object.entries(outputs).map(([key, f]) => ({ key, tree: P(f) })) }, ...ops] }, { gateCtx: G })
  expect(r.status, JSON.stringify(r.errors)).toBe('applied')
  return { ...r.definition, id: 'u_0000000000aa', version: 1 }
}

describe('the width of a bounded reading\'s range is how the formula is written, not a setting', () => {
  it('Williams %R + 100 keeps its length and its levels; the 100 is no setting', () => {
    const d = build({ w: 'williamsR(high, low, close, 14) + 100', up: 'williamsR(high, low, close, 14) + 100 > 80' })
    const names = panelNumbers(d).map((n) => [n.name, n.value])
    expect(names.some(([, v]) => v === 14)).toBe(true)
    expect(names.some(([, v]) => v === 80)).toBe(true)
    expect(names.some(([, v]) => v === 100)).toBe(false)
  })
  it('100 - RSI turns it over: no setting; RSI + 20 is a number a member may move', () => {
    expect(panelNumbers(build({ r: '100 - rsi(close, 14)' })).some((n) => n.value === 100)).toBe(false)
    expect(panelNumbers(build({ r: 'rsi(close, 14) + 20' })).some((n) => n.value === 20)).toBe(true)
  })
})
