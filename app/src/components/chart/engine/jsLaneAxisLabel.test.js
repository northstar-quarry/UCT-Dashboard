// ⭐⭐ (2026-12-19, plan T3: the owner's ATR% cloud vs Deepvue) A LINE'S VALUE TAG ON THE PRICE AXIS. Deepvue draws each
// line's current value on the axis (`showPriceAxisLabel`); our JavaScript lane had no way to say it, so a port dropped
// it. `axisLabel` (and Deepvue's own name) travels sandbox -> plot -> series options as `lastValueVisible`.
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

const src = (field, type = 'line') => `indicator({ pane: 'price', outputs: { u: { type: '${type}', color: '#2962ff'${
  field ? `, ${field}` : ''} } }, compute(bar) { return { u: bar.close * 1.1 } } })`
const run = (field, type) => {
  const s = src(field, type)
  const r = runScript(Q, s, { bars: BARS })
  const def = definitionFromScript({ source: s }, r.meta, { id: 'u_jsaxis00001' })
  const plot = def.plots.find((p) => p.key === 'u')
  return { meta: r.meta.outputs.u, plot, def, options: seriesOptionsForPlot(plot, {}) }
}

describe('a JavaScript line shows its value on the price axis when it says so', () => {
  it('⭐⭐ THE CASE: axisLabel true reaches the series as its value tag', () => {
    const { meta, plot, def, options } = run('axisLabel: true')
    expect(meta.axisLabel).toBe(true)
    expect(plot.lastValueVisible).toBe(true)
    expect(options.lastValueVisible).toBe(true)
    expect(validateDefinition(def).errors || []).toEqual([])
  })

  it('Deepvue\'s own name, showPriceAxisLabel, is read the same, and false hides the tag', () => {
    expect(run('showPriceAxisLabel: true').options.lastValueVisible).toBe(true)
    expect(run('axisLabel: false').options.lastValueVisible).toBe(false)
    expect(run('axisLabel: true', 'histogram').options.lastValueVisible).toBe(true)
  })

  it('⛔ CONTROL: unsaid, or not a true/false, leaves the chart\'s own rule (no tag on a price-pane guest)', () => {
    for (const f of [null, "axisLabel: 'yes'"]) {
      const { meta, plot, options } = run(f)
      expect(meta.axisLabel).toBeUndefined()
      expect(plot.lastValueVisible).toBeUndefined()
      expect(options.lastValueVisible).toBe(false)
    }
  })

  it('⭐ (2026-12-30) a percent that is only read beside the name does not put % on the axis of what is drawn', () => {
    const axis = (type, more) => seriesOptionsForPlot(run(`format: 'percent', legend: true${more || ''}`, type).plot, {}).priceFormat
    expect(axis('value').type).toBe('price')
    expect(axis('line').formatter(12)).toBe('12.00%')                       // CONTROL: a drawn percent's axis is a percent
    expect(run("format: 'percent', legend: true", 'value').plot.legend.percent).toBe(true)
  })

  it('THE RULE is taught in the contract', () => {
    expect(CONTRACT).toMatch(/`axisLabel: true`[^\n]*showPriceAxisLabel/)
  })
})
