// ⭐⭐ (2026-11-28, zero-network plan 1.4) THE PANE WARMS THE TYPED TEXT'S LIKELIEST COMPLETIONS. The symbol search reports
// them on every keystroke (SymbolSearch onTypedCandidates); the pane warms all of them (prefetch warmTypedCandidates) and
// gives the TOP one to its typed slot (the typed warm: linked charts, the hidden pane), the pool FIRST so its entry keeps
// the top candidate's fetch alive when the typed slot moves on. The same text told again (the search's own exact match)
// is one intent, not a second warm.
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
const prepAhead = vi.fn(() => null)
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
beforeEach(() => { search.props.length = 0; storeWarm.mockReset(); poolWarm.mockReset(); legacyWarm.mockReset(); prepAhead.mockReset() })
afterEach(() => { cleanup() })

test('every candidate list is warmed as a pool, the pool before the typed slot, and the top one takes the typed slot', async () => {
  const { COVER_ROWS } = await import('../../../data/barStore/coverRows')
  const seq = []
  poolWarm.mockImplementation((syms) => { seq.push(`pool:${syms.join(',')}`) })
  storeWarm.mockImplementation((s) => { seq.push(`typed:${s}`) })
  render(<ChartPane sym="NVDA" tf="D" onTfChange={() => {}} onSymbolChange={vi.fn()} />)
  chartSearch().onTypedCandidates(['AMZN', 'AMD', 'AMAT'])
  expect(seq).toEqual(['pool:AMZN,AMD,AMAT', 'typed:AMZN'])
  expect(poolWarm).toHaveBeenCalledWith(['AMZN', 'AMD', 'AMAT'], 'D', expect.objectContaining({ viewWindow: null }))
  expect(storeWarm).toHaveBeenCalledWith('AMZN', 'D', expect.objectContaining({ cover: COVER_ROWS }))
})

test('the same top candidate is one intent: a new list re-warms the pool, the typed slot is not told again', () => {
  render(<ChartPane sym="NVDA" tf="D" onTfChange={() => {}} onSymbolChange={vi.fn()} />)
  chartSearch().onTypedCandidates(['CRBG', 'CRBN'])
  chartSearch().onTypedCandidates(['CRBG'])
  chartSearch().onTypedIntent('CRBG')            // the search's own exact match of the same text
  expect(poolWarm).toHaveBeenCalledTimes(2)
  expect(storeWarm).toHaveBeenCalledTimes(1)
  chartSearch().onTypedCandidates(['CRM', 'CRWD'])
  expect(storeWarm).toHaveBeenCalledTimes(2)
  expect(storeWarm).toHaveBeenLastCalledWith('CRM', 'D', expect.anything())
})

// (review of #2979) the same text re-typed after a TIMEFRAME change is a new key: warmed again, on the new timeframe
test('a re-type after a timeframe change warms the typed slot again, on the new timeframe', () => {
  const view = render(<ChartPane sym="NVDA" tf="D" onTfChange={() => {}} onSymbolChange={vi.fn()} />)
  chartSearch().onTypedCandidates(['AMZN'])
  chartSearch().onTypedIntent('AMZN')
  view.rerender(<ChartPane sym="NVDA" tf="5" onTfChange={() => {}} onSymbolChange={vi.fn()} />)
  chartSearch().onTypedCandidates(['AMZN'])
  chartSearch().onTypedIntent('AMZN')
  expect(storeWarm.mock.calls.map((c) => `${c[0]} ${c[1]}`)).toEqual(['AMZN D', 'AMZN 5'])
})

