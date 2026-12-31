// (2026-12-30, the chart-speed sprint) A HIDDEN CHART DRAWS FIRST, ITS HEADER'S QUESTIONS LEAVE RIGHT AFTER (sideAfterDraw.js):
//   SD1 on a hidden layer the five side reads are not sent in the task that draws the ticker; one frame later each is, once
//   SD2 on the shown layer, and on a chart with no layers, they are sent in that task
//   SD3 anything else on a hidden layer (bars, prices, a list's own reads) is sent in that task
//   SD4 while a read waits it is LOADING, as a sent one is: the listing date reads PENDING, never "none"
//   SD5 the layer shown meanwhile (Enter): the reads still leave, once; a read the browser already holds never waits
//   SD6 a failed read is an error, as before
//   SD7 a second ticker inside the wait: the first one's answer is kept as its own and never shown for the second
//   SD8 the switch: on with no key; '0' off; the server's kill off over a member's own '1'
//   SD9 the leveraged family read OUTSIDE its layer (ChartWidget's menu rows) waits with the layer it is read for
//   SD11 TYPED TICKERS ONLY: a hidden layer on a list row, or on a row the list named, asks in that task
//   SD10 the same `use` for the same layer, and never undefined (the middleware of the config around it survives)
import { render, act, renderHook } from '@testing-library/react'
import { useMemo } from 'react'
import useSWR, { SWRConfig } from 'swr'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { __resetChartSpeedForTests, CHART_SPEED_COOKIE } from '../../lib/chartSpeed'
import { useChartDelisted, useChartSingleStockEtfs, useChartTickerMeta, useChartTickerIpo, useChartSnapshot } from './restedReaders'
import { tickerMetaKey } from '../../hooks/tickerMetaKey'
import { tickerIpoKey } from '../../hooks/tickerIpoKey'
import { delistedKey } from '../../hooks/delistedKey'
import { singleStockEtfsKey } from '../../hooks/singleStockEtfsKey'
import { snapshotKey } from '../../hooks/fundamentalSnapshotKey'
import { __resetRestGate } from '../../lib/symbolPace'
import { publishTypedNext, __setNeighborFramesForTests } from './neighborFrames'
import { sideAfterDraw, sideAfterDrawOn, isSideRead, PRESS_SIDE_AFTER_DRAW_KEY, __setSideAfterDrawForTests } from './sideAfterDraw'

const KEYS = [tickerMetaKey, tickerIpoKey, delistedKey, singleStockEtfsKey, snapshotKey]
const handle = (state) => ({ layer: true, state })
const cookie = (v) => { document.cookie = v === null ? `${CHART_SPEED_COOKIE}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/` : `${CHART_SPEED_COOKIE}=${v}; path=/` }

let sent
let answer
const sentFor = (sym) => sent.filter((u) => u.includes(`/${sym}`) || u.includes(`=${sym}`))
beforeEach(() => {
  vi.useFakeTimers()
  sent = []; answer = {}
  vi.stubGlobal('fetch', vi.fn((url) => { sent.push(String(url)); return new Promise((ok, no) => { answer[String(url)] = { ok: (j) => ok({ ok: true, status: 200, json: async () => j }), no } }) }))
  localStorage.clear(); __resetRestGate(); __setSideAfterDrawForTests(null); __setNeighborFramesForTests(true)
})
afterEach(() => { publishTypedNext('FRONT', null); __setNeighborFramesForTests(null); cookie(null); __resetChartSpeedForTests(); __setSideAfterDrawForTests(null); localStorage.clear(); vi.unstubAllGlobals(); vi.useRealTimers() })

/** the search names `sym` as the ticker the next Enter shows, for the charts on FRONT */
const typed = (sym) => publishTypedNext('FRONT', sym, { decided: true })

const seen = {}
function Five({ sym }) {
  seen.meta = useChartTickerMeta(sym); seen.ipo = useChartTickerIpo(sym); seen.delisted = useChartDelisted(sym)
  seen.family = useChartSingleStockEtfs(sym); seen.snap = useChartSnapshot(sym)
  return null
}
function Other({ sym }) { useSWR(`/api/bars/${sym}?tf=D`, (u) => fetch(u)); useSWR(`/api/ticker-tags/${sym}`, (u) => fetch(u)); useSWR(['px', sym], () => fetch(`/api/live-prices?tickers=${sym}`)); return null }
function Layer({ vis, children }) {
  const value = useMemo(() => ({ use: sideAfterDraw(vis) }), [vis])
  return <SWRConfig value={value}>{children}</SWRConfig>
}
// (one page: one cache for every render of a test)
const page = () => { const cache = new Map(); const cfg = { provider: () => cache }; return (vis, kids) => <SWRConfig value={cfg}><Layer vis={vis}>{kids}</Layer></SWRConfig> }
const FRAME = 40
const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

