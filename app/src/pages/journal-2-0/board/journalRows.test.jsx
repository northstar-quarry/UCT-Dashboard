/**
 * The lists of a Journal board name their rows to its chart ahead of the click (2026-12-30; components/chart/boardRows.js, BoardRowsLane.jsx). The real lists
 * and the real chart card; the chart in it is a stand-in that says what the card tells it: the stock shown and the one to be drawn ahead, each with its lines
 * and its marked day. (journalRows.realChart.test.jsx has the real chart.)
 *   J1 a trade the mouse rests on is next, with its own lines and day, on the chart's timeframe; nothing is picked, no row lit, the chart as it was; and so
 *      is a holding, in the list and in the table
 *   J2 a row crossed, or left before the rest, names nothing
 *   J3 a list drawn anew under a mouse at rest: the row that stands there now is named; not when a key or a press did it and the mouse has not moved
 *   J4 a click on a row nobody named (a key, a finger): the chart switches in the click itself, with the trade's lines
 *   J5 no chart that follows: the rows say nothing of a chart, and nothing is named
 *   J6 two charts: each is named the row for the stock it shows, on its own timeframe; two on one stock ask once; a pinned one hears nothing
 *   J7 the switch off: today's calls in today's order, whatever the mouse did; the same under the server's chart speed kill
 *   J8 an option is its underlying, with no lines
 *   J9 a symbol typed into the chart is what a row is named to, and the row picked before takes the chart back
 *   J10 two trades in one stock: the marks are those of the row under the mouse, and of the row clicked
 *   J11 the symbol's link, the setup and the menu in a row name nothing
 *   J12 a finger names nothing and asks for nothing; no row says both what it opens and what it picks, so bars are asked for once
 *   J13 a phone's chart hears nothing
 *   J14 a journal sorted by symbol: rows of the stock drawn ahead that the mouse only crosses draw nothing; the one it stays on does, once, and one clicked
 *      before the rest is on the chart with its own lines from the first
 *   J15 a ticker typed into the chart after its row was under the mouse is drawn ahead without that trade's lines
 * Mutation proof: the ears not on the board, the lane not there -> J1 red; offer dropped -> J1, J10 red; the row's own words read off its name -> J8 red;
 * `own` in pickUnder dropped -> J11 red; the mouse not asked for -> J12 red; follow dropped (the effect alone) -> J4 red; the switch taken as on -> J7 red; the switch off until asked for -> J1 red;
 * a layer told at the row, not at the rest -> J14 red; a typed ticker not told -> J15 red; pinned or phone not looked at -> J6, J13 red; speaks always true -> J6 red; the last pick as the centre -> J9 red; `toChart` not asked in a list -> J5 red.
 */
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const st = vi.hoisted(() => ({ killed: false, positions: [], asked: [], log: [], hosts: {} }))
vi.mock('../../../lib/chartSpeed', async orig => ({ ...(await orig()), chartSpeedKilled: () => st.killed }))
vi.mock('../../../utils/barsWarm', async orig => ({ ...(await orig()), prefetchBarOnIntent: (sym, tf) => { st.asked.push(`${sym} ${tf}`) } }))
vi.mock('../../../hooks/usePreferences', () => { const it = { prefs: {}, loading: false, setPrefMerged: () => {} }; return { default: () => it } })
vi.mock('../../../components/chart/pane/useFollowMainChart', () => { const it = { withMain: w => w, splitOpts: o => o }; return { default: () => it } })
vi.mock('../../../components/CompanyLogo', () => ({ default: () => null }))
vi.mock('../../../hooks/handoffGroups', async orig => { const real = await orig(); return { ...real, beginGroupSwitch: (store, key, sym) => { st.log.push(`switch ${sym}`); return real.beginGroupSwitch(store, key, sym) } } })
vi.mock('../../charts/mobile/MobileChartsApp', () => ({ default: () => <p>the phone chart</p> }))
vi.mock('../lib/useTradeInk', () => { const ink = { entry: 'gold', exit: 'grey', stop: 'red', loss: 'red', flat: 'grey' }; return { default: () => ink } })
vi.mock('../hooks/useJ2Positions', () => ({ default: () => ({ positions: st.positions, isLoading: false }) }))
vi.mock('../hooks/useHoldingsSparklines', () => ({ default: () => ({ closes: {}, loading: false }) }))
vi.mock('../hooks/useThesisChips', () => ({ default: () => ({ chips: {} }) }))
vi.mock('../hooks/usePlanGrade', async orig => ({ ...(await orig()), usePlanStatuses: () => ({ statuses: {} }) }))
vi.mock('../../charts/WidgetHost', async () => {
  const { useContext, useEffect, useState, useSyncExternalStore } = await import('react')
  const [{ WorkspaceContext }, { ChartHostOverlayContext }, { nextShadowSym }, { subscribeScanNeighbors }] = await Promise.all([
    import('../../charts/WorkspaceContext'), import('../../charts/widgets/chartHostOverlay'), import('../../../components/chart/doubleBuffer'), import('../../../components/chart/neighborFrames')])
  return { default: function Host({ widget }) {
    const ws = useContext(WorkspaceContext), over = useContext(ChartHostOverlayContext)
    const sym = useSyncExternalStore(ws.groupSymsStore.subscribe, () => ws.groupSymsStore.get().A)
    const [, again] = useState(0)
    useEffect(() => subscribeScanNeighbors(() => again(n => n + 1)), [])
    const said = s => (s ? [s, (over.priceLinesFor(s) || []).map(x => `${x.title} ${x.price}`).join(', '), over.markDayFor ? over.markDayFor(s) : ws.markDay] : null)
    st.hosts[widget.id.slice(8)] = { ws, over, front: said(sym), ahead: said(nextShadowSym(sym)) }
    st.log.push(`draw ${said(sym)?.join(' | ')}`)
    return null
  } }
})

