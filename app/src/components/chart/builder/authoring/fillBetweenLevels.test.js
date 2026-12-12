// app/src/components/chart/builder/authoring/fillBetweenLevels.test.js
//
// (2026-12-11, house gallery high-52w-proximity, graded 58) "Shade the area between 0 and -15%": the patch made two fixed
// levels (`0`, `-15`) and a fill between them, and the patch layer refused it (`fill:not-series`, "`zero` is a yes/no"):
// a tree of number literals reads as a truth value to the sentence rules. A fixed level is a number; a fill between two
// levels, or a line and a level, is served. CONTROL: a fill edge that IS a yes/no (a comparison) is still refused.
import { describe, it, expect } from 'vitest'
import { parseFormula } from '../../engine/ast/parse'
import { applyTurn, newAuthoringState } from './index'

const P = (src) => { const r = parseFormula(src); if (!r.ok) throw new Error(`${src}: ${r.error}`); return r.ast }
const GATE = { tf: 'D', symbol: 'AAPL' }
const build = (edges) => applyTurn(newAuthoringState(), {
  contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [], ops: [
    { op: 'create', name: 'Distance', placement: 'pane', primary: 'dd', outputs: [
      { key: 'dd', label: '% below high', tree: P('(close / highest(high, 252) - 1) * 100') },
      { key: 'top', label: '0%', tree: P(edges[0]) }, { key: 'bot', label: '-15%', tree: P(edges[1]) }] },
    { op: 'set_fill', output: 'top', with: 'bot', color: '#089981', opacity: 0.12 }] }, { gateCtx: GATE })

describe('a fill between fixed levels', () => {
  it('is served between 0 and -15', () => {
    const out = build(['0', '-15'])
    expect(out.result.status, JSON.stringify(out.result.errors)).toBe('applied')
    expect(out.state.working.plots.find((p) => p.key === 'top').fill).toMatchObject({ with: 'bot' })
  })
  it('is served between a level and an arithmetic level', () => {
    expect(build(['100 - 30', '1']).result.status).toBe('applied')
  })
  it('CONTROL: an edge that is a yes/no stays refused', () => {
    const out = build(['close > open', '-15'])
    expect(out.result.status).toBe('refused')
    expect(out.result.errors.map((e) => e.code)).toContain('fill:not-series')
  })
})
