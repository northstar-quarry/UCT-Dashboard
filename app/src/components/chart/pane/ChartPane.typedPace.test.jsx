// ⭐⭐ (2026-12-14, the slow-PC typed sweeps at ~4x CPU: ../typedPace) THE PANE'S TYPED NAME WAITS FOR THE TEXT TO OUTLAST A SLOW
// TYPIST'S GAP ON A BUSY PAGE. The typed warm of a prefix that IS a ticker (GL on the way to GLD) landed between two keys and
// named the prefix at once (publishTypedNext: the hidden layers' urgent re-target, a chart draw per linked chart in front of
// the next key and of Enter). Now, paced, its name waits until the text has held the stretched gate, and a newer text in
// between names only itself. CONTROL: on a quiet page the warm names at once, exactly as before.
import { render, cleanup, act } from '@testing-library/react'
import { vi, test, expect, beforeEach, afterEach } from 'vitest'

const search = { props: [] }
vi.mock('../SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return { default: forwardRef((p, ref) => { search.props.push(p); useImperativeHandle(ref, () => ({ openWith: () => {} })); return <span /> }) }
})
const storeWarm = vi.fn(() => Promise.resolve('current'))
const heldRows = vi.fn(() => 1e6)
vi.mock('../../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), warmTypedSymbol: (...a) => storeWarm(...a), heldRows: (...a) => heldRows(...a), lakeJoined: () => Promise.resolve(true), prepareTypedDaily: () => null, warmTypedCandidates: () => {} }))
vi.mock('../../../utils/prefetchBars', async (orig) => ({ ...(await orig()), warmTypedSymbol: () => {} }))
vi.mock('../barStoreSwitch', () => ({ BARSTORE: true }))
const published = vi.hoisted(() => [])
vi.mock('../neighborFrames', async (orig) => ({ ...(await orig()), publishTypedNext: (c, t) => { published.push([c, t]) } }))
vi.mock('../../StockChart', () => ({ default: () => <div data-testid="chart" /> }))
vi.mock('../ChartSettingsModal', () => ({ default: () => null }))
vi.mock('../../../pages/charts/widgets/ChartMarketClock', () => ({ default: () => <span /> }))
vi.mock('../../../pages/charts/widgets/ChartDayGain', () => ({ default: () => <span /> }))
vi.mock('../../../pages/charts/widgets/TimeframeMenu', () => ({ default: () => <div /> }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, loading: false }) }))
vi.mock('../../../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))
vi.mock('../../../utils/extSession', () => ({ getExtSessionCached: () => ({ session: 'post' }) }))

import ChartPane from './ChartPane'
import { noteTypedText, setTypedPaceBusyProbe, __resetTypedPaceForTests } from '../typedPace'

const chartSearch = () => [...search.props].reverse().find((p) => typeof p.onTypedIntent === 'function')
beforeEach(() => { search.props.length = 0; published.length = 0; storeWarm.mockClear() })
afterEach(() => { cleanup(); setTypedPaceBusyProbe(null); __resetTypedPaceForTests() })

const run = async (busy) => {
  render(<ChartPane sym="NVDA" tf="5" onTfChange={() => {}} onSymbolChange={vi.fn()} />)
  vi.useFakeTimers()
  try {
    __resetTypedPaceForTests({ now: () => Date.now() })
    setTypedPaceBusyProbe(() => busy)
    const step = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    // the search noted each keystroke (SymbolSearch), 110 ms apart: the slow PC's own pace
    noteTypedText('G'); await step(110)
    noteTypedText('GL')
    act(() => { chartSearch().onTypedIntent('GL') })        // GL IS a ticker: told at once by the search's exact lane
    await step(110)
    noteTypedText('GLD')
    act(() => { chartSearch().onTypedIntent('GLD') })
    await step(400)
  } finally { vi.useRealTimers() }
  return published.filter(([, t]) => t != null).map(([c, t]) => `${c}>${t}`)
}

test('CONTROL a quiet page: the prefix\'s warm names it at once, then the text the member stops on', async () => {
  const names = await run(false)
  expect(storeWarm.mock.calls.map((c) => c[0])).toEqual(['GL', 'GLD'])
  expect(names[0]).toBe('NVDA>GL')
  expect(names).toContain('NVDA>GLD')
})

test('a busy page with a slow typist: the prefix is never named; the text the member stops on is, once it held', async () => {
  const names = await run(true)
  expect(storeWarm.mock.calls.map((c) => c[0]), 'NON-VACUITY: both texts were warmed').toEqual(['GL', 'GLD'])
  expect(names).not.toContain('NVDA>GL')
  expect(names).toContain('NVDA>GLD')
})
