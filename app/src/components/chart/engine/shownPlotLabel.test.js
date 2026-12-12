// ⭐⭐ (2026-12-12, fix lane U) A CUT NAME IS NEVER SHOWN, for saved indicators too, and the stored document is untouched.
import { describe, it, expect } from 'vitest'
import { shownPlotLabel, chipName } from './labelText'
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
    expect(JSON.stringify(c.def)).toBe(before)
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
