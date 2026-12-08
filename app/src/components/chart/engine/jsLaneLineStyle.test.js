// ⭐⭐ (2026-12-07, visual plan step 3) A JAVASCRIPT LINE IS DRAWN IN THE STYLE AND WIDTH IT DECLARES. `style: 'dashed'`
// was copied nowhere (the line was solid, and the honesty list said so); a level (`hline`) took LWC's own dashed default
// whatever it asked for. Now the sandbox's meta carries `lineStyle` / `width`, the plot row carries them, and the binder
// hands LWC the very enum member the render rail's `series.dashed` / `series.dotted` goldens draw.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import { LineStyle } from 'lightweight-charts'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { validateDefinition } from './defSchema'
import { lineStyleValue } from './pool'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import './jsLane/install.js'

const ROOT = path.resolve(globalThis.process.cwd(), '..')
const BARS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/js_drawings_parity.json'), 'utf8')).bars
let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

const src = (outs) => `indicator({ pane: 'own', outputs: { ${outs} }, compute(bar) { return { r: bar.high - bar.low, h: bar.close } } })`
const defOf = (outs) => {
  const s = src(outs)
  const r = runScript(Q, s, { bars: BARS })
  return { meta: r.meta.outputs, def: definitionFromScript({ source: s }, r.meta, { id: 'u_jsstyle0001' }) }
}
const plot = (def, key) => def.plots.find((p) => p.key === key)

describe('a JavaScript line draws its declared style and width', () => {
  it('THE CASE: dashed, width 3, through the sandbox, the plot, the stored definition and the LWC enum', () => {
    const { meta, def } = defOf("r: { type: 'line', style: 'dashed', width: 3 }")
    expect(meta.r.lineStyle).toBe('dashed')
    expect(meta.r.width).toBe(3)
    expect(plot(def, 'r')).toMatchObject({ style: 'line', lineStyle: 'dashed', width: 3 })
    expect(lineStyleValue(plot(def, 'r').lineStyle, LineStyle)).toBe(LineStyle.Dashed)
    expect(validateDefinition(def).errors || []).toEqual([])
  })

  it('dotted is LWC Dotted', () => {
    const { def } = defOf("r: { type: 'line', style: 'dotted' }")
    expect(lineStyleValue(plot(def, 'r').lineStyle, LineStyle)).toBe(LineStyle.Dotted)
  })

  it('a level (hline) takes its declared style, solid included; with none it keeps the chart guide', () => {
    const solid = defOf("r: {}, g: { type: 'hline', price: 1, style: 'solid' }")
    expect(plot(solid.def, 'g').lineStyle).toBe('solid')
    expect(defOf("r: {}, g: { type: 'hline', price: 1, style: 'dotted' }").def.plots.find((p) => p.key === 'g').lineStyle).toBe('dotted')
    expect('lineStyle' in plot(defOf("r: {}, g: { type: 'hline', price: 1 }").def, 'g')).toBe(false)
  })

  it('CONTROL: no style, solid, or a style the chart does not draw stays a plain solid line, width 2', () => {
    for (const outs of ["r: { type: 'line' }", "r: { type: 'line', style: 'solid' }", "r: { type: 'line', style: 'wavy' }"]) {
      const p = plot(defOf(outs).def, 'r')
      expect('lineStyle' in p).toBe(false)
      expect(p.width).toBe(2)
    }
    expect(plot(defOf("r: { type: 'line', width: 99 }").def, 'r').width).toBe(2)
  })
})

describe('a JavaScript area and step draw as the formula lane draws them', () => {
  it('area is an area plot, step a stepline that keeps its dash style and width', () => {
    const { def } = defOf("r: { type: 'area', color: '#2962ff' }, h: { type: 'step', style: 'dotted', width: 3 }")
    expect(plot(def, 'r')).toMatchObject({ style: 'area' })
    expect(plot(def, 'h')).toMatchObject({ style: 'stepline', lineStyle: 'dotted', width: 3 })
    expect(validateDefinition(def).errors || []).toEqual([])
  })

  it('an area or a step can be a fill edge', () => {
    const { def } = defOf("r: { type: 'area' }, h: { type: 'step' }, band: { type: 'fill', between: ['r', 'h'], color: '#26a69a33' }")
    expect(def.plots.find((p) => p.fill)).toBeTruthy()
  })
})
