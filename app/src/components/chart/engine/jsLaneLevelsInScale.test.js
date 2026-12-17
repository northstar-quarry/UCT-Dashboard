// ⭐⭐ (2026-12-16, capability K029) "Z-score in a pane with lines at plus and minus 2": on a stretch where the z-score
// stayed inside 1, the two lines were off the pane. A chart price line takes no part in the library's autoscale, and
// only a Pine script's levels (keys 'hline<n>') widened the pane's range. A JavaScript indicator's levels do too, in a
// pane of its own, and never on the price pane.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { planBindings, nearLevelsProvider, seriesOptionsForPlot } from './pool'
import { pineLevelsRange, withLevelsInAutoscale, LEVEL_REACH } from './hlineLevels'
import './jsLane/install.js'

const BARS = Array.from({ length: 60 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100, h: 101, l: 99, c: 100 + Math.sin(i / 5), v: 1000 }))
let Q
beforeAll(async () => { Q = await loadSandbox() })

const SRC = (pane, extra = '') => `indicator({ name: 'Z', pane: '${pane}', inputs: { band: { type: 'float', default: 2, label: 'Band' } },
  outputs: { z: { type: 'line', color: '#2962ff' }, up: { type: 'hline', price: 2, color: '#787b86' },
    dn: { type: 'hline', price: -2, color: '#787b86' }${extra} },
  compute(bar) { return { z: (bar.close - 100) / 4 } } })`
const planned = (src, id, inputs = {}) => {
  const r = runScript(Q, src, { bars: BARS })
  const def = definitionFromScript({ source: src }, r.meta, { id })
  const reg = { getDefinition: (k) => (k === def.id ? def : null) }
  return planBindings([{ instanceId: `i:${id}`, defId: def.id, inputs }], reg, null, {}).bind
}

describe('a script indicator\'s levels are inside its pane', () => {
  it('⭐ THE CASE: the line\'s scale is told to hold -2 and 2, whatever the line itself reaches', () => {
    const bind = planned(SRC('own'), 'u_jslv00001')
    const z = bind.find((b) => b.plot.key === 'z')
    expect(z.plot.autoscaleNear).toEqual({ levels: [2, -2], reach: LEVEL_REACH })
    expect(z.plot.autoscaleInclude).toBeUndefined()
  })
  it('⛔ CONTROL: on the price pane no level widens the candles\' scale', () => {
    const bind = planned(SRC('price'), 'u_jslv00002')
    expect(bind.map((b) => b.plot.key)).toContain('z')        // (never a pass over an empty plan)
    for (const b of bind) { expect(b.plot.autoscaleInclude, b.plot.key).toBeUndefined(); expect(b.plot.autoscaleNear, b.plot.key).toBeUndefined() }
  })
  it('⛔ CONTROL: a pane with no level is framed by its line alone', () => {
    const src = SRC('own').replace(/, up: \{[^}]*\},\s*dn: \{[^}]*\}/, '')
    const z = planned(src, 'u_jslv00003').find((b) => b.plot.key === 'z').plot
    expect([z.autoscaleInclude, z.autoscaleNear]).toEqual([undefined, undefined])
  })
  it('the range helper holds only Pine levels unless told every level counts', () => {
    const guides = [{ key: 'up', levels: [2] }, { key: 'dn', levels: [-2] }, { key: 'hline1', levels: [70] }]
    expect(pineLevelsRange(guides)).toEqual({ min: 70, max: 70 })
    expect(pineLevelsRange(guides, true)).toEqual({ min: -2, max: 70 })
    const plot = { key: 'z', autoscaleInclude: { min: -1, max: 90 } }
    // every level of a JavaScript indicator: held while NEAR the line (`autoscaleNear`); the plot's own include is kept
    const every = withLevelsInAutoscale(plot, guides, true)
    expect(every.autoscaleNear).toEqual({ levels: [2, -2, 70], reach: LEVEL_REACH })
    expect(every.autoscaleInclude).toEqual({ min: -1, max: 90 })
    expect(withLevelsInAutoscale(plot, [], true)).toBe(plot)
    // a Pine document's levels keep TradingView's rule: always in the scale
    expect(withLevelsInAutoscale(plot, guides).autoscaleInclude).toEqual({ min: -1, max: 90 })
  })
})

// ⭐⭐ (2026-12-17, dev asks K002, K003, K007, K031) a level far from the line does not flatten it
describe('a level frames the pane only while it is near the line', () => {
  const view = (lo, hi) => () => ({ priceRange: { minValue: lo, maxValue: hi }, margins: { above: 1, below: 1 } })
  it('⭐⭐ THE CASE: a starting-equity level at 100 under a curve at 1,100 to 1,233 widens nothing', () => {
    expect(nearLevelsProvider([100], LEVEL_REACH)(view(1100, 1233)).priceRange).toEqual({ minValue: 1100, maxValue: 1233 })
  })
  it('a z-score inside 1 still shows its plus and minus 2, and an RSI at 40 to 60 its 70 and 30', () => {
    expect(nearLevelsProvider([2, -2], LEVEL_REACH)(view(-0.8, 0.9)).priceRange).toEqual({ minValue: -2, maxValue: 2 })
    expect(nearLevelsProvider([70, 30], LEVEL_REACH)(view(40, 60))).toEqual({ priceRange: { minValue: 30, maxValue: 70 }, margins: { above: 1, below: 1 } })
  })
  it('each level is judged alone: the near one is held and the far one is not', () => {
    expect(nearLevelsProvider([100, 1050], LEVEL_REACH)(view(1100, 1233)).priceRange).toEqual({ minValue: 1050, maxValue: 1233 })
  })
  it('a flat line, and a series with nothing in view', () => {
    expect(nearLevelsProvider([52, 500], LEVEL_REACH)(view(50, 50)).priceRange).toEqual({ minValue: 50, maxValue: 52 })
    expect(nearLevelsProvider([2], LEVEL_REACH)(() => null)).toBeNull()
  })
  it('the planned line of a script in its own pane answers with it', () => {
    const z = planned(SRC('own'), 'u_jslv00009').find((b) => b.plot.key === 'z').plot
    const o = seriesOptionsForPlot(z, {})
    expect(o.autoscaleInfoProvider(view(1000, 1100)).priceRange).toEqual({ minValue: 1000, maxValue: 1100 })
    expect(o.autoscaleInfoProvider(view(-1.2, 1.1)).priceRange).toEqual({ minValue: -2, maxValue: 2 })
  })
})