// (mutant C5 of #2979 survived the test above: its onTypedIntent re-told the text, so a top that never reset on the
// timeframe change went unseen) a PREFIX several tickers share ('AM') reaches the pane through the candidate list ONLY
// (the search tells onTypedIntent on an exact or unique match): its top must take the typed slot again on the new
// timeframe, so the pool's remembered top resets on a timeframe change, not only on a symbol change
test('a prefix re-typed after a timeframe change, told only as candidates, warms its top again on the new timeframe', () => {
  const view = render(<ChartPane sym="NVDA" tf="D" onTfChange={() => {}} onSymbolChange={vi.fn()} />)
  chartSearch().onTypedCandidates(['AMZN', 'AMD', 'AMAT'])
  view.rerender(<ChartPane sym="NVDA" tf="5" onTfChange={() => {}} onSymbolChange={vi.fn()} />)
  chartSearch().onTypedCandidates(['AMZN', 'AMD', 'AMAT'])
  expect(storeWarm.mock.calls.map((c) => `${c[0]} ${c[1]}`)).toEqual(['AMZN D', 'AMZN 5'])
  expect(poolWarm.mock.calls.map((c) => c[1])).toEqual(['D', '5'])
})

// (2026-11-28, after #2947: charts at any date) a chart the date box sent to a past date reads, on intraday, the window
// ending there: the pane gives the pool THAT window (chart/viewWindow viewWindowOfMemberDate of the member's date), so
// the candidates are warmed at the key the press will read; at the present, or on D/W/M, no window
test('at a date, the pool is given the window the chart reads there (intraday); none at the present or on D', async () => {
  const { PaintMemberContext } = await import('../paintLog')
  const { noteMemberDate } = await import('../viewDate')
  const member = {}
  const pane = (tf) => (
    <PaintMemberContext.Provider value={member}><ChartPane sym="NVDA" tf={tf} onTfChange={() => {}} onSymbolChange={vi.fn()} /></PaintMemberContext.Provider>
  )
  const view = render(pane('5'))
  chartSearch().onTypedCandidates(['AMZN', 'AMD'])
  expect(poolWarm.mock.calls.at(-1)[2]?.viewWindow ?? null).toBe(null)          // at the present: the plain key
  noteMemberDate(member, { rightMs: Date.UTC(2026, 9, 15, 12), width: 120, offset: 0, tf: '5' })
  chartSearch().onTypedCandidates(['AMZN', 'AMD', 'AMAT'])
  const vw = poolWarm.mock.calls.at(-1)[2]?.viewWindow
  expect(vw && new Date(vw.to * 1000).toISOString().slice(0, 10)).toBe('2026-10-15')
  view.rerender(pane('D'))
  chartSearch().onTypedCandidates(['AMZN'])
  expect(poolWarm.mock.calls.at(-1)[2]?.viewWindow ?? null).toBe(null)          // D at a date reads the plain key
  noteMemberDate(member, null)
})

// (review of #2979, F3) the pool warms the key of the session the PANE shows (60m regular vs extended are two keys):
// the pane passes its own EXT setting, never leaves the store to guess from the view-global fallback
const EXT_ON = { extendedHoursShading: true }
const EXT_OFF = { extendedHoursShading: false }
test('the pool is given the session the pane shows: extended on an extended pane, regular hours on a regular one', () => {
  const view = render(<ChartPane sym="NVDA" tf="60" stored={EXT_ON} onStore={() => {}} onTfChange={() => {}} onSymbolChange={vi.fn()} />)
  chartSearch().onTypedCandidates(['AMZN', 'AMD'])
  expect(poolWarm).toHaveBeenLastCalledWith(['AMZN', 'AMD'], '60', expect.objectContaining({ showExtended: true }))
  view.unmount()
  render(<ChartPane sym="NVDA" tf="60" stored={EXT_OFF} onStore={() => {}} onTfChange={() => {}} onSymbolChange={vi.fn()} />)
  chartSearch().onTypedCandidates(['AMZN', 'AMD'])
  expect(poolWarm).toHaveBeenLastCalledWith(['AMZN', 'AMD'], '60', expect.objectContaining({ showExtended: false }))
})

test('CONTROL: other text told through onTypedIntent still takes the typed slot', () => {
  render(<ChartPane sym="NVDA" tf="D" onTfChange={() => {}} onSymbolChange={vi.fn()} />)
  chartSearch().onTypedCandidates(['AMZN'])
  chartSearch().onTypedIntent('AMD')
  expect(storeWarm.mock.calls.map((c) => c[0])).toEqual(['AMZN', 'AMD'])
})

