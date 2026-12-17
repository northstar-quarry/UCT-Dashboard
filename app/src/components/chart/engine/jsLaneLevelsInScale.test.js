// ⭐⭐ (2026-12-16, capability K029) "Z-score in a pane with lines at plus and minus 2": on a stretch where the z-score
// stayed inside 1, the two lines were off the pane. A chart price line takes no part in the library's autoscale, and
// only a Pine script's levels (keys 'hline<n>') widened the pane's range. A JavaScript indicator's levels do too, in a
// pane of its own, and never on the price pane.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { planBindings } from './pool'
import { pineLevelsRange, withLevelsInAutoscale } from './hlineLevels'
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
    expect(z.plot.autoscaleInclude).toEqual({ min: -2, max: 2 })
  })
  it('⛔ CONTROL: on the price pane no level widens the candles\' scale', () => {
    const bind = planned(SRC('price'), 'u_jslv00002')
    expect(bind.map((b) => b.plot.key)).toContain('z')        // (never a pass over an empty plan)
    for (const b of bind) expect(b.plot.autoscaleInclude, b.plot.key).toBeUndefined()
  })
  it('⛔ CONTROL: a pane with no level is framed by its line alone', () => {
    const src = SRC('own').replace(/, up: \{[^}]*\},\s*dn: \{[^}]*\}/, '')
    expect(planned(src, 'u_jslv00003').find((b) => b.plot.key === 'z').plot.autoscaleInclude).toBeUndefined()
  })
  it('the range helper holds only Pine levels unless told every level counts', () => {
    const guides = [{ key: 'up', levels: [2] }, { key: 'dn', levels: [-2] }, { key: 'hline1', levels: [70] }]
    expect(pineLevelsRange(guides)).toEqual({ min: 70, max: 70 })
    expect(pineLevelsRange(guides, true)).toEqual({ min: -2, max: 70 })
    const plot = { key: 'z', autoscaleInclude: { min: -1, max: 90 } }
    expect(withLevelsInAutoscale(plot, guides, true).autoscaleInclude).toEqual({ min: -2, max: 90 })
    expect(withLevelsInAutoscale(plot, [], true)).toBe(plot)
  })
})
