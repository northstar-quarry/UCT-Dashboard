// E1 (2026-12-02) — AN INDICATOR HOLDS SIXTEEN COLUMNS, NOT EIGHT.
//
// The 2026-12-01/02 capability sweeps refused Guppy's multiple moving average (twelve lines) at
// `output:limit`. The eight was the contract number written on 2026-10-06 with no measured reason
// (render, legend or compute): the chart draws every plot of a definition the same way whatever the
// count, a Pine script installed through the member door already draws more than eight, and each
// column is its own tree under its own budget. So the contract number moved to sixteen, and both
// places it is spelled in the contract (`x-uct-limits.maxOutputs` and the create op's `maxItems`)
// are held equal here.
//
// What this rails: a twelve-line create applies, computes every line and gives each a plot; the
// sixteenth output is accepted and the seventeenth refused at `output:limit`, by add and by create.
import { describe, it, expect } from 'vitest'
import { parseFormula } from '../../engine/ast/parse'
import * as registry from '../../engine/nativeRegistry'
import { applyPatch } from './index'
import { PATCH_LIMITS, PATCH_SCHEMA } from './patchValidate'
import { VIEW_MAX_OUTPUTS } from './compactView'

const P = (src) => { const r = parseFormula(src); if (!r.ok) throw new Error(`${src}: ${r.error}`); return r.ast }
const C = 'uct.authoring.patch/1'
const env = (rev, ops) => ({ contract: C, baseRevision: rev, ops, assumptions: [] })
const N = 300
const BARS = Array.from({ length: N }, (_, i) => {
  const c = 100 + 0.1 * i + 6 * Math.sin(i / 7)
  return { t: 1_700_000_000 + i * 86400, o: c - 0.4, h: c + 1.5, l: c - 1.5, c, v: 1_000_000 + 1000 * (i % 11) }
})
const GMMA = [3, 5, 8, 10, 12, 15, 30, 35, 40, 45, 50, 60]
const lines = (periods) => periods.map((n) => ({ key: `e${n}`, label: `EMA ${n}`, tree: P(`ema(close, ${n})`) }))
const create = (outputs) => env(0, [{ op: 'create', name: 'Lines', placement: 'price', outputs }])

describe('the output limit is sixteen', () => {
  it('is one number in the contract: the limit, the create op and the view all read it', () => {
    expect(PATCH_LIMITS.maxOutputs).toBe(16)
    expect(PATCH_SCHEMA.$defs.op_create.properties.outputs.maxItems).toBe(PATCH_LIMITS.maxOutputs)
    expect(VIEW_MAX_OUTPUTS).toBe(PATCH_LIMITS.maxOutputs)
  })

  it('GMMA: twelve lines apply, each is a plot, and each computes its own EMA', () => {
    const r = applyPatch(null, create(lines(GMMA)))
    expect(r.status, JSON.stringify(r.errors)).toBe('applied')
    const def = r.definition
    const keys = GMMA.map((n) => `e${n}`)
    for (const k of keys) expect(def.plots.some((p) => p.key === k), k).toBe(true)
    registry.installUserDefinitions([def])
    const cols = registry.computeFor(def, BARS, {}, { tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' } })
    for (const k of keys) {
      const col = Array.from(cols[k])
      expect(col.length).toBe(N)
      expect(Number.isFinite(col[N - 1]), k).toBe(true)
    }
    // the lines are different lines (a cap that silently dropped or duplicated one would not be)
    expect(new Set(keys.map((k) => cols[k][N - 1].toFixed(6))).size).toBe(keys.length)
  })

  it('sixteen outputs apply on create; seventeen are refused', () => {
    const sixteen = lines(Array.from({ length: 16 }, (_, i) => 2 + i))
    expect(applyPatch(null, create(sixteen)).status).toBe('applied')
    const seventeen = lines(Array.from({ length: 17 }, (_, i) => 2 + i))
    const r = applyPatch(null, create(seventeen))
    expect(r.status).toBe('refused')
  })

  it('add_output fills to sixteen and the seventeenth is refused at output:limit', () => {
    let def = applyPatch(null, create(lines([2]))).definition
    for (let i = 1; i < 16; i++) {
      const r = applyPatch(def, env(def.rev ?? 1, [{ op: 'add_output', key: `x${i}`, label: `X ${i}`, tree: P(`sma(close, ${i + 2})`) }]), { baseRevision: def.rev })
      if (r.status !== 'applied') {
        // the add op's own shape in this contract: report it rather than guess past it
        throw new Error(`add ${i}: ${JSON.stringify(r.errors)}`)
      }
      def = r.definition
    }
    expect(def.plots.length).toBe(16)
    const over = applyPatch(def, env(def.rev ?? 1, [{ op: 'add_output', key: 'x16', label: 'X 16', tree: P('sma(close, 40)') }]), { baseRevision: def.rev })
    expect(over.status).toBe('refused')
    expect(over.errors.map((e) => e.code)).toContain('output:limit')
  })
})
