// ⭐⭐ (2026-12-12, fix lane U) A CUT NAME IS NEVER SHOWN, for saved indicators too, and the stored document is untouched.
import { describe, it, expect } from 'vitest'
import { shownPlotLabel, shownIndicatorName, isInternalColumn, chipName } from './labelText'
import { plotTitlesOf } from './pinePresentation'
import { metaOf } from './doorVerify/doorVerifyEntry'
import { outputNamer } from '../builder/authoring/readback'
import { applyPatch } from '../builder/authoring'
import { modelOf, fidelityResidual } from '../builder/authoring/model'
import { parseFormula } from './ast/parse'
import CASES from '../../../../../tests/fixtures/authoring/shown_plot_labels.json'

describe('the label to show', () => {
  it.each(CASES.map((c) => [c.case, c]))('%s', (_n, c) => {
    const before = JSON.stringify(c.def)
    expect(shownPlotLabel(c.def, c.def.plots.find((p) => p.key === c.key))).toBe(c.shown)
    expect(shownIndicatorName(c.def, c.def.meta.name)).toBe(c.name || c.def.meta.name)
    expect(c.def.plots.filter((p) => isInternalColumn(c.def, p)).map((p) => p.key)).toEqual(c.internal || [])
    expect(JSON.stringify(c.def)).toBe(before)
  })

  it('⭐ a colour-graded RSI is named "RSI 14", and a name saved the old way follows its maths again on the next edit', () => {
    const env = (n, ops) => ({ contract: 'uct.authoring.patch/1', baseRevision: n, ops, assumptions: [] })
    const G = { gateCtx: { tf: 'D', symbol: 'AAPL' } }
    const rsi = (n) => parseFormula(`rsi(close, ${n})`).ast
    const d = applyPatch(null, env(0, [{ op: 'create', name: 'x', placement: 'pane', outputs: [{ key: 'rsi', tree: rsi(14) }] },
      { op: 'set_color_states', output: 'rsi', ramp: { from: '#F23645', to: '#089981', low: 30, high: 70 } }]), G).definition
    expect(d.meta.name).toBe('RSI 14')
    expect(isInternalColumn(d, d.plots.find((p) => p.key === 'rsi_cs'))).toBe(true)
    const old = { ...d, meta: { ...d.meta, name: 'RSI 14 · (RSI 14 minus 30) divided by 40' }, plots: d.plots.map((p) => (p.key === 'rsi_cs' ? { ...p, label: '(RSI 14 minus 30) divided by 40' } : p)),
      inputs: d.inputs.map((i) => (i.key.startsWith('rsi_cs') ? { ...i, label: i.label.replace('rsi colour rule', '(RSI 14 minus 30) divided by 40') } : i)) }
    expect(shownIndicatorName(old, old.meta.name)).toBe('RSI 14')
    const r = applyPatch(old, env(1, [{ op: 'set_output_tree', output: 'rsi', tree: rsi(21) }]), G)
    expect(r.status, JSON.stringify(r.errors)).toBe('applied')
    expect(r.definition.meta.name).toBe('RSI 21')
  })

  it('⭐ the settings, the conversation and the door all read it, and the document still rebuilds to itself', () => {
    const env = (ops) => ({ contract: 'uct.authoring.patch/1', baseRevision: 0, ops, assumptions: [] })
    const r = applyPatch(null, env([{ op: 'create', name: 'x', placement: 'pane', outputs: [{ key: 'v', tree: parseFormula('(close - sma(close, 50)) / atr(high, low, close, 14)').ast }] },
      { op: 'rename_definition', name: 'ATR Extension Gauge' }]), { gateCtx: { tf: 'D', symbol: 'AAPL' } })
    const d = r.definition
    expect(d.plots[0].label).toBe(chipName('ATR Extension Gauge'))            // stored as ever
    expect(plotTitlesOf(d).get('v')).toBe('ATR Extension Gauge')
    expect(outputNamer(d)('v')).toBe('ATR Extension Gauge')
    expect(metaOf(d).outputs.v.label).toBe('ATR Extension Gauge')
    expect(fidelityResidual(d, modelOf(d))).toEqual([])
    const again = applyPatch(d, { ...env([{ op: 'rename_definition', name: 'Rate of change, 3 months' }]), baseRevision: 1 }, { gateCtx: { tf: 'D', symbol: 'AAPL' } })
    expect(again.status, JSON.stringify(again.errors)).toBe('applied')
    expect(shownPlotLabel(again.definition, again.definition.plots[0])).toBe('Rate of change, 3 months')
  })
})
