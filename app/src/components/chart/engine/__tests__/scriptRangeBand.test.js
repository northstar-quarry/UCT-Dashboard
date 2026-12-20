// app/src/components/chart/engine/__tests__/scriptRangeBand.test.js
//
// A JavaScript indicator that declares `scale: {min: 0, max: 100}` frames that range just inside its pane, as a formula
// built here does. ⚰️ It kept the wide band, so its axis read a cut-off "120" over the top of the pane.
import { describe, it, expect } from 'vitest'
import { resolvePlacement } from '../placement'

const defOf = (kind, scale) => ({
  id: 'u_00000000aa01', schemaVersion: 2, label: 'Osc', inputs: [], compute: { kind },
  placement: { target: 'pane', ...(scale ? { scale } : {}) },
  plots: [{ key: 'v', label: 'V', style: 'line', color: '#2962FF' }],
})
const at = (def) => resolvePlacement({ instanceId: 'i', defId: def.id, inputs: {} }, def, { paneLayout: { panes: [{ key: 'i', index: 2 }] } })
const topOf = (p, max) => { const { top, bottom } = p.scaleOptions.scaleMargins; return max + (max * top) / (1 - top - bottom) }

describe('a JavaScript indicator with a declared range', () => {
  it('stops its axis at its range: too thin a band to label 120', () => {
    const p = at(defOf('script', { min: 0, max: 100 }))
    expect(p.autoscaleRange).toEqual({ min: 0, max: 100 })
    expect(topOf(p, 100)).toBeLessThan(110)
  })
  it('one with no declared range keeps the plain pane band', () => {
    const p = at(defOf('script', null))
    expect(p.autoscaleRange).toBeUndefined()
    expect(topOf(p, 100)).toBeGreaterThan(110)
  })
})