import JournalChart from './JournalChart'
import HoldingsList from '../components/HoldingsList'
import PositionsTable from '../components/PositionsTable'
import TradesTable from '../components/TradesTable'
import { BoardChartContext, createPickStore } from '../lib/boardChart'
import { positionChoices } from '../lib/positionChoices'
import { POSITIONS_COLUMNS } from '../lib/positionColumns'
import { TRADE_COLUMNS } from '../lib/tradeLog'
import { __setListPressForTests } from '../../../components/chart/listPressSwitch'
import { __resetScanForTests, __setNeighborFramesForTests, publishTypedNext, typedNextFor } from '../../../components/chart/neighborFrames'
import { __resetPressBoardForTests } from '../../../components/chart/pressBoard'
import { __resetPressRenderForTests } from '../../../components/chart/boardVisibility'
import { __resetPressClockForTests } from '../../../lib/pressClock'
import { ROW_HOVER_WARM_MS } from '../../../components/chart/useRowAsk'

const T = (id, symbol, entryDate, entryPrice, exitPrice, more) => ({ id, symbol, side: 'Long', shares: 10, entryDate, exitDate: '2026-12-01', entryPrice, exitPrice, pnlDollar: 10, pnlDollarNet: 10, result: 'Win', setup: 'VCP', ...more })
const TRADES = [T('t1', 'AMD', '2026-10-20', 88, 95), T('t2', 'AMD', '2026-11-02', 91, 86), T('t3', 'ARM', '2026-10-21', 70, 84),
  T('t4', 'TSLA Jan 15 $300C', '2026-10-22', 4, 6, { isOption: true, underlying: 'TSLA' })]
const HELD = [{ id: 'h1', symbol: 'NVDA', side: 'Long', shares: 60, entryPrice: 100, stopPrice: 92, entryDate: '2026-11-10' }, { id: 'h2', symbol: 'ARM', side: 'Long', shares: 5, entryPrice: 80, stopPrice: 75, entryDate: '2026-11-11' }]
const menu = p => positionChoices(p, { acts: {} })
const Trades = ({ trades = TRADES }) => <TradesTable trades={trades} columns={TRADE_COLUMNS} setups={['VCP']} onSetup={() => {}} hrefOf={t => `/trade/${t.id}`} onOption={() => {}} />

