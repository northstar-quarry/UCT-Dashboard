// @vitest-environment node
// THE BAR STORE'S QUESTION "IS THIS SYMBOL PROVED ABSENT?" (2026-12-06, source.absent). Synthetic symbols only.
// Synchronous, and false on any doubt:
//   SO1 true only when the page's client says exactly true, for a timeframe the device serves
//   SO2 no client yet: false, and the client is started (as a peek does)
//   SO3 a client without the read (an older one), one that throws, a timeframe the device does not serve: false
import { describe, it, expect, vi } from 'vitest'
import { createDeviceSource } from './source'

const sourceOf = (client, load = vi.fn()) => ({ src: createDeviceSource({ load, current: () => client }), load })

describe('source.absent', () => {
  it('SO1 true only on the client\'s own true, for a timeframe the device serves', () => {
    const isAbsent = vi.fn((s, tf) => s === 'NOBARS' && tf === '5')
    const { src } = sourceOf({ isAbsent })
    expect(src.absent('NOBARS', '5')).toBe(true)
    expect(src.absent('NOBARS', 5)).toBe(true)
    expect(isAbsent).toHaveBeenLastCalledWith('NOBARS', '5')
    expect(src.absent('AAA', '5')).toBe(false)
    for (const say of [1, 'yes', {}, null, undefined]) expect(sourceOf({ isAbsent: () => say }).src.absent('NOBARS', '5'), String(say)).toBe(false)
  })

  it('SO2 no client yet: false, and the client is started', () => {
    const { src, load } = sourceOf(null)
    expect(src.absent('NOBARS', '5')).toBe(false)
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('SO3 a client without the read, one that throws, a timeframe the device does not serve, no symbol: false', () => {
    expect(sourceOf({}).src.absent('NOBARS', '5')).toBe(false)
    expect(sourceOf({ isAbsent: () => { throw new Error('boom') } }).src.absent('NOBARS', '5')).toBe(false)
    const isAbsent = vi.fn(() => true)
    const { src, load } = sourceOf({ isAbsent })
    expect(src.absent('NOBARS', '60e')).toBe(false)
    expect(src.absent('NOBARS', '2')).toBe(false)
    expect(src.absent('', '5')).toBe(false)
    expect(src.absent(null, '5')).toBe(false)
    expect(isAbsent).not.toHaveBeenCalled()
    expect(load).not.toHaveBeenCalled()
    expect(src.absent('NOBARS', '5'), 'CONTROL').toBe(true)
  })
})
