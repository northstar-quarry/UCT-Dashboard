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
const deepUnavailable = vi.fn(() => false)
vi.mock('../../../data/barStore/prefetch', async (orig) => ({ ...(await orig()), warmTypedSymbol: (...a) => storeWarm(...a), warmTypedCandidates: (...a) => poolWarm(...a), lakeJoined: (...a) => lakeJoined(...a), heldRows: (...a) => heldRows(...a), deepJoinedFor: (...a) => deepJoined(...a), deepPending: (...a) => deepPending(...a), deepUnavailable: (...a) => deepUnavailable(...a), typedAhead: (...a) => typedAhead(...a), typedAheadEnd: (...a) => typedAheadEnd(...a), deviceWarm: (...a) => deviceWarm(...a), devicePaints: (...a) => devicePaints(...a), heldPaints: (...a) => heldPaints(...a), deviceAhead: (...a) => deviceAhead(...a) }))
const deviceWarm = vi.fn(() => Promise.resolve(true))
const devicePaints = vi.fn(() => true)
const heldPaints = vi.fn(() => false)
const deviceAhead = vi.fn(() => Promise.resolve(true))
const typedAhead = vi.fn()
const typedAheadEnd = vi.fn()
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
import { __setPressNameAheadForTests } from '../pressSwitch'

const chartSearch = () => [...search.props].reverse().find((p) => typeof p.onTypedCandidates === 'function')
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }
beforeEach(() => {
  search.props.length = 0; published.length = 0; deviceOn.v = true; standing.v = null
  __setPressNameAheadForTests(false)   // (2026-12-30: a decided name told in the key's own task, as before; MA1 and MA2 turn it on)
  for (const m of [storeWarm, poolWarm, legacyWarm, heldRows, deviceWarm, devicePaints, heldPaints, deviceAhead, typedAhead, typedAheadEnd]) m.mockReset()
  deepPending.mockImplementation(() => false); deepUnavailable.mockImplementation(() => false)
  deviceAhead.mockImplementation(() => Promise.resolve(true))
  heldPaints.mockImplementation(() => false)
  deviceWarm.mockImplementation(() => Promise.resolve(true)); devicePaints.mockImplementation(() => true); heldRows.mockImplementation(() => 0)
})
afterEach(() => { cleanup() })
const pane = (props = {}) => render(<ChartPane sym="NVDA" tf="D" onTfChange={() => {}} onSymbolChange={vi.fn()} {...props} />)

const SETTLE = 130     // past TYPED_LOCAL_SETTLE_MS
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

test('a typed ticker tells the host (the linked charts\u2019 device reads) once, whichever lane is first; the chart\u2019s own warm still runs', () => {
  const host = vi.fn()
  pane({ onTypedIntent: host })
  chartSearch().onTypedExact('AMD')
  expect(host.mock.calls).toEqual([['AMD']])
  expect([storeWarm, poolWarm, legacyWarm].some((m) => m.mock.calls.length), 'no network warm for it').toBe(false)
  chartSearch().onTypedIntent('AMD')
  expect(host).toHaveBeenCalledTimes(1)
  expect(storeWarm).toHaveBeenCalledWith('AMD', 'D', expect.anything())
  chartSearch().onTypedIntent('AMZN')
  expect(host.mock.calls).toEqual([['AMD'], ['AMZN']])
})

test('the exact lane is offered only with the device store on and a host to tell', () => {
  pane({ onTypedIntent: vi.fn() })
  expect(typeof chartSearch().onTypedExact, 'CONTROL').toBe('function')
  cleanup(); search.props.length = 0
  pane()
  expect(chartSearch().onTypedExact).toBe(null)
  cleanup(); search.props.length = 0
  deviceOn.v = false
  pane({ onTypedIntent: vi.fn() })
  expect(chartSearch().onTypedExact).toBe(null)
})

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

