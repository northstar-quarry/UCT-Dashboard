// @vitest-environment node
// (2026-12-30, ./aheadMemory) THE TYPED TEXT'S COMPLETIONS THROUGH THE PAGE'S SOURCE.
//   SA1 each timeframe as `peek` will ask it: an intraday or extended-hours copy as it is, a pack's W / M with the daily copy it is
//       joined with (asked once), a timeframe the device does not serve not at all
//   SA2 a client not loaded yet, or one without the call, reads nothing (and is not started)
import { describe, it, expect, vi } from 'vitest'
import { createDeviceSource } from './source'
import { ethSlot } from './tfs'

const make = (client, o = {}) => { const load = vi.fn(async () => client); return { load, src: createDeviceSource({ load, current: () => client, tfs: new Set(['1', '5', '60', 'D', 'W']), packTfs: new Set(['W']), ...o }) } }

describe('SA source.readAhead', () => {
  it('SA1 the copies a peek will ask for', () => {
    const client = { readAhead: vi.fn(), endAhead: vi.fn() }
    const { src } = make(client)
    const syms = ['NVDA', 'NVO'], eth = ethSlot('60')
    expect(typeof eth, 'NON-VACUITY').toBe('string')
    src.readAhead([{ syms, tf: '5' }, { syms, tf: eth }, { syms: ['NVDA'], tf: 'W' }, { syms, tf: 'D' }, { syms, tf: '3' }])
    expect(client.readAhead.mock.calls).toEqual([[[{ tf: '5', syms }, { tf: eth, syms }, { tf: 'W', syms: ['NVDA'] }, { tf: 'D', syms }]]])
    src.readAhead([{ syms, tf: 'W' }])
    expect(client.readAhead.mock.calls[1], 'a weekly chart alone: its daily copy too').toEqual([[{ tf: 'W', syms }, { tf: 'D', syms }]])
    src.endAhead({ chosen: true })
    expect(client.endAhead).toHaveBeenCalledWith({ chosen: true })
  })
  it('SA2 no client, an older client: nothing asked, nothing started', () => {
    const none = make(null)
    none.src.readAhead([{ syms: ['NVDA'], tf: '5' }]); none.src.endAhead()
    expect(none.load).not.toHaveBeenCalled()
    const old = make({ getBars: vi.fn() })
    expect(() => { old.src.readAhead([{ syms: ['NVDA'], tf: '5' }]); old.src.endAhead() }).not.toThrow()
  })
})
