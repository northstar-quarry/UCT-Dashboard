// ⚡⚡ (2026-12-30) A single chart's timeframe buttons (a Multi-Chart cell): the mouse on them puts the symbol SHOWN on the live stream at each of
// them, in the chart's hours (prefetch `tfsAhead`). The hook drops whatever a warm throws: a name it forgot to import would fail in silence.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook } from '@testing-library/react'

const bars = vi.hoisted(() => ({ tfsAhead: vi.fn() }))
vi.mock('../../data/barStore/prefetch', () => ({ ...bars, warmTypedSymbol: vi.fn(), warmTypedCandidates: vi.fn(), prepareTypedDaily: vi.fn(), deviceWarm: vi.fn(), tailAhead: vi.fn(), typedBeside: vi.fn() }))
const shown = vi.hoisted(() => ({ sym: null }))
vi.mock('../../hooks/useSymbolHandoff', () => ({ default: (s) => shown.sym ?? s }))
vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../data/deviceStore/switch', () => ({ deviceStoreEnabled: () => false }))

import useSoloSwitch from './useSoloSwitch'

const near = (asked, ext = false) => renderHook(() => useSoloSwitch(asked, '5', { current: ext })).result.current.nearTfs
beforeEach(() => { shown.sym = null; bars.tfsAhead.mockReset() })

describe('the mouse on a single chart\'s timeframe buttons', () => {
  it('(red first) the symbol shown, every timeframe named, the chart\'s hours', () => {
    near('NVDA')(['5', '15', 'D']); near('NVDA', true)(['60'])
    expect(bars.tfsAhead.mock.calls).toEqual([['NVDA', ['5', '15', 'D'], { showExtended: false }], ['NVDA', ['60'], { showExtended: true }]])
  })
  it('the one SHOWN, while another is asked for', () => {
    shown.sym = 'AMD'
    near('NVDA')(['15'])
    expect(bars.tfsAhead.mock.calls.map((c) => c[0])).toEqual(['AMD'])
  })
  it('a coin has every hour; CONTROL a ratio and an empty chart ask nothing; a throw is nobody\'s', () => {
    near('BTCUSD')(['15'])
    expect(bars.tfsAhead.mock.calls).toEqual([['BTCUSD', ['15'], { showExtended: true }]])
    near('NVDA/AMD')(['15']); near(null)(['15'])
    expect(bars.tfsAhead).toHaveBeenCalledTimes(1)
    bars.tfsAhead.mockImplementation(() => { throw new Error('store') })
    expect(() => near('NVDA')(['15'])).not.toThrow()
  })
})