describe('a hidden chart\'s side reads leave after its drawing', () => {
  it('SD1 hidden: none in the drawing\'s own task, each of the five once a frame later', async () => {
    const ui = page(), vis = handle('hidden')
    typed('NVDA')
    render(ui(vis, <Five sym="NVDA" />))
    expect(sent, 'a side read was sent while the hidden chart was being drawn').toEqual([])
    await wait(FRAME)
    expect([...sent].sort()).toEqual(KEYS.map((k) => k('NVDA')).sort())
    await wait(2000)
    expect(sentFor('NVDA'), 'a side read was sent twice').toHaveLength(5)
  })

  it('SD2 shown, or no layers at all: in the same task', () => {
    const ui = page()
    typed('AMD')
    const a = render(ui(handle('visible'), <Five sym="AMD" />))
    expect(sentFor('AMD'), 'the shown chart\'s reads waited').toHaveLength(5)
    a.unmount()
    typed('AVGO')
    render(page()(null, <Five sym="AVGO" />))
    expect(sentFor('AVGO'), 'the reads of a chart with no layers waited').toHaveLength(5)
  })

  it('SD3 the bars, the prices and every other read of a hidden chart leave as they did', () => {
    typed('TSLA')
    render(page()(handle('hidden'), <Other sym="TSLA" />))
    expect(sentFor('TSLA')).toEqual(['/api/bars/TSLA?tf=D', '/api/ticker-tags/TSLA', '/api/live-prices?tickers=TSLA'])
    for (const k of KEYS) expect(isSideRead(k('TSLA')), String(k('TSLA'))).toBe(true)
    for (const k of ['/api/bars/TSLA', '/api/ticker-tags/TSLA', '/api/live-prices?tickers=TSLA', '/api/research/snapshot-batch?tickers=TSLA', '/api/quotes', null, ['a']]) expect(isSideRead(k), String(k)).toBe(false)
  })

  it('SD4 while it waits a read is loading, exactly as one already sent', async () => {
    typed('CRWV')
    render(page()(handle('hidden'), <Five sym="CRWV" />))
    expect(sent).toEqual([])
    expect(seen.ipo.pending, 'the chart was told there is no listing date').toBe(true)
    expect(seen.snap.isLoading).toBe(true)
    await wait(FRAME)
    expect(seen.ipo.pending).toBe(true)
    await act(async () => { answer[tickerIpoKey('CRWV')].ok({ list_date: '2025-03-28', first_trade_final: true }) })
    expect(seen.ipo.list_date).toBe('2025-03-28')
  })

  it('SD5 shown before they left: they leave all the same, once; a read already held shows at once', async () => {
    const ui = page(), vis = handle('hidden')
    typed('COIN')
    const r = render(ui(vis, <Five sym="COIN" />))
    expect(sentFor('COIN')).toEqual([])
    vis.state = 'visible'
    r.rerender(ui(vis, <Five sym="COIN" />))
    await wait(FRAME)
    expect(sentFor('COIN')).toHaveLength(5)
    await act(async () => { answer[delistedKey('COIN')].ok({ delisted: true, name: 'Coin Co' }) })
    vis.state = 'hidden'
    r.rerender(ui(vis, <Five sym="HOOD" />))
    r.rerender(ui(vis, <Five sym="COIN" />))
    expect(seen.delisted?.name, 'an answer already held was not shown at once').toBe('Coin Co')
  })

  it('SD6 a read that fails is an error, as before', async () => {
    const got = {}
    const Fails = () => { const r = useSWR('/api/delisted/FAIL', () => { throw new Error('no') }, { shouldRetryOnError: false }); got.error = r.error; return null }
    typed('FAIL')
    render(page()(handle('hidden'), <Fails />))
    expect(got.error).toBeUndefined()
    await wait(FRAME)
    expect(got.error?.message).toBe('no')
  })

  it('SD7 a second ticker inside the wait: the first one\'s answers are never shown for the second', async () => {
    const ui = page(), vis = handle('hidden')
    typed('SMCI')
    const r = render(ui(vis, <Five sym="SMCI" />))
    expect(sent).toEqual([])
    typed('MSTR')
    r.rerender(ui(vis, <Five sym="MSTR" />))
    expect(seen.delisted).toBeNull()
    await wait(FRAME)
    await act(async () => { for (const k of KEYS) answer[k('SMCI')]?.ok({ delisted: true, name: 'Super Micro', list_date: '2007-03-29', long: [{ ticker: 'SMCX' }], short: [], market_cap: 1 }) })
    expect(seen.delisted, 'the first ticker\'s delisted record on the second').toBeNull()
    expect(seen.meta?.name ?? null, 'the first ticker\'s name on the second').toBeNull()
    expect(seen.family.hasFamily, 'the first ticker\'s funds on the second').toBe(false)
    expect(seen.snap.data, 'the first ticker\'s snapshot on the second').toBeNull()
    expect(seen.ipo.list_date, 'the first ticker\'s listing date on the second').toBeNull()
    await wait(2500)
    expect(sentFor('MSTR'), 'the second ticker was never asked for').toHaveLength(5)
  })

  it('SD8 on for everyone; \'0\' turns it off here; the server\'s kill turns it off over a member\'s own \'1\'', () => {
    expect(PRESS_SIDE_AFTER_DRAW_KEY).toBe('uct.press.sideAfterDraw')
    expect(sideAfterDrawOn(), 'off with no key').toBe(true)
    localStorage.setItem(PRESS_SIDE_AFTER_DRAW_KEY, '0')
    expect(sideAfterDrawOn(), 'read twice in one page').toBe(true)
    __setSideAfterDrawForTests(null)
    expect(sideAfterDrawOn()).toBe(false)
    typed('PLTR')
    render(page()(handle('hidden'), <Five sym="PLTR" />))
    expect(sentFor('PLTR'), 'off, and the reads waited').toHaveLength(5)
    localStorage.setItem(PRESS_SIDE_AFTER_DRAW_KEY, '1')
    __setSideAfterDrawForTests(null)
    expect(sideAfterDrawOn()).toBe(true)
    cookie('0'); __resetChartSpeedForTests()
    expect(sideAfterDrawOn(), 'the kill did not win over a member\'s own 1').toBe(false)
    typed('SHOP')
    render(page()(handle('hidden'), <Five sym="SHOP" />))
    expect(sentFor('SHOP'), 'killed, and the reads waited').toHaveLength(5)
  })

  it('SD9 the leveraged family read outside its layer waits with the layer it is read for', async () => {
    const cache = new Map(), cfg = { provider: () => cache }
    const wrapper = ({ children }) => <SWRConfig value={cfg}>{children}</SWRConfig>
    typed('NFLX')
    renderHook(() => useChartSingleStockEtfs('NFLX', handle('hidden')), { wrapper })
    expect(sentFor('NFLX')).toEqual([])
    await wait(FRAME)
    expect(sentFor('NFLX')).toHaveLength(1)
    typed('META')
    renderHook(() => useChartSingleStockEtfs('META', handle('visible')), { wrapper })
    expect(sentFor('META')).toHaveLength(1)
    typed('AAPL')
    renderHook(() => useChartSingleStockEtfs('AAPL'), { wrapper })
    expect(sentFor('AAPL')).toHaveLength(1)
  })

  it('SD11 typed tickers only: a list row on a hidden layer, and one the list itself named, are asked for in that task', () => {
    render(page()(handle('hidden'), <Five sym="UBER" />))
    expect(sentFor('UBER'), 'a list row\'s reads waited').toHaveLength(5)
    publishTypedNext('FRONT', 'LYFT', { row: true })
    render(page()(handle('hidden'), <Five sym="LYFT" />))
    expect(sentFor('LYFT'), 'the reads of a row the mouse rests on waited').toHaveLength(5)
    typed('DASH')
    render(page()(handle('hidden'), <Five sym="ABNB" />))
    expect(sentFor('ABNB'), 'another ticker was typed, and this one\'s reads waited').toHaveLength(5)
  })

  it('SD10 one `use` per layer; the middleware of the config around it still runs', () => {
    const vis = handle('hidden')
    expect(sideAfterDraw(vis)).toBe(sideAfterDraw(vis))
    expect(sideAfterDraw(null)).toEqual([])
    const ran = []
    const outer = { provider: () => new Map(), use: [(next) => (k, f, c) => { ran.push(k); return next(k, f, c) }] }
    render(<SWRConfig value={outer}><Layer vis={null}><Other sym="ORCL" /></Layer></SWRConfig>)
    expect(ran, 'the layer\'s own config dropped the one around it').toContain('/api/bars/ORCL?tf=D')
  })
})
