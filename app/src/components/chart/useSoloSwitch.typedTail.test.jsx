// (2026-12-29) A single chart's typed name asks its newest candles and goes on the live stream before Enter, as a board's does
// (prefetch.tailAhead, lane 'guess'). The hook drops whatever a warm throws, so a name it forgot to import would fail in silence.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook } from '@testing-library/react'

const bars = vi.hoisted(() => ({ warmTypedSymbol: vi.fn(), prepareTypedDaily: vi.fn(), deviceWarm: vi.fn(() => Promise.resolve(true)), tailAhead: vi.fn(() => Promise.resolve(false)), typedBeside: vi.fn() }))
const device = vi.hoisted(() => ({ on: true }))
vi.mock('../../data/barStore/prefetch', () => ({ ...bars, warmTypedCandidates: vi.fn() }))
vi.mock('../../hooks/useSymbolHandoff', () => ({ default: (s) => s }))
vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../data/deviceStore/switch', () => ({ deviceStoreEnabled: () => device.on }))

import useSoloSwitch from './useSoloSwitch'

const typing = (tf = '5', shown = 'NVDA', ext = false) => renderHook(() => useSoloSwitch(shown, tf, { current: ext })).result.current.search.onTypedLocal
beforeEach(() => { device.on = true; for (const f of Object.values(bars)) f.mockClear() })

describe('the name being typed on a single chart', () => {
  it('(red first) asks on the chart\'s own timeframe and session', () => {
    typing('5', 'NVDA', true)(['AMD', 'AMDL'])
    expect(bars.tailAhead.mock.calls).toEqual([['AMD', '5', { showExtended: true, lane: 'guess' }]])
    expect(bars.deviceWarm.mock.calls[0].slice(0, 2)).toEqual(['AMD', '5'])
  })
  it('(red first) the ticker the text is most likely on its way to goes before the one it already spells', () => {
    typing()(['AAP', 'AAPL'], { ahead: 'AAPL' })
    expect(bars.tailAhead.mock.calls.map((c) => c[0])).toEqual(['AAPL'])
  })
  it('(red first, 2026-12-30) the other tickers the text may be are told right before it asks', () => {
    typing()(['BA', 'BAC', 'BABA'], { ahead: 'BAC' })
    expect(bars.typedBeside.mock.calls).toEqual([['BAC', ['BA', 'BABA']]])
    expect(bars.tailAhead.mock.calls.map((c) => c[0])).toEqual(['BAC'])
    expect(bars.typedBeside.mock.invocationCallOrder[0]).toBeLessThan(bars.tailAhead.mock.invocationCallOrder[0])
  })
  it('(red first, 2026-12-31) ...and its further completions, told for the live stream alone: nothing is read or asked of them', () => {
    typing()(['CRM', 'CRWD', 'CRBG'], { live: ['CRM', 'CRWD', 'CRBG', 'CRS', 'CRBN'] })
    expect(bars.typedBeside.mock.calls).toEqual([['CRM', ['CRWD', 'CRBG', 'CRS', 'CRBN']]])
    expect([bars.tailAhead, bars.deviceWarm].map((f) => f.mock.calls.map((c) => c[0]))).toEqual([['CRM'], ['CRM']])
  })
  it('CONTROL one letter, the chart\'s own ticker, an emptied text and a closed search: nothing', () => {
    const t = typing()
    t(['T']); t(['NVDA']); t([]); t(null)
    expect(bars.tailAhead).not.toHaveBeenCalled()
  })
  it('(red first) a browser without the device store asks them too, and reads no copy of the device', () => {
    device.on = false
    const t = typing()
    t(['AAP', 'AAPL'], { ahead: 'AAPL' }); t(['T']); t(null)
    expect(bars.tailAhead.mock.calls).toEqual([['AAPL', '5', { showExtended: false, lane: 'guess' }]])
    expect(bars.deviceWarm).not.toHaveBeenCalled()
  })
  it('a coin has every hour, whatever the chart shows', () => {
    typing()(['BTCUSD'])
    expect(bars.tailAhead.mock.calls).toEqual([['BTCUSD', '5', { showExtended: true, lane: 'guess' }]])
  })
})
