// app/src/components/chart/engine/binder.smallValues.test.js
//
// (2027-01-01) AN INDICATOR WHOSE VALUES ARE TINY SAYS THEM, through the real path: a member's formula, installed, drawn by the
// binder, read by the legend. The axis and the legend must use the same decimals, and a second pane beside it must not change.
import { describe, it, expect } from 'vitest'
import { createBinder } from './binder'
import { createFakeChart, makeBars } from './__tests__/fakeChart'
import { resolvePlacement } from './placement'
import { computePaneLayout, SEPARATOR_PX } from './paneLayout'
import { legendChips } from './readout'
import { parseFormula } from './ast/parse'
import { applyPatch } from '../builder/authoring'
import * as registry from './nativeRegistry'

const bars = makeBars(60)
let count = 0
function drawn(formula, style = null) {
  const ast = parseFormula(formula); expect(ast.ok, ast.error).toBe(true)
  const made = applyPatch(null, { contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [],
    ops: [{ op: 'create', name: 'Mine', placement: 'pane', outputs: [{ key: 'v', tree: ast.ast }] }] }, { gateCtx: { tf: 'D', symbol: 'AAPL' } })
  expect(made.status, JSON.stringify(made.errors)).toBe('applied')
  const put = registry.installUserDefinitions([{ ...made.definition, id: `u_0123456789a${(count += 1)}`, version: 1,
    plots: made.definition.plots.map((p) => (style && p.key === 'v' ? { ...p, style } : p)) }])
  const def = put.installed[0]; expect(def, JSON.stringify(put)).toBeTruthy()
  try {
    const instances = [{ instanceId: 'i', defId: def.id, inputs: {}, hidden: false }]
    const fake = createFakeChart()
    const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
    binder.sync({ enabled: true, registry, instances, bars, adjustTime: (t) => t, resolvePlacement, paneMargins: {},
      paneLayout: computePaneLayout(instances, { chartHeight: 600, hasVolumeBand: false, separatorPx: SEPARATOR_PX, registry }),
      volOverlaySet: new Set(), volSeparatePane: false, VOL_PANE_INDEX: 1, plan: { fresh: true },
      applyData: (series, data) => { if (series && data) series.setData(data) } })
    const [first] = binder.bindings()
    expect(first, 'nothing was drawn: vacuous').toBeTruthy()
    const chip = legendChips(binder.bindings(), new Map(), registry.getDefinition, instances)[0]
    return { axis: first.series.options().priceFormat.precision, text: chip.text, last: first.lastValue, label: chip.label, tag: first.series.options().lastValueVisible }
  } finally { registry.uninstallUserDefinition(def.id) }
}

describe('a tiny value is said, on the axis and in the legend alike', () => {
  it('SV1 the legend prints the value with the decimals of its axis, never 0.00', () => {
    const { axis, text, last } = drawn('(high - low) / 100000')
    expect(Math.abs(last)).toBeGreaterThan(0); expect(Math.abs(last)).toBeLessThan(0.005)
    expect(axis).toBeGreaterThan(4)
    expect(text.endsWith(` ${last.toFixed(axis)}`), text).toBe(true)
  })
  it('SV2 CONTROL an ordinary value keeps two decimals on both', () => {
    const { axis, text, last } = drawn('high - low')
    expect(axis).toBe(2); expect(text.endsWith(` ${last.toFixed(2)}`), text).toBe(true)
  })
})

describe('a row of dots on one level says its colour, not a number', () => {
  it('RD1 no value in the legend and no tag on the axis', () => {
    const { text, label, tag } = drawn('close * 0', 'markers')
    expect(text).toBe(label); expect(tag).toBe(false)
  })
  it('RD2 CONTROL dots that move with the chart, and a line on one level, keep both', () => {
    for (const d of [drawn('close', 'markers'), drawn('close * 0')]) { expect(d.text).not.toBe(d.label); expect(d.tag).toBe(true) }
  })
})