test('not named: rows short of the view (its deep history still due); the device rule refuses the copy (CONTROL: the tests above)', async () => {
  const need = viewNeed(null, 'D')
  heldRows.mockImplementation(() => need - 1)
  deepPending.mockImplementation(() => true)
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

// (2026-12-30) the lane carries the live guess in every browser (ChartPane.typedTail.test T8); its device half stays the store's own
test('the device store off: the lane reads nothing of the device and names nothing (CONTROL: on, it does both)', async () => {
  heldRows.mockImplementation(() => 5000)
  const tell = async () => {
    chartSearch().onTypedLocal(['AMZN', 'AMD']); await wait(SETTLE)
    return [deviceWarm.mock.calls.length + deviceAhead.mock.calls.length, published.length]
  }
  pane()
  expect(await tell(), 'CONTROL').toEqual([2, 1])
  cleanup(); search.props.length = 0; deviceWarm.mockClear(); deviceAhead.mockClear(); published.length = 0; standing.v = null
  deviceOn.v = false
  pane()
  expect(typeof chartSearch().onTypedLocal).toBe('function')
  expect(await tell()).toEqual([0, 0])
  chartSearch().onTypedLocal(null)
  expect(published, 'nor takes a name back that it never gave').toEqual([])
})

// ⭐ (2026-12-11, the typed-ticker render probe: 31 of 198 typed Enters on four linked charts found the hidden layers on
// another row, 22 a ticker whose chart held a copy SAVED this session) THE SETTLED-TEXT LANE NAMES WHAT THE STORE HOLDS AND
// THE SWITCH PAINTS (prefetch.heldPaints) once the text held (TYPED_LOCAL_SETTLE_MS: review of #4769), without waiting
// for its warm; and only what is typed now.
//   CP-H1 a 5m pane: the held copy paints and covers: named once the text held, the warm still out, never before; not
//         when the rule refuses it (a copy behind the clock: prefetch heldPaints, its own tests), when it is short of
//         the view, or on a D chart (its own lane)
//   CP-H2 AKA (its warm out) -> AKAM: AKAM named, AKA's warm landing afterwards names nothing
//   CP-H3 a changed text whose top is not named takes the standing name back once it held; an emptied text (`[]`) at once
//   CP-H4 (review of #4769) a typist's pace (keys 60 ms apart): no prefix is named or taken back between the keys, only
//         the text the member stops on
const intraday = () => render(<ChartPane sym="NVDA" tf="5" onTfChange={() => {}} onSymbolChange={vi.fn()} />)
test('CP-H1 the held copy paints and covers: named once the text held, the warm still out; refused, short, or a D chart: not', async () => {
  const need = viewNeed(null, '5')
  heldRows.mockImplementation(() => need)
  storeWarm.mockImplementation(() => new Promise(() => {}))
  heldPaints.mockImplementation((s) => s === 'AMD')
  intraday()
  chartSearch().onTypedCandidates(['AMD'])
  expect(published, 'named before the text held').toEqual([])
  await wait(SETTLE)
  expect(published).toEqual([['NVDA', 'AMD']])
  expect(heldPaints).toHaveBeenCalledWith('AMD', '5', expect.anything())
  chartSearch().onTypedCandidates(['TSLA'])         // the rule refuses TSLA's copy
  await wait(SETTLE)
  expect(published.filter(([, s]) => s === 'TSLA')).toEqual([])
  heldRows.mockImplementation(() => need - 1)
  heldPaints.mockImplementation(() => true)
  chartSearch().onTypedCandidates(['MSFT'])         // short of the view
  await wait(SETTLE)
  expect(published.filter(([, s]) => s === 'MSFT')).toEqual([])
  cleanup(); search.props.length = 0; published.length = 0; standing.v = null
  heldRows.mockImplementation(() => need)
  pane()                                            // a D chart
  chartSearch().onTypedCandidates(['AMD'])
  await wait(SETTLE)
  expect(published.filter(([, s]) => s === 'AMD')).toEqual([])
})

test('CP-H2 AKA, its warm out, then AKAM: AKAM named; AKA landing afterwards names nothing', async () => {
  const need = viewNeed(null, '5')
  heldRows.mockImplementation(() => need)
  let landAka
  storeWarm.mockImplementation((s) => (s === 'AKA' ? new Promise((r) => { landAka = r }) : new Promise(() => {})))
  lakeJoined.mockImplementation(() => Promise.resolve(true))
  heldPaints.mockImplementation((s) => s === 'AKAM')
  intraday()
  chartSearch().onTypedCandidates(['AKA', 'AKAM'])
  await wait(SETTLE)
  expect(published, 'NON-VACUITY: AKA is not named').toEqual([])
  chartSearch().onTypedCandidates(['AKAM'])
  await wait(SETTLE)
  expect(published).toEqual([['NVDA', 'AKAM']])
  landAka('network'); await flush(); await wait(20)
  expect(published.filter(([, s]) => s === 'AKA'), 'the prefix took the layer from the longer name').toEqual([])
  expect(standing.v).toBe('AKAM')
})

test('CP-H3 a changed text takes the standing name back once it held; an emptied one at once', async () => {
  const need = viewNeed(null, '5')
  heldRows.mockImplementation(() => need)
  storeWarm.mockImplementation(() => new Promise(() => {}))
  heldPaints.mockImplementation((s) => s === 'NVDS' || s === 'AMD')
  intraday()
  chartSearch().onTypedCandidates(['NVDS'])
  await wait(SETTLE)
  expect(published).toEqual([['NVDA', 'NVDS']])
  chartSearch().onTypedCandidates(['NVDL'])         // changed: NVDL's copy is not in
  await wait(SETTLE)
  expect(published.at(-1), 'the changed text left NVDS held').toEqual(['NVDA', null])
  chartSearch().onTypedCandidates(['AMD'])
  await wait(SETTLE)
  expect(published.at(-1)).toEqual(['NVDA', 'AMD'])
  chartSearch().onTypedCandidates([])               // Backspace to nothing (the search's own pause already passed)
  expect(published.at(-1), 'the emptied text left AMD held').toEqual(['NVDA', null])
})

test('CP-H4 a typist\u2019s pace: nothing named or taken back between the keys; the text the member stops on is named', async () => {
  const need = viewNeed(null, '5')
  heldRows.mockImplementation(() => need)
  storeWarm.mockImplementation(() => new Promise(() => {}))
  heldPaints.mockImplementation(() => true)
  intraday()
  chartSearch().onTypedCandidates(['AMD'])
  await wait(SETTLE)
  expect(published, 'NON-VACUITY: a held text is named').toEqual([['NVDA', 'AMD']])
  published.length = 0
  for (const top of ['AKAM', 'AKA', 'AKAM', 'ALAB']) { chartSearch().onTypedCandidates([top]); await wait(40) }
  expect(published, 'named or taken back between the keys').toEqual([])
  await wait(SETTLE)
  expect(published).toEqual([['NVDA', 'ALAB']])
})

// ⭐ (2026-12-17, the slow-PC typed sweeps) A DECIDED text (the search's `{ decided: true }`, typedLocal typedDecided): its top is
// named the moment its read lands (no hold), and the host is told it at once (every linked chart reads its own key now).
// CONTROL: the same list undecided tells the host nothing and waits for the hold. Mutation proof (remote runs): the
// `decided` ctx dropped from handleTypedLocal -> DL1 red; the tellHost call removed -> DL1 red.
test('DL1 a decided top: named as soon as its read lands, and the linked charts\u2019 reads start at once; CONTROL: undecided waits', async () => {
  const need = viewNeed(null, 'D')
  heldRows.mockImplementation(() => need)
  const host = vi.fn()
  pane({ onTypedIntent: host })
  chartSearch().onTypedLocal(['AMZN'], { decided: true })
  expect(host.mock.calls, 'the linked charts were not told').toEqual([['AMZN']])
  await flush()
  expect(published, 'named only after the hold').toEqual([['NVDA', 'AMZN']])
  cleanup(); search.props.length = 0; published.length = 0; standing.v = null
  const host2 = vi.fn()
  pane({ onTypedIntent: host2 })
  chartSearch().onTypedLocal(['AMD'])
  await flush()
  expect(host2, 'CONTROL').not.toHaveBeenCalled()
  expect(published, 'CONTROL: named before the hold').toEqual([])
  await wait(SETTLE)
  expect(published).toEqual([['NVDA', 'AMD']])
})

// ⭐ (2026-12-17, the slow-PC typed sweeps: the linked 60m chart's copy landed 250-450 ms after the decided name, past Enter) A
// DECIDED NAME WAITS FOR THE HOST'S READS (the promise onTypedIntent hands back: every linked chart's copy), on both lanes that
// name it, TYPED_LINKED_WAIT_MS at most. CONTROL: a host that hands nothing back (DL1: named when the read lands).
test('DL2 the device lane: a decided name is told once the host’s reads landed; BOUND: without them after TYPED_LINKED_WAIT_MS', async () => {
  const { TYPED_LINKED_WAIT_MS } = await import('../typedLocal')
  const need = viewNeed(null, 'D')
  heldRows.mockImplementation(() => need)
  let done
  pane({ onTypedIntent: vi.fn(() => new Promise((res) => { done = res })) })
  chartSearch().onTypedLocal(['AMZN'], { decided: true })
  await flush()
  expect(published, 'told before the linked copies landed').toEqual([])
  done([]); await flush()
  expect(published).toEqual([['NVDA', 'AMZN']])
  cleanup(); search.props.length = 0; published.length = 0; standing.v = null
  pane({ onTypedIntent: vi.fn(() => new Promise(() => {})) })
  chartSearch().onTypedLocal(['AMD'], { decided: true })
  await flush()
  expect(published, 'BOUND: nothing before it').toEqual([])
  await wait(TYPED_LINKED_WAIT_MS + 30)
  expect(published, 'BOUND').toEqual([['NVDA', 'AMD']])
})

test('DL3 the settled-text lane: a decided intent is named once the host’s reads landed; CONTROL: undecided does not wait for them', async () => {
  const need = viewNeed(null, 'D')
  heldRows.mockImplementation(() => need)
  storeWarm.mockImplementation(() => Promise.resolve(true))
  heldPaints.mockImplementation(() => true)
  let done
  pane({ onTypedIntent: vi.fn(() => new Promise((res) => { done = res })) })
  chartSearch().onTypedIntent('AMZN', { decided: true })
  await flush(); await wait(20)
  expect(published, 'told before the linked copies landed').toEqual([])
  done([]); await flush()
  expect(published).toEqual([['NVDA', 'AMZN']])
  cleanup(); search.props.length = 0; published.length = 0; standing.v = null
  pane({ onTypedIntent: vi.fn(() => new Promise(() => {})) })
  chartSearch().onTypedIntent('AMD')
  await flush(); await wait(SETTLE)
  expect(published, 'CONTROL').toEqual([['NVDA', 'AMD']])
})

// ⛔ (2026-12-17, ../typedLocal typedNameable) THE SETTLED-TEXT LANE NEVER NAMES A ONE-LETTER TEXT EITHER (P, T, C, G on busy pages);
// its warm still runs. Mutation proof (remote runs): the typedNameable clause removed from nameNow -> N1 red.
test('N1 the settled-text lane warms a one-letter ticker and never names it; CONTROL: two letters are named', async () => {
  const need = viewNeed(null, 'D')
  heldRows.mockImplementation(() => need)
  storeWarm.mockImplementation(() => Promise.resolve(true))
  pane()
  chartSearch().onTypedIntent('F')
  await flush(); await wait(SETTLE)
  expect(storeWarm).toHaveBeenCalledWith('F', 'D', expect.anything())
  expect(published, 'a one-letter name').toEqual([])
  chartSearch().onTypedIntent('FA')
  await flush(); await wait(SETTLE)
  expect(published, 'CONTROL').toEqual([['NVDA', 'FA']])
})

// ⭐ (2026-12-30, ../typedLocal typedMore) THE OTHER NAMES THE NEXT LETTER MAY PICK go to the store's typedAhead alone: this timeframe
// first, then the linked ones, AFTER the top's own read; nothing of them is named, warmed or told to the host.
test('MA1 the other names are read ahead after the top\u2019s own read, never named; the end of the typing says whether a name was chosen', async () => {
  __setPressNameAheadForTests(true)
  heldRows.mockImplementation(() => viewNeed(null, 'D'))
  const order = []
  deviceWarm.mockImplementation((s) => { order.push(`read ${s}`); return Promise.resolve(true) })
  typedAhead.mockImplementation((l) => { order.push(`ahead ${l.join()}`) })
  pane({ typedIntentTfs: ['D', '60'] })
  chartSearch().onTypedLocal(['AMD', 'AMZN'], { more: ['AMZN', 'AMGN', 'AMAT'] })
  expect(order).toEqual(['read AMD', 'ahead AMZN,AMGN,AMAT'])
  expect(typedAhead.mock.calls[0].slice(0, 2)).toEqual([['AMZN', 'AMGN', 'AMAT'], ['D', 'D', '60']])
  chartSearch().onTypedLocal(['AMD'], { decided: true })
  expect(typedAheadEnd.mock.calls, 'a decided text drops what still waits').toEqual([[{ chosen: true }]])
  await wait(60)
  expect(published.map(([, t]) => t)).toEqual(['AMD'])
  chartSearch().onTypedLocal(null, { selected: true })
  chartSearch().onTypedLocal(null)
  expect(typedAheadEnd.mock.calls.slice(1), 'told once, and only a search that read ahead').toEqual([[{ chosen: true }]])
  chartSearch().onTypedLocal(['AMD', 'AMZN'], { more: ['AMZN'] })
  chartSearch().onTypedLocal(null)
  expect(typedAheadEnd.mock.calls.slice(2)).toEqual([[{ chosen: false }]])
  cleanup(); search.props.length = 0; typedAhead.mockClear()
  pane()                                                             // (negative) no linked chart; no names told
  chartSearch().onTypedLocal(['AMD', 'AMZN'])
  expect(typedAhead).not.toHaveBeenCalled()
  chartSearch().onTypedLocal(['AMD', 'AMZN'], { more: ['AMZN'] })
  expect(typedAhead.mock.calls[0][1]).toEqual(['D'])
})

// ⭐ (2026-12-30, ../typedLocal letterFirst) A decided name whose copy is there at once is told after the frame that draws the letter.
test('MA2 the letter\u2019s own frame first, then the name; (negative) switched off: in the key\u2019s own task, as before', async () => {
  heldRows.mockImplementation(() => viewNeed(null, 'D'))
  const frames = []
  const raf = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((fn) => frames.push(fn))
  try {
    __setPressNameAheadForTests(true)
    pane()
    chartSearch().onTypedLocal(['AMD'], { decided: true })
    await flush()
    expect(deviceWarm.mock.calls.map((c) => c[0]), 'its read left with the key').toEqual(['AMD'])
    expect(published, 'named before the letter was drawn').toEqual([])
    for (const f of frames.splice(0)) f(0)
    await wait(10)
    expect(published).toEqual([['NVDA', 'AMD']])
    cleanup(); search.props.length = 0; published.length = 0; standing.v = null
    __setPressNameAheadForTests(false)
    pane()
    chartSearch().onTypedLocal(['AMD'], { decided: true })
    await flush()
    expect(published).toEqual([['NVDA', 'AMD']])
  } finally { raf.mockRestore() }
})

// ⭐ (2026-12-17, ../typedLocal typedPredicted) THE GUESS THE SEARCH TELLS IS READ INTO THE DEVICE CACHE (prefetch.deviceAhead) at this
// chart's timeframe and the linked charts', never through the store's own read (deviceWarm) and never named.
// Mutation proof (remote runs): `ahead` not passed to report -> PA1 red; alsoTfs not passed -> PA1 red.
test('PA1 the device lane reads the guess at this timeframe and the linked ones, cache only; CONTROL: no guess, no such read', async () => {
  const need = viewNeed(null, 'D')
  heldRows.mockImplementation(() => need)
  pane({ typedIntentTfs: ['D', '60'] })
  chartSearch().onTypedLocal(['AMD'])
  await flush()
  // (2026-12-17, ../typedLocal TLK1) an undecided top is read at the linked timeframe, cache only: no guess, no other read
  expect(deviceAhead.mock.calls.map((c) => [c[0], c[1]]), 'CONTROL: no guess told').toEqual([['AMD', '60']])
  deviceAhead.mockClear()
  chartSearch().onTypedLocal(['AAP', 'AAPL'], { ahead: 'AAPL' })
  await flush()
  expect(deviceAhead.mock.calls.map((c) => [c[0], c[1]])).toEqual([['AAP', '60'], ['AAPL', 'D'], ['AAPL', '60']])
  expect(deviceWarm.mock.calls.map((c) => c[0]), "the store's own read of the guess").not.toContain('AAPL')
  await wait(SETTLE)
  expect(published.filter(([, t]) => t === 'AAPL'), 'a guess named').toEqual([])
})

// ⭐ (2026-12-21, the mixed-load diag pass: 8 of 47 typed names refused 'covers', every one a W / M pane whose whole series is
// shorter than the view) A SHORT SET WITH NOTHING MORE COMING COVERS THE VIEW: the flip's own exemption (../shadowWhole,
// useDoubleBuffer 'shadow-short'), never a looser one.
//   CW1 a W pane, a short weekly series with no deep history due: named; CONTROL deep history due / unavailable / no rows: not
test('CW1 a short W series with nothing more coming is named; CONTROL: its deep history due, failed, or no rows: not named', async () => {
  const need = viewNeed(null, 'W')
  heldRows.mockImplementation((s) => (s === 'MRVL' ? need - 100 : 0))
  pane({ tf: 'W' })
  chartSearch().onTypedLocal(['MRVL'])
  await wait(SETTLE)
  expect(published, 'a whole short series').toEqual([['NVDA', 'MRVL']])
  expect(deepPending).toHaveBeenCalledWith('MRVL', 'W', expect.anything())
  cleanup(); search.props.length = 0; published.length = 0; standing.v = null
  deepPending.mockImplementation(() => true)
  pane({ tf: 'W' })
  chartSearch().onTypedLocal(['MRVL'])
  await wait(SETTLE)
  expect(published, 'its deep history still due').toEqual([])
  cleanup(); search.props.length = 0
  deepPending.mockImplementation(() => false); deepUnavailable.mockImplementation(() => true)
  pane({ tf: 'W' })
  chartSearch().onTypedLocal(['MRVL'])
  await wait(SETTLE)
  expect(published, 'its deep history failed or shed').toEqual([])
  cleanup(); search.props.length = 0
  deepUnavailable.mockImplementation(() => false); heldRows.mockImplementation(() => 0)
  pane({ tf: 'W' })
  chartSearch().onTypedLocal(['MRVL'])
  await wait(SETTLE)
  expect(published, 'no rows at all').toEqual([])
})
