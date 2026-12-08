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
const standing = vi.hoisted(() => ({ v: null }))
vi.mock('../neighborFrames', async (orig) => ({ ...(await orig()), publishTypedNext: (c, t) => { published.push([c, t]); standing.v = t }, typedNextFor: () => standing.v }))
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
  search.props.length = 0; published.length = 0; deviceOn.v = true; standing.v = null
  for (const m of [storeWarm, poolWarm, legacyWarm, heldRows, deviceWarm, devicePaints]) m.mockReset()
  deviceWarm.mockImplementation(() => Promise.resolve(true)); devicePaints.mockImplementation(() => true); heldRows.mockImplementation(() => 0)
})
afterEach(() => { cleanup() })
const pane = (props = {}) => render(<ChartPane sym="NVDA" tf="D" onTfChange={() => {}} onSymbolChange={vi.fn()} {...props} />)

const SETTLE = 130     // past TYPED_LOCAL_SETTLE_MS
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

test('one urgent device read at once (the top one); the others on the background lane after the text held; no network warm', async () => {
  const { TYPED_LOCAL_SETTLE_MS } = await import('../typedLocal')
  expect(TYPED_LOCAL_SETTLE_MS).toBeLessThan(SETTLE)
  pane()
  chartSearch().onTypedLocal(['AMZN', 'AMD', 'AMAT'])
  expect(deviceWarm.mock.calls.map((c) => [c[0], c[1], !!c[2]?.background])).toEqual([['AMZN', 'D', false]])
  await wait(SETTLE)
  // (review of #3723, A) the others go through prefetch.deviceWarm too (it hydrates first), on its background lane
  expect(deviceWarm.mock.calls.map((c) => [c[0], c[1], !!c[2]?.background]))
    .toEqual([['AMZN', 'D', false], ['AMD', 'D', true], ['AMAT', 'D', true]])
  expect(poolWarm).not.toHaveBeenCalled()
  expect(storeWarm).not.toHaveBeenCalled()
  expect(legacyWarm).not.toHaveBeenCalled()
})

test('the top one is named once the text held, when its device copy paints and covers the view', async () => {
  const need = viewNeed(null, 'D')
  heldRows.mockImplementation((s) => (s === 'AMZN' ? need : 0))
  pane()
  chartSearch().onTypedLocal(['AMZN', 'AMD'])
  await flush()
  expect(published, 'named before the text held').toEqual([])
  await wait(SETTLE)
  expect(published).toEqual([['NVDA', 'AMZN']])
  expect(heldRows).toHaveBeenCalledWith('AMZN', 'D', expect.objectContaining({ upTo: need }))
})

test('F2 three fast texts: one publish, of the last', async () => {
  const need = viewNeed(null, 'D')
  heldRows.mockImplementation(() => need)
  pane()
  chartSearch().onTypedLocal(['NVO', 'NVS']); await wait(10)
  chartSearch().onTypedLocal(['NVDL', 'NVDA']); await wait(10)
  chartSearch().onTypedLocal(['NVDS'])
  await wait(SETTLE)
  expect(published).toEqual([['NVDA', 'NVDS']])
})

test('not named: rows short of the view; the device rule refuses the copy (CONTROL: the tests above)', async () => {
  const need = viewNeed(null, 'D')
  heldRows.mockImplementation(() => need - 1)
  pane()
  chartSearch().onTypedLocal(['AMZN'])
  await wait(SETTLE)
  expect(published).toEqual([])
  heldRows.mockImplementation(() => need)
  devicePaints.mockImplementation(() => false)
  chartSearch().onTypedLocal(['AMD'])
  await wait(SETTLE)
  expect(published).toEqual([])
})

test('F1 the search closes with the read in flight: nothing is named afterwards; a standing name of this lane is withdrawn', async () => {
  const need = viewNeed(null, 'D')
  heldRows.mockImplementation(() => need)
  let land
  deviceWarm.mockImplementation(() => new Promise((r) => { land = r }))
  pane()
  chartSearch().onTypedLocal(['AMZN'])
  await wait(SETTLE)
  chartSearch().onTypedLocal(null)                 // Escape
  land(true); await flush(); await wait(20)
  expect(published, 'named for a closed search').toEqual([])
  // a name that did get published is taken back on close
  deviceWarm.mockImplementation(() => Promise.resolve(true))
  chartSearch().onTypedLocal(['AMD'])
  await wait(SETTLE)
  expect(published).toEqual([['NVDA', 'AMD']])
  chartSearch().onTypedLocal(null)
  expect(published).toEqual([['NVDA', 'AMD'], ['NVDA', null]])
})

test('B the search closes ON A CHOICE (Enter): the name stays for the switch under way (CONTROL: F1, a plain close withdraws)', async () => {
  const need = viewNeed(null, 'D')
  heldRows.mockImplementation(() => need)
  pane()
  chartSearch().onTypedLocal(['AMD'])
  await wait(SETTLE)
  expect(published).toEqual([['NVDA', 'AMD']])
  chartSearch().onSymbolChange('AMD')              // Enter: select...
  // ...and close, in one handler: the SEARCH says the close chose a symbol (#3719 x #3723: one mechanism, `selected`)
  chartSearch().onTypedLocal(null, { selected: true })
  expect(published, 'the chosen name was withdrawn').toEqual([['NVDA', 'AMD']])
  // the flag does not outlive that close: the next search, closed without a choice, withdraws its own name
  published.length = 0; standing.v = null
  chartSearch().onTypedLocal(['AMZN'])
  await wait(SETTLE)
  chartSearch().onTypedLocal(null)
  expect(published).toEqual([['NVDA', 'AMZN'], ['NVDA', null]])
})