let store, page
const ui = (list, { charts = [{ id: 'c1' }], follows = true } = {}) => (
  <SWRConfig value={{ provider: () => new Map() }}><MemoryRouter><BoardChartContext.Provider value={{ store, follows }}>
    <div data-jboard="">{list}{charts.map(c => <JournalChart key={c.id} {...c} />)}</div>
  </BoardChartContext.Provider></MemoryRouter></SWRConfig>)
const wait = ms => act(() => new Promise(r => setTimeout(r, ms)))
const board = async (list = <Trades />, opts) => { page = render(ui(list, opts)); await wait(20); st.log.length = 0 }
const on = v => { if (v == null) localStorage.removeItem('uct.listPress.journal'); else localStorage.setItem('uct.listPress.journal', v); __setListPressForTests('journal', null) }

beforeEach(() => {
  Object.assign(st, { killed: false, positions: HELD, asked: [], log: [], hosts: {} }); localStorage.clear(); on(null); store = createPickStore()      // (nothing set: it is on by default)
  __setNeighborFramesForTests(true); __resetScanForTests(); __resetPressBoardForTests(); __resetPressRenderForTests(); __resetPressClockForTests()
})
afterEach(async () => { await wait(20); cleanup(); __setNeighborFramesForTests(null); __setListPressForTests('trades', null); on(null) })

const row = id => document.querySelector(`[data-picks-chart*='"id":"${id}"']`)
const pointer = (type, el, init = {}) => {      // (jsdom's pointer events may carry no kind of pointer of their own)
  const e = createEvent[type](el, { bubbles: true, button: 0, clientX: 40, clientY: 40, ...init })
  for (const [k, v] of Object.entries({ pointerType: 'mouse', button: 0, ...init })) if (e[k] !== v) Object.defineProperty(e, k, { value: v })
  act(() => { fireEvent(el, e) })
}
const spot = el => el.querySelector('td:nth-child(2)') || el      // a figure in the row, or the button that covers it
const rest = async (el, init) => { pointer('pointerOver', el, init); await wait(ROW_HOVER_WARM_MS + 60) }
const chart = (id = 'c1') => st.hosts[id]
const NVDA = ['NVDA', 'Entry 100, Stop 92', null]

