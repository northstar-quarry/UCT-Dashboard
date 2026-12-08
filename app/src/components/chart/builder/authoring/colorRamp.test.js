// ⭐⭐ VISUAL STEP 4 (2026-12-08): A COLOUR RAMP. `set_color_states` with `ramp: {from, to, low, high}` colours an output
// by its own value on a gradient (`color.from_gradient`'s semantics: `from` at `low`, `to` at `high`, held beyond),
// blended in OKLab. One hidden position column (`<key>_cs`), recognised back, re-derived when the output's maths moves,
// and replaced or removed like any colour rule.
import { describe, it, expect } from 'vitest'
import { parseFormula } from '../../engine/ast/parse'
import * as registry from '../../engine/nativeRegistry'
import { applyPatch } from './index'
import { validatePatchShape } from './patchValidate'
import { plotColorRule } from './colorRules'
import { gradientPointColour } from '../../engine/pool'
import { oklabBlendHex } from '../../engine/oklab'
import { decomposeRampTree, rampTree } from './colorStates'

const P = (src) => { const r = parseFormula(src); if (!r.ok) throw new Error(`${src}: ${r.error}`); return r.ast }
const C = 'uct.authoring.patch/1'
const env = (rev, ops) => ({ contract: C, baseRevision: rev, ops, assumptions: [] })
const GATE = { tf: 'D', symbol: 'AAPL' }
const BARS = Array.from({ length: 120 }, (_, i) => {
  const c = 100 + 8 * Math.sin(i / 7)
  return { t: 1_700_000_000 + i * 86400, o: c, h: c + 1, l: c - 1, c, v: 1_000_000 }
})
const applied = (r) => { expect(r.status, JSON.stringify(r.errors)).toBe('applied'); return r }
const RAMP = { from: '#2962FF', to: '#FF6D00', low: 30, high: 70 }
const create = [
  { op: 'create', name: 'RSI ramp', placement: 'pane', outputs: [{ key: 'rsi', label: 'RSI', tree: P('rsi(close, 14)') }] },
  { op: 'set_color_states', output: 'rsi', ramp: RAMP },
]

describe('step 4: a colour ramp', () => {
  it('the patch shape takes a ramp instead of states', () => {
    expect(validatePatchShape(env(0, create)).ok).toBe(true)
    const none = applyPatch(null, env(0, [create[0], { op: 'set_color_states', output: 'rsi' }]), { gateCtx: GATE })
    expect(none.errors[0].code).toBe('color:states-missing')
  })

  it('DID one hidden position column and an OKLab gradient on the line; read back as a ramp', () => {
    const r = applied(applyPatch(null, env(0, create), { gateCtx: GATE }))
    const def = r.definition
    const plot = def.plots.find((p) => p.key === 'rsi')
    expect(plot.colorMode).toBe('column:rsi_cs')
    expect(plot.colorGradient).toEqual({ from: RAMP.from, to: RAMP.to, space: 'oklab' })
    expect(def.plots.find((p) => p.key === 'rsi_cs')).toMatchObject({ hidden: true })
    expect(plotColorRule(def, plot)).toEqual({ rule: 'ramp', ...RAMP })
  })

  it('the drawn colour of a bar is its value on the ramp: low is `from`, high is `to`, the middle is OKLab', () => {
    const def = applied(applyPatch(null, env(0, create), { gateCtx: GATE })).definition
    registry.installUserDefinitions([def])
    const cols = registry.computeFor(def, BARS, {}, { tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' } })
    const rsi = Array.from(cols.rsi)
    const pos = Array.from(cols.rsi_cs)
    const i = rsi.findIndex(Number.isFinite)
    expect(pos[i]).toBeCloseTo((rsi[i] - 30) / 40, 9)
    const g = { a: 0, b: 0, transparency: null, space: 'oklab', fromHex: RAMP.from, toHex: RAMP.to }
    expect(gradientPointColour(g, (30 - 30) / 40)).toBe('#2962FF')
    expect(gradientPointColour(g, (90 - 30) / 40)).toBe('#FF6D00')
    expect(gradientPointColour(g, 0.5)).toBe(oklabBlendHex(RAMP.from, RAMP.to, 0.5))
  })

  it('states [] removes the ramp and its column', () => {
    const def = applied(applyPatch(null, env(0, create), { gateCtx: GATE })).definition
    const r2 = applied(applyPatch(def, env(def.rev ?? 1, [{ op: 'set_color_states', output: 'rsi', states: [] }]),
      { baseRevision: def.rev, gateCtx: GATE }))
    const plot = r2.definition.plots.find((p) => p.key === 'rsi')
    expect(plot.colorGradient).toBeUndefined()
    expect(plot.colorMode).toBeUndefined()
    expect(r2.definition.plots.find((p) => p.key === 'rsi_cs')).toBeUndefined()
  })

  it('⛔ equal ends, a channel, or a yes/no output are refused by name', () => {
    const bad = (op) => applyPatch(null, env(0, [create[0], op]), { gateCtx: GATE })
    expect(bad({ op: 'set_color_states', output: 'rsi', ramp: { ...RAMP, high: 30 } }).errors[0].code).toBe('color:ramp-range')
    expect(bad({ op: 'set_color_states', channel: 'barcolor', ramp: RAMP }).errors[0].code).toBe('color:ramp-target')
  })

  it('the tree round-trips: a ramp is recognised only over its own output', () => {
    const x = P('rsi(close, 14)')
    expect(decomposeRampTree(rampTree(x, 30, 70), x)).toEqual({ low: 30, high: 70 })
    expect(decomposeRampTree(rampTree(x, 30, 70), P('close'))).toBe(null)
  })
})
