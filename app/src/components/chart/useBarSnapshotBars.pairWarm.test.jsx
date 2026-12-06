// (2026-12-05) A CRYPTO PAIR IS WARMED ON EVERY TIMEFRAME, LIKE A STOCK. A pair rides `breadthSeries` (ChartPane: no
// today-seed, server-paced live cadence) but, unlike a breadth series, it has real 1/5/15/30/60 bars: the background
// warm limited it to D/W/M, so a member's first press of an intraday timeframe found nothing held and paid a round trip.
// `roundTheClock` (a pair) now gets the stock order; a breadth series keeps D/W/M.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

const prefetchCalls = []
vi.mock('../../data/barStore/prefetch', async (orig) => {
  const real = await orig()
  return { ...real, prefetch: (keys, opts) => { prefetchCalls.push({ keys, opts }); return Promise.resolve() } }
})

const { useBarSnapshotBars } = await import('./useBarSnapshotBars')
const { _resetBarStoreForTests } = await import('../../data/barStore/index')
const { parseKey } = await import('../../data/barStore/types')
const { memClear } = await import('../../utils/barsMemCache')

beforeEach(() => {
  prefetchCalls.length = 0
  _resetBarStoreForTests()
  memClear()
  vi.useFakeTimers()
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
})
afterEach(() => { vi.useRealTimers() })

function params(over = {}) {
  const ref = (v = null) => ({ current: v })
  return {
    sym: 'BTCUSD', resolvedTf: 'D', _barsTf: 'D', _econId: null, showExtended: false, isIntraday: false,
    breadthSeries: true, roundTheClock: false, replayCutoff: null, compareSymbol: null, backgroundWarm: true, deepWarm: false,
    barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '', instFetcher: vi.fn(),
    _pinnedFull: false, _overlayActive: false, barCount: 600,
    axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(),
    activeTfRef: ref('D'), _onScreenSrcRef: ref(), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
    _developingBarISO: () => null, _effLivePrice: () => null,
    _intradayDeepBackfillEnabled: () => true, _intradaySmoothSwitchEnabled: () => false,
    ...over,
  }
}

async function warmedTfs(over) {
  renderHook((p) => useBarSnapshotBars(p), { initialProps: params(over) })
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  const warm = prefetchCalls.filter((c) => c.opts?.warm && c.opts?.priority === 'background')
  return [...new Set(warm.flatMap((c) => c.keys).map((k) => parseKey(k)?.tf))]
}

describe('the background warm of a pair', () => {
  it('a crypto pair on D warms every intraday timeframe a member flips to, and W/M', async () => {
    const tfs = await warmedTfs({ roundTheClock: true })
    for (const tf of ['5', '60', '30', '15', 'W', 'M', '1']) expect(tfs, `warms ${tf}`).toContain(tf)
    expect(tfs).not.toContain('D')                                    // the shown timeframe is not warmed again
  })

  it('CONTROL: a breadth series (not a pair) keeps the D/W/M warm', async () => {
    const tfs = await warmedTfs({ sym: 'UCTX', roundTheClock: false })
    expect(tfs.sort()).toEqual(['M', 'W'])
  })
})
