// ⭐⭐ (2026-12-11, dev set A, fix lane U) A LEVEL THE MEMBER ASKED FOR IS DRAWN AS A THRESHOLD, NOT A RECEDING ZERO LINE.
// Graded faint: breadth-006, house_gallery-006, volume-006, house_gallery-012 (white at 12%, long dashes).
import { describe, it, expect } from 'vitest'
import { applyPatch } from './index'
import { parseFormula } from '../../engine/ast/parse'
import { LEVELS_GUIDE } from '../buildDefinition'

const C = 'uct.authoring.patch/1'
const env = (rev, ops) => ({ contract: C, baseRevision: rev, ops, assumptions: [] })
const alphaOf = (c) => { const m = /rgba\([^)]*,\s*([\d.]+)\)$/.exec(c); return m ? Number(m[1]) : 1 }

describe('a member-asked level', () => {
  it('⭐ is drawn at threshold strength (alpha >= 0.35, dashed), in a grey that reads on dark and light', () => {
    const r = applyPatch(null, env(0, [
      { op: 'create', name: 'x', placement: 'pane', outputs: [{ key: 'v', tree: parseFormula('rsi(close, 14)').ast }] },
      { op: 'set_levels', values: [70, 30] },
    ]), { gateCtx: { tf: 'D', symbol: 'AAPL' } })
    expect(r.status, JSON.stringify(r.errors)).toBe('applied')
    const g = r.definition.plots.find((p) => p.style === 'hlines')
    expect(g.levels).toEqual([70, 30])
    expect(alphaOf(g.color)).toBeGreaterThanOrEqual(0.35)
    expect(g.color).not.toMatch(/255,\s*255,\s*255/)
    expect(g.lineStyle).toBe('dashed')
    expect(g).toMatchObject(LEVELS_GUIDE)
  })
})
