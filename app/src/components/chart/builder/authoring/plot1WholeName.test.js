// ⭐⭐ (2026-12-11, dev set A, fix lane U) AN UNLABELLED PLOT 1 WEARS THE WHOLE NAME, NEVER THE 12-CHARACTER CHIP CUT.
// Graded: "ATR Extensio" (multi_part-004), "Rate of" (ambiguous_clarify-001), "Volume" for "Volume Dry-Up" (volume-004).
import { describe, it, expect } from 'vitest'
import { applyPatch } from './index'
import { modelOf } from './model'
import { isPlot1NameLabel, buildDefinition } from '../buildDefinition'
import { parseFormula } from '../../engine/ast/parse'

const C = 'uct.authoring.patch/1'
const env = (rev, ops) => ({ contract: C, baseRevision: rev, ops, assumptions: [] })
const GATE = { tf: 'D', symbol: 'AAPL' }
const P = (s) => parseFormula(s).ast
const EXT = '(close - sma(close, 50)) / atr(high, low, close, 14)'

function created() {
  const r = applyPatch(null, env(0, [
    { op: 'create', name: 'x', placement: 'pane', outputs: [{ key: 'ext', tree: P(EXT) }] },
    { op: 'rename_definition', name: 'ATR Extension Gauge' },
  ]), { gateCtx: GATE })
  expect(r.status, JSON.stringify(r.errors)).toBe('applied')
  return r.definition
}

describe('plot 1 of a v2 document', () => {
  it('⭐ reads "ATR Extension Gauge", not "ATR Extensio"', () => {
    const d = created()
    expect(d.meta.name).toBe('ATR Extension Gauge')
    expect(d.plots[0].label).toBe('ATR Extension Gauge')
  })

  it('⭐ still FOLLOWS the name: reopened, its label is the default (empty), and a rename moves it', () => {
    const d = created()
    expect(modelOf(d).rows[0].label).toBe('')
    const r = applyPatch(d, env(1, [{ op: 'rename_definition', name: 'Rate of change, 3 months' }]), { gateCtx: GATE })
    expect(r.status, JSON.stringify(r.errors)).toBe('applied')
    expect(r.definition.plots[0].label).toBe('Rate of change, 3 months')
  })

  it('CONTROL: a v2 document saved before (plot 1 = the chip cut) is still recognised as following the name', () => {
    const d = created()
    const old = { ...d, plots: d.plots.map((p, i) => (i === 0 ? { ...p, label: 'ATR Extensio' } : p)) }
    expect(modelOf(old).rows[0].label).toBe('')
    expect(isPlot1NameLabel('ATR Extensio', 'ATR Extension Gauge')).toBe(true)
    expect(isPlot1NameLabel('ATR Extension Gauge', 'ATR Extension Gauge')).toBe(true)
    expect(isPlot1NameLabel('Extension (ATRs)', 'ATR Extension Gauge')).toBe(false)
  })

  it('CONTROL: a plot 1 the member labelled keeps its own label', () => {
    const d = created()
    const own = { ...d, plots: d.plots.map((p, i) => (i === 0 ? { ...p, label: 'Stretch' } : p)) }
    expect(modelOf(own).rows[0].label).toBe('Stretch')
  })

  it('CONTROL: the schema-1 document keeps its byte-identical chip cut', () => {
    const ast = P('ema(close, 21)')
    const d = buildDefinition({ defId: 'u_x', name: 'Above 50 on volume', source: 'ema(close, 21)', ast, mode: 'non-repainting' })
    expect(d.plots[0].label).toBe('Above 50 on')
  })
})