// ⛔ (date-flip item 3, 2026-11-28) AT A MEMBER DATE THE TYPED WARM ASKS THE ROWS BACK THROUGH THE DATE: a D chart at
// 1/3/2006 needs every row since then plus the frame (paintLog viewNeed with the timeframe), so the typed key's deep
// history joins while the member types and Enter can flip to a shadow that covers the dated view
test('at a member date the typed warm asks the dated need (rows back through the date), not the view span', async () => {
  const { PaintMemberContext, noteMemberView, viewNeed } = await import('../paintLog')
  const { noteMemberDate } = await import('../viewDate')
  const { COVER_ROWS } = await import('../../../data/barStore/coverRows')
  const member = {}
  noteMemberView(member, 131)
  noteMemberDate(member, { rightMs: Date.parse('2006-01-03T12:00:00Z'), offset: 0.5, width: 131, tf: 'D' })
  render(<PaintMemberContext.Provider value={member}><ChartPane sym="NVDA" tf="D" onTfChange={() => {}} onSymbolChange={vi.fn()} /></PaintMemberContext.Provider>)
  chartSearch().onTypedCandidates(['SBGI'])
  const cover = storeWarm.mock.calls.at(-1)[2].cover
  expect(cover, 'the dated need').toBe(viewNeed(member, 'D'))
  expect(cover).toBeGreaterThan(COVER_ROWS * 5)
})

// (item 3; review of #3093) ...and the hidden pane is told the typed symbol only on rows that cover the DATED view. On D the
// lake carries nothing (lakeJoined resolves false AT ONCE, as in production): the pane waits for the DEEP join, then tells
// it when the rows cover the view or nothing more is coming; a join that timed out still short tells nothing
test('at a member date on D the hidden pane is told only after the deep join lands with covering rows (lakeJoined resolves at once)', async () => {
  const { PaintMemberContext, noteMemberView } = await import('../paintLog')
  const { noteMemberDate } = await import('../viewDate')
  let rows = 1100, more = true, landDeep = null
  heldRows.mockImplementation(() => rows)
  lakeJoined.mockImplementation(() => Promise.resolve(false))                 // production on D: no lake, resolves at once
  deepJoined.mockImplementation(() => new Promise((r) => { landDeep = r }))
  deepPending.mockImplementation(() => more)
  storeWarm.mockImplementation(() => Promise.resolve('warm'))
  const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
  const member = {}
  noteMemberView(member, 131)
  noteMemberDate(member, { rightMs: Date.parse('2006-01-03T12:00:00Z'), offset: 0.5, width: 131, tf: 'D' })
  published.length = 0
  render(<PaintMemberContext.Provider value={member}><ChartPane sym="NVDA" tf="D" onTfChange={() => {}} onSymbolChange={vi.fn()} /></PaintMemberContext.Provider>)
  chartSearch().onTypedCandidates(['SBGI'])
  await flush()
  const told = () => published.some(([c, t]) => c === 'NVDA' && t === 'SBGI')
  expect(told(), 'told on the cover page before the deep join').toBe(false)
  expect(landDeep, 'non-vacuity: the pane waits on the deep join').toBeTypeOf('function')
  rows = 7922; more = false                                                   // the deep join lands: back through 2006
  landDeep(true)
  await flush()
  expect(told()).toBe(true)
  heldRows.mockImplementation(() => 0); lakeJoined.mockImplementation(() => Promise.resolve(false))
  deepJoined.mockImplementation(() => Promise.resolve(true)); deepPending.mockImplementation(() => false)
})
test('...a deep join that timed out still short of the date tells nothing; CONTROL without a date the cover page is told at once', async () => {
  const { PaintMemberContext, noteMemberView } = await import('../paintLog')
  const { noteMemberDate } = await import('../viewDate')
  heldRows.mockImplementation(() => 1100)
  lakeJoined.mockImplementation(() => Promise.resolve(false))
  deepJoined.mockImplementation(() => Promise.resolve(false))                 // timed out
  deepPending.mockImplementation(() => true)                                  // still due
  storeWarm.mockImplementation(() => Promise.resolve('warm'))
  const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
  const run = async (dated) => {
    published.length = 0
    const member = {}
    noteMemberView(member, 131)
    if (dated) noteMemberDate(member, { rightMs: Date.parse('2006-01-03T12:00:00Z'), offset: 0.5, width: 131, tf: 'D' })
    const v = render(<PaintMemberContext.Provider value={member}><ChartPane sym="NVDA" tf="D" onTfChange={() => {}} onSymbolChange={vi.fn()} /></PaintMemberContext.Provider>)
    chartSearch().onTypedCandidates(['SBGI'])
    await flush()
    v.unmount()
    return published.some(([c, t]) => c === 'NVDA' && t === 'SBGI')
  }
  expect(await run(true), 'told on a page short of the date after a timed-out join').toBe(false)
  expect(await run(false), 'CONTROL: no date, the page covers the view').toBe(true)
  heldRows.mockImplementation(() => 0); deepJoined.mockImplementation(() => Promise.resolve(true)); deepPending.mockImplementation(() => false)
})

