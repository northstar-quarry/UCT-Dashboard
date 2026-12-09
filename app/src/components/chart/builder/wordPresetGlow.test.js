// app/src/components/chart/builder/wordPresetGlow.test.js — visual step 20
//
// The plain-words looks write the neon glow too, as the settings panel's Look picker does: "make it neon" glows every
// visible line (never a histogram), any other look clears it, Undo restores the definition exactly, and a document that
// never asked for neon is byte-identical to before (no `glow` field anywhere).
import { describe, it, expect, beforeEach } from 'vitest'
import { parseFormula } from '../engine/ast/parse'
import { clearUserDefinitions } from '../engine/nativeRegistry'
import { _resetSessions } from './authoring/conversationSessions'
import { applyTurn, newAuthoringState, undo } from './authoring/index'
import { localTurn } from './authoring/authoringSession'
import { presetOps } from './authoring/stylePresets'
import { presentedPlot } from '../engine/presentation'

const C = 'uct.authoring.patch/1'
const P = (src) => { const r = parseFormula(src); if (!r.ok) throw new Error(`${src}: ${r.error}`); return r.ast }
const GATE = { tf: 'D', symbol: 'AAPL' }

function bench() {
  const out = applyTurn(newAuthoringState(), { contract: C, baseRevision: 0, assumptions: [], ops: [{ op: 'create',
    name: 'Two averages', placement: 'price', outputs: [
      { key: 'fast', label: 'EMA 10', tree: P('ema(close, 10)') },
      { key: 'slow', label: 'SMA 50', tree: P('sma(close, 50)') }] }] }, { gateCtx: GATE })
  expect(out.result.status, JSON.stringify(out.result.errors)).toBe('applied')
  return out.state
}
const plot = (st, k) => st.working.plots.find((p) => p.key === k)

beforeEach(() => { _resetSessions(); clearUserDefinitions() })

describe('the words looks glow like the Look picker', () => {
  it('"make it neon" glows both lines; the drawn plot glows; "minimal look" clears; Undo restores exactly', () => {
    const before = bench()
    expect(JSON.stringify(before.working)).not.toMatch(/"glow"/)
    const neon = localTurn(before, 'make it neon', { gateCtx: GATE })
    expect(neon.ok).toBe(true)
    expect(plot(neon.state, 'fast').glow).toBe(true)
    expect(plot(neon.state, 'slow').glow).toBe(true)
    // the binder draws a glow for a plot that carries it (`b.plot.glow === true`), through the presentation unchanged
    expect(presentedPlot(plot(neon.state, 'fast'), { instanceId: 'i' }).glow).toBe(true)
    // a later edit that reopens the document keeps the glow (the row model carries it)
    const later = applyTurn(neon.state, { contract: C, baseRevision: neon.state.revision, assumptions: [],
      ops: [{ op: 'set_style', output: 'slow', width: 3 }] }, { gateCtx: GATE })
    expect(later.result.status, JSON.stringify(later.result.errors)).toBe('applied')
    expect(plot(later.state, 'fast').glow).toBe(true)
    const minimal = localTurn(neon.state, 'minimal look', { gateCtx: GATE })
    expect(minimal.ok).toBe(true)
    expect(JSON.stringify(minimal.state.working)).not.toMatch(/"glow"/)
    const back = undo(undo(minimal.state))
    expect(JSON.stringify(back.working)).toBe(JSON.stringify(before.working))
  })

  it('a non-neon look writes no glow field: the document stays byte-identical in that respect', () => {
    const before = bench()
    const out = localTurn(before, 'colour-blind safe colours', { gateCtx: GATE })
    expect(out.ok).toBe(true)
    expect(JSON.stringify(out.state.working)).not.toMatch(/"glow"/)
  })

  it('the ops: neon glows lines and never a histogram; other looks ask for none', () => {
    const lines = [{ key: 'a', histogram: false }, { key: 'h', histogram: true }]
    expect(presetOps('neon', lines).map((o) => o.glow)).toEqual([true, false])
    expect(presetOps('print', lines).map((o) => o.glow)).toEqual([false, false])
  })
})
