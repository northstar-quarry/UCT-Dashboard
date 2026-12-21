// ⭐⭐ (2026-12-16, graders across three rounds: "the count reads 3.00", "volume reads 41330000.00") HOW AN OUTPUT'S NUMBER IS
// SHOWN. An output declares `decimals` (a count is 0) or `format: 'volume' | 'percent'`; it travels sandbox -> plot ->
// the legend chip and the axis. A member's own choice in the settings still wins (`presentation.js`).
import { describe, it, expect, beforeAll } from 'vitest'
import fs from 'fs'
import path from 'path'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { validateDefinition } from './defSchema'
import { PLOT_PRECISION_CHOICES } from './presentation'
import { chipValueText } from './readout'
import { seriesOptionsForPlot } from './pool'
import './jsLane/install.js'

const ROOT = path.resolve(globalThis.process.cwd(), '..')
const BARS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/js_drawings_parity.json'), 'utf8')).bars
let Q
beforeAll(async () => { Q = await loadSandbox() })

const src = (extra) => `indicator({ pane: 'own', outputs: { n: { type: 'line'${extra} } }, compute(bar) { return { n: 3.25 } } })`
const plotOf = (extra) => {
  const r = runScript(Q, src(extra), { bars: BARS })
  const def = definitionFromScript({ source: src(extra) }, r.meta, { id: 'u_jsshown00001' })
  return { meta: r.meta.outputs.n, plot: def.plots.find((p) => p.key === 'n'), def }
}

describe('a JavaScript output says how its number is shown', () => {
  it('THE CASE: decimals 0 reaches the chip and the axis, and the definition validates', () => {
    const { meta, plot, def } = plotOf(', decimals: 0')
    expect(meta.decimals).toBe(0)
    expect(plot.legend).toEqual({ decimals: 0 })
    expect(plot.precision).toBe(0)
    expect(validateDefinition(def).errors || []).toEqual([])
    expect(chipValueText({ value: 3, decimals: plot.legend.decimals })).toBe('3')
  })

  it('a volume and a percent ride the chip', () => {
    const v = plotOf(", format: 'volume'")
    expect(v.plot.legend).toEqual({ compact: true })
    expect(v.plot.valueFormat).toBe('volume')
    expect(seriesOptionsForPlot(v.plot, {}).priceFormat.type).not.toBe(seriesOptionsForPlot(plotOf('').plot, {}).priceFormat?.type ?? 'price')
    expect(validateDefinition(v.def).errors || []).toEqual([])
    expect(chipValueText({ value: 41330000, decimals: 2, compact: true })).toBe('41.3M')
    const p = plotOf(", format: 'percent', decimals: 1")
    expect(p.plot.legend).toEqual({ decimals: 1, percent: true })
    expect(validateDefinition(p.def).errors || []).toEqual([])
  })

  it('CONTROL: none declared, or one the chart does not offer, is the plot as it was', () => {
    for (const extra of ['', ', decimals: 2.5', ', decimals: -1', ', decimals: 7', ", format: 'money'", ", decimals: '0'"]) {
      const { plot } = plotOf(extra)
      expect(plot.legend).toBeUndefined()
      expect(plot.precision).toBeUndefined()
    }
  })

  it('the decimals offered are the settings panel\'s own', () => {
    for (const d of PLOT_PRECISION_CHOICES) expect(plotOf(`, decimals: ${d}`).plot.precision).toBe(d)
    for (const d of [7, 9]) expect(plotOf(`, decimals: ${d}`).plot.precision).toBeUndefined()
  })
})

// ⭐ (2026-12-20, set M M005 x2, relative_strength-D003) an output LABELLED as a percent reads as one when no format is given
describe('an output labelled as a percent reads as one', () => {
  it.each(["% from 50 SMA", 'Percent from high', 'Daily change pct', 'RS %'])('%s', (label) => {
    const { plot, def } = plotOf(`, label: '${label}'`)
    expect(plot.legend.percent).toBe(true)
    expect(plot.valueFormat).toBe('percent')
    expect(validateDefinition(def).errors || []).toEqual([])
  })
  it('CONTROL: a named indicator with a % sign, a plain label, and a format the script chose stay as they are', () => {
    for (const label of ['%B', 'Stoch %K', 'Williams %R', 'RSI']) expect(plotOf(`, label: '${label}'`).plot.valueFormat).toBeUndefined()
    expect(plotOf(", label: 'Volume %', format: 'volume'").plot.valueFormat).toBe('volume')
  })
})
