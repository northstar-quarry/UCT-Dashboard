// (step 5.2, the will-change A/B) doubleBuffer.layerPromoteOn: on only with `uct.layerPromote` = '1', never without the
// double buffer (so never on the touch tier); read once per page load
import { describe, it, expect, afterEach } from 'vitest'
import { layerPromoteOn, __setLayerPromoteForTests, __setDoubleBufferForTests, LAYER_PROMOTE_KEY } from './doubleBuffer'

afterEach(() => { localStorage.removeItem(LAYER_PROMOTE_KEY); __setLayerPromoteForTests(null); __setDoubleBufferForTests(null) })

describe('layerPromoteOn', () => {
  it('off by default; on with the flag; never without the double buffer', () => {
    __setDoubleBufferForTests(true)
    expect(layerPromoteOn()).toBe(false)
    __setLayerPromoteForTests(null)
    localStorage.setItem(LAYER_PROMOTE_KEY, '1')
    expect(layerPromoteOn()).toBe(true)
    __setLayerPromoteForTests(null)
    __setDoubleBufferForTests(false)
    expect(layerPromoteOn(), 'the touch tier (no double buffer) promoted its layers').toBe(false)
  })
  it('read once per page load', () => {
    __setDoubleBufferForTests(true)
    expect(layerPromoteOn()).toBe(false)
    localStorage.setItem(LAYER_PROMOTE_KEY, '1')
    expect(layerPromoteOn()).toBe(false)
  })
})