// ⭐ (2026-12-09) a D/W/M chart runs Enter's own daily prepare for the typed text's top name while the member types
// (prefetch prepareTypedDaily, one per symbol), at the view's cover and on Enter's key (no session); an intraday chart does not
test('a D/W/M chart starts the daily prepare ahead of Enter for the top name; an intraday chart does not', async () => {
  const { COVER_ROWS } = await import('../../../data/barStore/coverRows')
  const v = render(<ChartPane sym="NVDA" tf="W" onTfChange={() => {}} onSymbolChange={vi.fn()} />)
  chartSearch().onTypedCandidates(['AMZN', 'AMD'])
  expect(prepAhead).toHaveBeenCalledTimes(1)
  expect(prepAhead).toHaveBeenCalledWith('AMZN', 'W', { cover: COVER_ROWS, originGate: null })
  chartSearch().onTypedCandidates(['AMD', 'AMZN'])                       // the top name moved
  expect(prepAhead).toHaveBeenLastCalledWith('AMD', 'W', expect.objectContaining({ cover: COVER_ROWS }))
  v.rerender(<ChartPane sym="NVDA" tf="5" onTfChange={() => {}} onSymbolChange={vi.fn()} />)
  prepAhead.mockClear()
  chartSearch().onTypedCandidates(['CRM'])
  expect(storeWarm, 'NON-VACUITY: the intraday chart warmed the top name').toHaveBeenLastCalledWith('CRM', '5', expect.anything())
  expect(prepAhead).not.toHaveBeenCalled()
})

// (2026-12-11) THE TEXT'S ORIGIN GATE REACHES THE WARMS (SymbolSearch `{ originGate }`; prefetch warmTypedSymbol /
// prepareTypedDaily ask the origin once it opens). The same top name for a NEW text (a new gate) is warmed again on that
// gate; the same text told twice (one gate) is one intent.
test('CP-G the gate goes to the typed warm and the daily prepare; a new gate re-warms the same name, the same gate does not', async () => {
  const g1 = new Promise(() => {})
  const g2 = new Promise(() => {})
  render(<ChartPane sym="NVDA" tf="W" onTfChange={() => {}} onSymbolChange={vi.fn()} />)
  chartSearch().onTypedCandidates(['AMZN', 'AMD'], { originGate: g1 })
  expect(storeWarm).toHaveBeenLastCalledWith('AMZN', 'W', expect.objectContaining({ originGate: g1 }))
  expect(prepAhead).toHaveBeenLastCalledWith('AMZN', 'W', expect.objectContaining({ originGate: g1 }))
  chartSearch().onTypedIntent('AMZN', { originGate: g1 })
  expect(storeWarm, 'the same text, one gate: one intent').toHaveBeenCalledTimes(1)
  chartSearch().onTypedCandidates(['AMZN', 'AMD'], { originGate: g2 })
  expect(storeWarm).toHaveBeenCalledTimes(2)
  expect(storeWarm).toHaveBeenLastCalledWith('AMZN', 'W', expect.objectContaining({ originGate: g2 }))
})
