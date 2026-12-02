// (2026-12-02, zero-network item 1) THE PANE'S DEVICE LANE OF THE TYPED TEXT (../typedLocal): the search's no-pause list
// is read from the device store (prefetch.deviceWarm, no network) and the top one is named the typed next symbol when its
// device copy paints and covers the view. Offered to the search only where the device store is on.
import { render, screen, cleanup } from '@testing-library/react'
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
vi.mock('../../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), warmTypedSymbol: (...a) => storeWarm(...a), warmTypedCandidates: (...a) => poolWarm(...a), lakeJoined: (...a) => lakeJoined(...a), heldRows: (...a) => heldRows(...a), deepJoinedFor: (...a) => deepJoined(...a), deepPending: (...a) => deepPending(...a), deviceWarm: (...a) => deviceWarm(...a), devicePaints: (...a) => devicePaints(...a) }))
const deviceWarm = vi.fn(() => Promise.resolve(true))
const devicePaints = vi.fn(() => true)
const deviceOn = vi.hoisted(() => ({ v: true }))
vi.mock('../../../data/deviceStore/switch', async (orig) => ({ ...(await orig()), deviceStoreEnabled: () => deviceOn.v }))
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
import { viewNeed } from '../paintLog'

const chartSearch = () => [...search.props].reverse().find((p) => typeof p.onTypedCandidates === 'function')
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }
beforeEach(() => {
  search.props.length = 0; published.length = 0; deviceOn.v = true
  for (const m of [storeWarm, poolWarm, legacyWarm, heldRows, deviceWarm, devicePaints]) m.mockReset()
  deviceWarm.mockImplementation(() => Promise.resolve(true)); devicePaints.mockImplementation(() => true); heldRows.mockImplementation(() => 0)
})
afterEach(() => { cleanup() })
const pane = (props = {}) => render(<ChartPane sym="NVDA" tf="D" onTfChange={() => {}} onSymbolChange={vi.fn()} {...props} />)

test('the three are read from the device only: no pool warm, no typed warm, no legacy warm', async () => {
  pane()
  chartSearch().onTypedLocal(['AMZN', 'AMD', 'AMAT'])
  expect(deviceWarm.mock.calls.map((c) => [c[0], c[1]])).toEqual([['AMZN', 'D'], ['AMD', 'D'], ['AMAT', 'D']])
  await flush()
  expect(poolWarm).not.toHaveBeenCalled()
  expect(storeWarm).not.toHaveBeenCalled()
  expect(legacyWarm).not.toHaveBeenCalled()
})

test('the top one is named the typed next symbol when its device copy paints and covers the view', async () => {
  const need = viewNeed(null, 'D')
  heldRows.mockImplementation((s) => (s === 'AMZN' ? need : 0))
  pane()
  chartSearch().onTypedLocal(['AMZN', 'AMD'])
  expect(published).toEqual([])
  await flush()
  expect(published).toEqual([['NVDA', 'AMZN']])
  expect(heldRows).toHaveBeenCalledWith('AMZN', 'D', expect.objectContaining({ upTo: need }))
})

test('not named: rows short of the view; the device rule refuses the copy (CONTROL: the test above)', async () => {
  const need = viewNeed(null, 'D')
  heldRows.mockImplementation(() => need - 1)
  pane()
  chartSearch().onTypedLocal(['AMZN'])
  await flush()
  expect(published).toEqual([])
  heldRows.mockImplementation(() => need)
  devicePaints.mockImplementation(() => false)
  chartSearch().onTypedLocal(['AMD'])
  await flush()
  expect(published).toEqual([])
})

test('a settled-text intent for another symbol made meanwhile wins: the older device read names nothing', async () => {
  const need = viewNeed(null, 'D')
  heldRows.mockImplementation(() => need)
  let land
  deviceWarm.mockImplementation(() => new Promise((r) => { land = r }))
  pane()
  chartSearch().onTypedLocal(['AMZN'])
  await new Promise((r) => setTimeout(r, 3))
  chartSearch().onTypedIntent('TSLA')
  const before = published.length
  land(true); await flush()
  expect(published.slice(before).filter(([, t]) => t === 'AMZN')).toEqual([])
})

test('the device store off: the search is not offered the lane (CONTROL: on, it is)', () => {
  pane()
  expect(typeof chartSearch().onTypedLocal).toBe('function')
  cleanup(); search.props.length = 0
  deviceOn.v = false
  pane()
  expect(chartSearch().onTypedLocal).toBeNull()
})
