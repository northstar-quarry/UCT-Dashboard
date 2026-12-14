// ⭐⭐ (2026-12-14, set d picture-D005) Pine's `histbase`: a histogram centred on 50 grows from 50, not from zero. Read
// by `pine.js::outputPresentation` (`pres.base`) and carried onto the plot by both lanes' projections here; the pool
// gives it to the series (`seriesOptionsForPlot` -> `base`).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { memberPaneDefinition, __forceRuntimeLaneForTests } from './memberPaneDefinition'
import { validateDefinition } from '../../engine/defSchema'
import { seriesOptionsForPlot } from '../../engine/pool'
import { resetRuntimeSessions, resetRuntimeLedgers } from '../../engine/runtime/runtimeColumns.js'
import { __ignoreHeldWithholdsForTests } from '../../engine/heldWithholds'

beforeEach(() => {
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
  resetRuntimeSessions(); resetRuntimeLedgers(); __ignoreHeldWithholdsForTests()
})
afterEach(() => { vi.unstubAllEnvs(); __forceRuntimeLaneForTests(false) })

const src = (extra) => ['//@version=5', "indicator('Centred')", 'r = ta.rsi(close, 14)',
  `plot(r, 'h', color = color.blue, style = plot.style_histogram${extra})`, ''].join('\n')
const histOf = (extra, runtime) => {
  __forceRuntimeLaneForTests(runtime)
  const r = memberPaneDefinition({ source: src(extra), id: 'u_histbase0001', name: 'Centred' })
  expect(r.ok, r.reason || '').toBe(true)
  const plot = r.definition.plots.find((p) => p.style === 'histogram')
  return { plot, def: r.definition }
}

describe('a Pine histogram grows from its histbase', () => {
  for (const runtime of [true, false]) {
    it(`THE CASE (${runtime ? 'runtime' : 'formula'} lane): histbase = 50 reaches the series`, () => {
      const { plot, def } = histOf(', histbase = 50', runtime)
      expect(plot.base).toBe(50)
      expect(seriesOptionsForPlot(plot, {}).base).toBe(50)
      expect(validateDefinition(def).errors || []).toEqual([])
    })
    it(`CONTROL (${runtime ? 'runtime' : 'formula'} lane): no histbase grows from zero`, () => {
      const { plot } = histOf('', runtime)
      expect(plot.base).toBeUndefined()
      expect(seriesOptionsForPlot(plot, {}).base).toBe(0)
    })
  }
})