test('B a name the settled-text lane published is not this lane\'s to withdraw', async () => {
  const need = viewNeed(null, 'D')
  heldRows.mockImplementation(() => need)
  storeWarm.mockImplementation(() => Promise.resolve(true))
  pane()
  chartSearch().onTypedIntent('AMD')               // the settled-text lane names AMD first
  await flush(); await wait(20)
  expect(published).toEqual([['NVDA', 'AMD']])
  chartSearch().onTypedLocal(['AMD'])              // this lane: the name already stands, nothing published
  await wait(SETTLE)
  chartSearch().onTypedLocal(null)                 // Escape
  expect(published, 'withdrew the other lane\'s name').toEqual([['NVDA', 'AMD']])
})

test('F1 unmount with a name standing withdraws it', async () => {
  const need = viewNeed(null, 'D')
  heldRows.mockImplementation(() => need)
  const view = pane()
  chartSearch().onTypedLocal(['AMZN'])
  await wait(SETTLE)
  expect(published).toEqual([['NVDA', 'AMZN']])
  view.unmount()
  expect(published.at(-1)).toEqual(['NVDA', null])
})

test('F3 the device lane named a newer text: an OLDER settled-text warm resolving afterwards publishes nothing', async () => {
  const need = viewNeed(null, 'D')
  heldRows.mockImplementation(() => need)
  let landOld
  storeWarm.mockImplementation(() => new Promise((r) => { landOld = r }))
  pane()
  chartSearch().onTypedIntent('TSLA')              // T0, the settled-text lane: its warm is in flight
  chartSearch().onTypedLocal(['AMZN'])             // T1, the device lane
  await wait(SETTLE)
  expect(published).toEqual([['NVDA', 'AMZN']])
  landOld(true); await flush(); await wait(20)
  expect(published.filter(([, t]) => t === 'TSLA'), 'the older text was named again').toEqual([])
  // CONTROL: with no newer text the same settled-text warm does publish its name
  published.length = 0; standing.v = null
  storeWarm.mockImplementation(() => Promise.resolve(true))
  chartSearch().onTypedIntent('META')
  await flush(); await wait(20)
  expect(published).toEqual([['NVDA', 'META']])
})

test('a settled-text intent for another symbol made meanwhile wins: the older device read names nothing', async () => {
  const need = viewNeed(null, 'D')
  heldRows.mockImplementation(() => need)
  let land
  deviceWarm.mockImplementation(() => new Promise((r) => { land = r }))
  pane()
  chartSearch().onTypedLocal(['AMZN'])
  await wait(3)
  chartSearch().onTypedIntent('TSLA')
  land(true); await wait(SETTLE)
  expect(published.filter(([, t]) => t === 'AMZN')).toEqual([])
})

test('the device store off: the search is not offered the lane (CONTROL: on, it is)', () => {
  pane()
  expect(typeof chartSearch().onTypedLocal).toBe('function')
  cleanup(); search.props.length = 0
  deviceOn.v = false
  pane()
  expect(chartSearch().onTypedLocal).toBeNull()
})

// ⭐ (2026-12-08, production 05:11Z: a 5m chart linked to a 60m one, right after the nightly packs published) THE LINKED
// CHARTS' DEVICE READS GO WITH THE KEYSTROKE TOO. This lane read the top name at once for THIS pane's key only; the linked
// charts' copies were read only at the settled-text intent (the host's primeGroup), keystrokes later. The 5m chart painted
// from the device in the key task (4-11 ms) and the 60m one took the prepare (70-140 ms). So the host is told the top
// name on every text change as well (ChartWidget: primeTypedIntent, every member on the key its own switch reads).
test('linked charts: the host is told the top name at once, with no pause and no network warm', () => {
  const host = vi.fn()
  pane({ onTypedIntent: host })
  chartSearch().onTypedLocal(['AMZN', 'AMD', 'AMAT'])
  expect(host.mock.calls).toEqual([['AMZN']])        // the top one only, in the keystroke's own call
  chartSearch().onTypedLocal(['NVDA', 'AMD'])        // (the chart's own symbol is never a name)
  expect(host.mock.calls).toEqual([['AMZN'], ['AMD']])
  expect(storeWarm).not.toHaveBeenCalled()
  expect(poolWarm).not.toHaveBeenCalled()
})

test('linked charts: nothing is told for a list holding only the chart\'s own symbol, or a closed search (CONTROL: above)', () => {
  const host = vi.fn()
  pane({ onTypedIntent: host })
  chartSearch().onTypedLocal(['NVDA'])
  chartSearch().onTypedLocal(null)
  expect(host).not.toHaveBeenCalled()
})

test('linked charts: a host that throws costs this pane nothing (its own device read still leaves)', () => {
  pane({ onTypedIntent: () => { throw new Error('x') } })
  expect(() => chartSearch().onTypedLocal(['AMZN'])).not.toThrow()
  expect(deviceWarm.mock.calls.map((c) => [c[0], c[1]])).toEqual([['AMZN', 'D']])
})
