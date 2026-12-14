// ⭐⭐ (2026-12-14, set d picture-D005) A HISTOGRAM CENTRED ON 50 (declared `base: 50`, returning 50 + h) grew up from zero
// as a solid block: the JS lane had no base, and `presentation.histogramBaseline` was called by nothing, so no histogram
// on the chart ever grew from anything but zero. The base travels sandbox -> plot -> series options.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { validateDefinition } from './defSchema'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { seriesOptionsForPlot } from './pool'
import './jsLane/install.js'

const ROOT = path.resolve(globalThis.process.cwd(), '..')
const BARS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/js_drawings_parity.json'), 'utf8')).bars
const CONTRACT = fs.readFileSync(path.join(ROOT, 'api/data/script_lane_contract.md'), 'utf8')
let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

const src = (base) => `indicator({ pane: 'own', outputs: { h: { type: 'histogram', color: '#2962ff'${
  base === undefined ? '' : `, base: ${JSON.stringify(base)}`} } }, compute(bar) { return { h: 50 + (bar.close - bar.open) } } })`
const histOf = (base) => {
  const r = runScript(Q, src(base), { bars: BARS })
  const def = definitionFromScript({ source: src(base) }, r.meta, { id: 'u_jshbase0001' })
  const plot = def.plots.find((p) => p.key === 'h')
  return { meta: r.meta.outputs.h, plot, def, options: seriesOptionsForPlot(plot, {}) }
}

describe('a JavaScript histogram grows from the base it declares', () => {
  it('THE CASE: base 50 reaches the series as the bars\' base', () => {
    const { meta, plot, def, options } = histOf(50)
    expect(meta.base).toBe(50)
    expect(plot.base).toBe(50)
    expect(options.base).toBe(50)
    expect(validateDefinition(def).errors || []).toEqual([])
  })

  it('CONTROL: no base, or one that is not a number, grows from zero, and zero is set on every bind', () => {
    for (const b of [undefined, 'fifty', null]) {
      const { meta, options } = histOf(b)
      expect(meta.base).toBeUndefined()
      expect(options.base).toBe(0)
    }
  })

  it('THE RULE is taught in the contract', () => {
    expect(CONTRACT).toMatch(/histogram[^\n]*`base: 50`/)
  })
})