describe('a row of a list beside the chart', () => {
  it.each([
    ['a trade', () => <Trades />, 't1', ['AMD', 'In 88, Out 95', '2026-10-20']],
    ['a holding in the list', () => <HoldingsList positions={HELD} />, 'h2', ['ARM', 'Entry 80, Stop 75', '2026-11-11']],
    ['a holding in the table', () => <PositionsTable positions={HELD} accountSize={1e5} columns={POSITIONS_COLUMNS} />, 'h2', ['ARM', 'Entry 80, Stop 75', '2026-11-11']],
  ])('J1 %s the mouse rests on is drawn ahead, and nothing is picked', async (_what, list, id, ahead) => {
    await board(list())
    expect([chart().front, chart().ahead]).toEqual([NVDA, null])
    act(() => { chart().ws.setGroupTf('A', '60') })
    await rest(spot(row(id)))
    expect([chart().front, chart().ahead]).toEqual([NVDA, ahead])
    expect(st.asked).toEqual([`${ahead[0]} 60`])
    expect([store.get(), document.querySelector('[data-on-chart]'), st.log.filter(x => x.startsWith('switch'))]).toEqual([null, null, []])
    fireEvent.click(spot(row(id)))
    expect([chart().front, store.get().id, document.querySelectorAll('[data-on-chart]').length]).toEqual([ahead, id, 1])
  })

  it('J2 a row crossed, or left before the rest, is not named', async () => {
    await board()
    for (const id of ['t1', 't3']) { pointer('pointerOver', spot(row(id))); await wait(20) }
    pointer('pointerOver', document.querySelector('thead th'))
    await wait(ROW_HOVER_WARM_MS + 60)
    pointer('pointerOver', spot(row('t1'))); await wait(20)
    act(() => { fireEvent(document.querySelector('[data-jboard]'), createEvent.pointerLeave(document.querySelector('[data-jboard]'))) })
    await wait(ROW_HOVER_WARM_MS + 60)
    expect([chart().ahead, st.asked]).toEqual([null, []])
    await rest(spot(row('t3')))
    expect(chart().ahead?.[0], 'CONTROL').toBe('ARM')
  })

  it('J3 a list drawn anew under a mouse at rest', async () => {
    await board()
    await rest(spot(row('t1')))
    page.rerender(ui(<Trades trades={[TRADES[2]]} />))
    expect(row('t1')).toBe(null)
    await rest(spot(row('t3')))      // (the browser says over which row the still mouse is now)
    expect(chart().ahead).toEqual(['ARM', 'In 70, Out 84', '2026-10-21'])
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' })) })
    page.rerender(ui(<Trades trades={[TRADES[1]]} />))
    await rest(spot(row('t2')))
    expect(chart().ahead[0], 'a key moved the row under it').toBe('ARM')
    pointer('pointerOver', document.querySelector('thead th'))
    await rest(spot(row('t2')), { clientX: 90 })
    expect(chart().ahead, 'CONTROL: the mouse moved onto it').toEqual(['AMD', 'In 91, Out 86', '2026-11-02'])
  })

  it.each([
    ['a key', () => <HoldingsList positions={HELD} />, 'h2', el => { act(() => el.focus()); fireEvent.click(el, { detail: 0 }) }, 'ARM | Entry 80, Stop 75 | 2026-11-11'],
    ['a finger', () => <Trades />, 't3', el => { pointer('pointerOver', spot(el), { pointerType: 'touch' }); pointer('pointerDown', spot(el), { pointerType: 'touch' }); fireEvent.click(spot(el)) }, 'ARM | In 70, Out 84 | 2026-10-21'],
  ])('J4 a row nobody named, clicked with %s, switches the chart in the click', async (_what, list, id, click, drawn) => {
    await board(list())
    click(row(id))
    expect(st.log[0]).toBe('switch ARM')
    expect(new Set(st.log.slice(1)), 'drawn with the lines from the first').toEqual(new Set([`draw ${drawn}`]))
    expect([typedNextFor('NVDA'), st.asked]).toEqual([null, []])
  })

  it('J5 with no chart that follows it says nothing of one', async () => {
    await board(<><Trades /><HoldingsList positions={HELD} /><PositionsTable positions={HELD} accountSize={1e5} columns={POSITIONS_COLUMNS} /></>, { charts: [], follows: false })
    expect(document.querySelectorAll('[data-book-row]').length).toBe(8)
    expect(document.querySelector('[data-picks-chart]')).toBe(null)
    for (const el of document.querySelectorAll('[data-book-row]')) await rest(spot(el))
    expect(st.asked).toEqual([])
  })

  it('J6 two charts are named the row for what each shows, and a pinned one is not', async () => {
    await board(undefined, { charts: [{ id: 'c1' }, { id: 'c2' }, { id: 'c3', pinned: true }] })
    act(() => { chart('c2').ws.setGroupTf('A', 'W') })
    await rest(spot(row('t1')))
    expect([chart('c1').ahead?.[0], st.asked.sort()], 'both on one stock: one asks, for both').toEqual(['AMD', ['AMD D', 'AMD W']])
    act(() => { chart('c2').ws.setGroupSym('A', 'SPY'); chart('c3').ws.setGroupSym('A', 'QQQ') })
    st.asked.length = 0
    await rest(spot(row('t3')), { clientX: 60 })
    const ahead = ['ARM', 'In 70, Out 84', '2026-10-21']
    expect([chart('c1').ahead, chart('c2').ahead, chart('c3').ahead, st.asked.sort()]).toEqual([ahead, ahead, null, ['ARM D', 'ARM W']])
    fireEvent.click(spot(row('t3')))
    expect(['c1', 'c2', 'c3'].map(id => chart(id).front[0])).toEqual(['ARM', 'ARM', 'QQQ'])
  })

  it.each([['its switch at 0', '0', false], ["the server's kill", '1', true]])('J7 %s: what a row does today', async (_what, v, killed) => {
    st.killed = killed; on(v)
    await board()
    await rest(spot(row('t1'))); pointer('pointerDown', spot(row('t1'))); await wait(60)
    expect([chart().ahead, st.asked, st.log, 'markDayFor' in chart().over]).toEqual([null, [], [], false])
    fireEvent.click(spot(row('t1')))
    // the board renders with the row picked, and the chart follows from an effect
    expect(st.log).toEqual(OFF)
    expect(chart().front).toEqual(['AMD', 'In 88, Out 95', '2026-10-20'])
  })

  it('J8 an option is its underlying, with no lines of its own', async () => {
    await board()
    await rest(spot(row('t4')))
    expect(chart().ahead).toEqual(['TSLA', '', '2026-10-22'])
  })

  it('J9 a row is named to the symbol typed into the chart, and one picked before takes the chart back', async () => {
    await board()
    fireEvent.click(spot(row('t1')))
    act(() => { chart().ws.setGroupSym('A', 'SPY') })
    expect(chart().front).toEqual(['SPY', '', null])
    await rest(spot(row('t1')), { clientX: 60 })
    expect([chart().ahead, typedNextFor('AMD')]).toEqual([['AMD', 'In 88, Out 95', '2026-10-20'], null])
    fireEvent.click(spot(row('t1')))
    expect(chart().front).toEqual(['AMD', 'In 88, Out 95', '2026-10-20'])
  })

  it('J10 of two trades in one stock, the one under the mouse, then the one clicked', async () => {
    await board()
    await rest(spot(row('t1')))
    expect(chart().ahead[1]).toBe('In 88, Out 95')
    await rest(spot(row('t2')), { clientX: 60 })
    expect(chart().ahead).toEqual(['AMD', 'In 91, Out 86', '2026-11-02'])
    fireEvent.click(spot(row('t2')))
    expect(chart().front).toEqual(['AMD', 'In 91, Out 86', '2026-11-02'])
    await rest(spot(row('t1')), { clientX: 80 })
    expect(chart().front, 'the stock is on screen: a mouse on its other trade changes nothing').toEqual(['AMD', 'In 91, Out 86', '2026-11-02'])
    st.log.length = 0
    fireEvent.click(spot(row('t1')))
    expect([chart().front, st.log.filter(x => x.startsWith('switch'))]).toEqual([['AMD', 'In 88, Out 95', '2026-10-20'], []])
    // from there to another stock: the chart that goes keeps the trade it was picked for, whatever row of it the mouse was on since
    await rest(spot(row('t2')), { clientX: 60 })
    await rest(spot(row('t3')), { clientX: 90 })
    fireEvent.click(spot(row('t3')))
    expect(chart().over.priceLinesFor('AMD').map(x => x.price)).toEqual([88, 95])
  })

  it('J11 what has a use of its own in a row names nothing', async () => {
    await board(<><Trades /><HoldingsList positions={HELD} choicesFor={menu} /><PositionsTable positions={HELD} accountSize={1e5} columns={POSITIONS_COLUMNS} choicesFor={menu} /></>)
    const own = [...document.querySelectorAll('[data-book-row] a, [data-book-row] button')].filter(el => !el.dataset.picksChart)
    expect(own.length, 'NON-VACUITY: links, setups and menus').toBeGreaterThanOrEqual(4 + 3 + 4 + 4)
    for (const el of own) { await rest(el, { clientX: 40 + own.indexOf(el) * 9 }); pointer('pointerDown', el); await wait(30) }
    expect([chart().ahead, st.asked]).toEqual([null, []])
  }, 30_000)

  it('J12 a finger names nothing, and a row says one thing: what it opens, or what it picks', async () => {
    localStorage.setItem('uct.listPress.trades', '1'); __setListPressForTests('trades', null)
    const mouse = window.matchMedia
    window.matchMedia = q => ({ matches: /hover: hover/.test(q), media: q, addEventListener() {}, removeEventListener() {} })
    try {
      await board(<><Trades /><HoldingsList positions={HELD} /></>)
      await wait(300)
      expect(document.querySelector('[data-opens-chart][data-picks-chart], [data-opens-chart] [data-picks-chart]')).toBe(null)
      for (const id of ['t1', 'h2']) { await rest(spot(row(id)), { pointerType: 'touch' }); pointer('pointerDown', spot(row(id)), { pointerType: 'touch' }); await wait(60) }
      expect([chart().ahead, st.asked]).toEqual([null, []])
      await wait(1100)
      await rest(spot(row('t1')), { clientX: 70 })
      expect([chart().ahead?.[0], st.asked]).toEqual(['AMD', ['AMD D']])
    } finally { window.matchMedia = mouse }
  })

  it("J13 a phone's chart hears nothing", async () => {
    await board(undefined, { charts: [{ id: 'c1', phone: true }] })
    await screen.findByText('the phone chart')
    await rest(spot(row('t1')))
    expect([typedNextFor('NVDA'), st.asked]).toEqual([null, []])
  })

  it('J14 rows of the stock drawn ahead that the mouse only crosses draw nothing', async () => {
    const many = Array.from({ length: 16 }, (_, i) => T(`m${i}`, 'AMD', `2026-10-${10 + i}`, 80 + i, 95))
    await board(<Trades trades={many} />)
    const said = i => ['AMD', `In ${80 + i}, Out 95`, `2026-10-${10 + i}`]
    await rest(spot(row('m0')))
    expect(chart().ahead).toEqual(said(0))
    await wait(100); st.log.length = 0
    for (let i = 1; i < 16; i++) { pointer('pointerOver', spot(row(`m${i}`)), { clientY: 40 + 20 * i }); if (i < 15) await wait(20) }
    expect([st.log, chart().ahead], 'fifteen crossed').toEqual([[], said(0)])
    const all = document.querySelector('[data-jboard]')
    act(() => { fireEvent(all, createEvent.pointerLeave(all)) })
    await wait(ROW_HOVER_WARM_MS + 60)
    expect(st.log, 'the mouse left the board before the rest').toEqual([])
    pointer('pointerOver', spot(row('m15')), { clientY: 340 })
    await wait(ROW_HOVER_WARM_MS + 60)
    expect([st.log.length, chart().ahead], 'the last one stayed on').toEqual([1, said(15)])
    pointer('pointerOver', spot(row('m7')), { clientY: 90 })
    fireEvent.click(spot(row('m7')))
    expect(chart().front).toEqual(said(7))
    expect(new Set(st.log.filter(x => x.startsWith('draw AMD'))), 'clicked before the rest: its own lines from the first').toEqual(new Set([`draw ${said(7).join(' | ')}`]))
  })

  it('J15 a ticker typed into the chart is not the trade the mouse was on', async () => {
    await board()
    await rest(spot(row('t1')))
    expect(chart().ahead).toEqual(['AMD', 'In 88, Out 95', '2026-10-20'])
    act(() => { publishTypedNext('NVDA', 'AMD') })      // (the chart's own search)
    expect(chart().ahead).toEqual(['AMD', '', null])
    act(() => { chart().ws.setGroupSym('A', 'AMD') })
    expect(chart().front).toEqual(['AMD', '', null])
  })
})
/** (J7) as it was before any of this: the card is drawn for the pick with the old stock in it, then the effect switches it. */
const OFF = ['draw NVDA | Entry 100, Stop 92 | ', 'switch AMD', 'draw AMD | In 88, Out 95 | 2026-10-20']
