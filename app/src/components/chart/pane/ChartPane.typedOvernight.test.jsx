// (2026-12-13, live Sunday night) A 24-HOUR CHART'S TYPED WARM ALSO READS THE OVERNIGHT ROWS, before Enter
// (useOvernightBars warmOvernight): 2 of 12 live switches drew the day candles, then the night candles 200-300 ms later.
// Only a chart in the 24-hour view asks; RTH and EXT charts never do.
import { render, cleanup } from '@testing-library/react'
import { vi, test, expect, beforeEach, afterEach } from 'vitest'

const search = { props: [] }
vi.mock('../SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return { default: forwardRef((p, ref) => { search.props.push(p); useImperativeHandle(ref, () => ({ openWith: () => {} })); return <span /> }) }
})
const storeWarm = vi.fn()
const legacyWarm = vi.fn()
const lakeJoined = vi.fn(() => Promise.resolve(false))
const heldRows = vi.fn(() => 0)
const poolWarm = vi.fn()
const deepJoined = vi.fn(() => Promise.resolve(true))
const deepPending = vi.fn(() => false)
const prepAhead = vi.fn(() => null)
const ovWarm = vi.hoisted(() => ({ calls: [] }))
vi.mock('../useOvernightBars', async (orig) => ({ ...(await orig()), warmOvernight: (...a) => { ovWarm.calls.push(a) } }))
vi.mock('../../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), warmTypedSymbol: (...a) => storeWarm(...a), warmTypedCandidates: (...a) => poolWarm(...a), lakeJoined: (...a) => lakeJoined(...a), heldRows: (...a) => heldRows(...a), deepJoinedFor: (...a) => deepJoined(...a), deepPending: (...a) => deepPending(...a), prepareTypedDaily: (...a) => prepAhead(...a) }))
vi.mock('../../../utils/prefetchBars', async (orig) => ({ ...(await orig()), warmTypedSymbol: (...a) => legacyWarm(...a) }))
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

const chartSearch = () => [...search.props].reverse().find((p) => typeof p.onTypedCandidates === 'function')
const H24 = { indicatorInstances: [], extendedHoursShading: true, overnightSession: true }
beforeEach(() => { search.props.length = 0; ovWarm.calls.length = 0 })
afterEach(() => { cleanup() })

test('24H: the typed text and every candidate warm their overnight rows on the chart timeframe', () => {
  render(<ChartPane sym="NVDA" tf="5" stored={H24} onStore={() => {}} onTfChange={() => {}} onSymbolChange={vi.fn()} />)
  chartSearch().onTypedCandidates(['AMZN', 'AMD'])
  chartSearch().onTypedIntent('INTC')
  // (the top candidate also takes the typed slot, so it is told twice: the second joins the first's read, warmOvernight)
  expect([...new Set(ovWarm.calls.map((c) => c.join(' ')))]).toEqual(['AMZN 5', 'AMD 5', 'INTC 5'])
})

test('EXT and RTH charts warm no overnight rows', () => {
  const view = render(<ChartPane sym="NVDA" tf="5" stored={{ ...H24, overnightSession: false }} onStore={() => {}} onTfChange={() => {}} onSymbolChange={vi.fn()} />)
  chartSearch().onTypedCandidates(['AMZN'])
  chartSearch().onTypedIntent('INTC')
  view.rerender(<ChartPane sym="NVDA" tf="5" stored={{ indicatorInstances: [], extendedHoursShading: false }} onStore={() => {}} onTfChange={() => {}} onSymbolChange={vi.fn()} />)
  chartSearch().onTypedCandidates(['AMD'])
  chartSearch().onTypedIntent('MU')
  expect(ovWarm.calls).toEqual([])
})
