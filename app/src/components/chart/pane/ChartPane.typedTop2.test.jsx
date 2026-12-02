// ⭐ (2026-12-02, typed top-2) THE PANE NAMES THE SEARCH'S SECOND CANDIDATE beside the top one, once ITS rows cover the view
// too (neighborFrames.publishTypedNext(center, [top, second])), and withdraws both when the search closes
// (onTypedCandidates(null)). The real publishTypedNext runs behind the recorder (the pane reads typedNextFor).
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
vi.mock('../../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), warmTypedSymbol: (...a) => storeWarm(...a), warmTypedCandidates: (...a) => poolWarm(...a), lakeJoined: (...a) => lakeJoined(...a), heldRows: (...a) => heldRows(...a), deepJoinedFor: (...a) => deepJoined(...a), deepPending: (...a) => deepPending(...a) }))
vi.mock('../../../utils/prefetchBars', async (orig) => ({ ...(await orig()), warmTypedSymbol: (...a) => legacyWarm(...a) }))
vi.mock('../barStoreSwitch', () => ({ BARSTORE: true }))
const published = vi.hoisted(() => [])
vi.mock('../neighborFrames', async (orig) => { const real = await orig(); return { ...real, publishTypedNext: (c, t) => { published.push([c, t]); real.publishTypedNext(c, t) } } })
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
const flush = async () => { for (let i = 0; i < 14; i++) await Promise.resolve() }
const rows = {}
let landLake = {}
beforeEach(async () => {
  search.props.length = 0; published.length = 0
  storeWarm.mockReset(); poolWarm.mockReset(); legacyWarm.mockReset()
  for (const k of Object.keys(rows)) delete rows[k]
  landLake = {}
  heldRows.mockImplementation((s) => rows[String(s).toUpperCase()] ?? 0)
  lakeJoined.mockImplementation((s) => new Promise((r) => { landLake[String(s).toUpperCase()] = r }))
  storeWarm.mockImplementation(() => Promise.resolve('warm'))
  const nf = await import('../neighborFrames')
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
})
afterEach(async () => { cleanup(); const nf = await import('../neighborFrames'); nf.__setNeighborFramesForTests(null); heldRows.mockImplementation(() => 0); lakeJoined.mockImplementation(() => Promise.resolve(false)) })
const mount = () => render(<ChartPane sym="NVDA" tf="5" onTfChange={() => {}} onSymbolChange={vi.fn()} />)
const last = () => published.at(-1)

test('P1 both candidates cover: the top one and the second are named together', async () => {
  rows.AMZN = 1e6; rows.AMD = 1e6
  mount()
  chartSearch().onTypedCandidates(['AMZN', 'AMD', 'AMAT'])
  await flush()
  expect(last()).toEqual(['NVDA', ['AMZN', 'AMD']])
  expect(published.some(([, t]) => Array.isArray(t) && t.includes('AMAT')), 'never a third').toBe(false)
})

test('P2 the second does not cover yet: the top alone; named once its join landed and its rows cover', async () => {
  rows.AMZN = 1e6
  mount()
  chartSearch().onTypedCandidates(['AMZN', 'AMD'])
  await flush()
  expect(last()).toEqual(['NVDA', 'AMZN'])
  expect(landLake.AMD, 'NON-VACUITY: the pane waits on the second candidate\'s join').toBeTypeOf('function')
  landLake.AMD(true)                      // landed, still short: nothing
  await flush()
  expect(last()).toEqual(['NVDA', 'AMZN'])
})
test('P2b ...and when the join lands with covering rows it is named', async () => {
  rows.AMZN = 1e6
  mount()
  chartSearch().onTypedCandidates(['AMZN', 'AMD'])
  await flush()
  rows.AMD = 1e6
  landLake.AMD(true)
  await flush()
  expect(last()).toEqual(['NVDA', ['AMZN', 'AMD']])
})

test('P3 the second candidate leaves the list: the top one alone again; a newer second replaces an older one', async () => {
  rows.AMZN = 1e6; rows.AMD = 1e6; rows.AMAT = 1e6
  mount()
  chartSearch().onTypedCandidates(['AMZN', 'AMD'])
  await flush()
  chartSearch().onTypedCandidates(['AMZN', 'AMAT'])
  await flush()
  expect(last()).toEqual(['NVDA', ['AMZN', 'AMAT']])
  chartSearch().onTypedCandidates(['AMZN'])
  await flush()
  expect(last()).toEqual(['NVDA', 'AMZN'])
})

test('P4 the top one is told AFTER the second already covers (its own join lands later): both are named', async () => {
  rows.AMD = 1e6                          // the top one is short: it waits for its lake join
  mount()
  chartSearch().onTypedCandidates(['AMZN', 'AMD'])
  await flush()
  expect(published.filter(([, t]) => t).length, 'nothing named while the top one waits').toBe(0)
  landLake.AMZN(true)
  await flush()
  expect(last()).toEqual(['NVDA', ['AMZN', 'AMD']])
})

test('P5 the search closed (null): the typed names are withdrawn, no warm is touched; CONTROL nothing named, nothing withdrawn', async () => {
  rows.AMZN = 1e6; rows.AMD = 1e6
  mount()
  chartSearch().onTypedCandidates(null)
  expect(published, 'CONTROL').toEqual([])
  chartSearch().onTypedCandidates(['AMZN', 'AMD'])
  await flush()
  const pools = poolWarm.mock.calls.length
  chartSearch().onTypedCandidates(null)
  expect(last()).toEqual(['NVDA', null])
  expect(poolWarm.mock.calls.length, 'the pool is not re-warmed or emptied by a close').toBe(pools)
  // a new search session names again (the remembered top was reset)
  chartSearch().onTypedCandidates(['AMZN', 'AMD'])
  await flush()
  expect(last()).toEqual(['NVDA', ['AMZN', 'AMD']])
})

// (review of #3719, F1) [A, B] held, the list becomes [B, C] while B's own warm is still pending: nothing is published
// (A stays the top, B keeps its layer); when B is told, it is told WITH C
test('P6 the second becomes the top while its warm is pending: the old pair stands, then [B, C]', async () => {
  rows.AMZN = 1e6; rows.AMD = 1e6; rows.AMAT = 1e6
  let landWarm = null
  mount()
  chartSearch().onTypedCandidates(['AMZN', 'AMD'])
  await flush()
  expect(last()).toEqual(['NVDA', ['AMZN', 'AMD']])
  storeWarm.mockImplementation((s) => (s === 'AMD' ? new Promise((r) => { landWarm = r }) : Promise.resolve('warm')))
  const n = published.length
  chartSearch().onTypedCandidates(['AMD', 'AMAT'])
  await flush()
  expect(landWarm, 'NON-VACUITY: the new top one is still warming').toBeTypeOf('function')
  expect(published.slice(n), 'nothing named while the intended top waits').toEqual([])
  landWarm('warm')
  await flush()
  expect(last()).toEqual(['NVDA', ['AMD', 'AMAT']])
})

// (F2) a tell that waited across a timeframe change names nothing: its rows were measured on the other timeframe
test('P7 the second waits for its join, the timeframe changes, the join lands: not named; CONTROL same timeframe, named', async () => {
  for (const change of [true, false]) {
    cleanup(); published.length = 0; search.props.length = 0
    for (const k of Object.keys(rows)) delete rows[k]
    const nf = await import('../neighborFrames'); nf.__resetScanForTests()
    rows.AMZN = 1e6
    const view = mount()
    chartSearch().onTypedCandidates(['AMZN', 'AMD'])
    await flush()
    const land = landLake.AMD
    expect(land).toBeTypeOf('function')
    if (change) view.rerender(<ChartPane sym="NVDA" tf="D" onTfChange={() => {}} onSymbolChange={vi.fn()} />)
    rows.AMD = 1e6
    land(true)
    await flush()
    expect(published.some(([, t]) => Array.isArray(t) && t.includes('AMD')), change ? 'after a timeframe change' : 'CONTROL').toBe(!change)
  }
})

// (F3) the pane unmounts with names standing; a picked result changes the symbol before the close is handled
test('P8 unmount withdraws the names and nothing pending tells late', async () => {
  rows.AMZN = 1e6
  const view = mount()
  chartSearch().onTypedCandidates(['AMZN', 'AMD'])
  await flush()
  const land = landLake.AMD
  view.unmount()
  expect(last()).toEqual(['NVDA', null])
  const n = published.length
  rows.AMD = 1e6
  land(true)
  await flush()
  expect(published.slice(n)).toEqual([])
})
test('P10 (re-check of #3723) the close of a SELECTION withdraws nothing and nothing pending tells late; CONTROL a plain close withdraws', async () => {
  const nf = await import('../neighborFrames')
  rows.AMZN = 1e6
  mount()
  chartSearch().onTypedCandidates(['AMZN', 'AMD'])
  await flush()
  const land = landLake.AMD
  expect(nf.typedNextFor('NVDA'), 'NON-VACUITY: the top name stands').toBe('AMZN')
  const n = published.length
  chartSearch().onTypedCandidates(null, { selected: true })
  expect(published.slice(n), 'nothing withdrawn').toEqual([])
  expect(nf.typedNextFor('NVDA'), 'the chosen name still leads the hidden layers').toBe('AMZN')
  rows.AMD = 1e6
  land(true)
  await flush()
  expect(published.slice(n), 'the second candidate is not named after the close').toEqual([])
  // CONTROL: a close that chose nothing withdraws
  chartSearch().onTypedCandidates(['AMZN'])
  await flush()
  chartSearch().onTypedCandidates(null)
  expect(nf.typedNextFor('NVDA')).toBe(null)
})
test('P9 the symbol changed before the close: the names of the OLD centre are withdrawn', async () => {
  rows.AMZN = 1e6; rows.AMD = 1e6
  const view = mount()
  chartSearch().onTypedCandidates(['AMZN', 'AMD'])
  await flush()
  view.rerender(<ChartPane sym="AMZN" tf="5" onTfChange={() => {}} onSymbolChange={vi.fn()} />)
  chartSearch().onTypedCandidates(null)
  expect(published).toContainEqual(['NVDA', null])
  const nf = await import('../neighborFrames')
  expect(nf.typedNextFor('NVDA')).toBe(null)
})
