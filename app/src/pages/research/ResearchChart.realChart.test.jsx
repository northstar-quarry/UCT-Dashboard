/**
 * The research page with its REAL chart (ResearchChart.jsx, 2026-12-28): the real page, header search, ChartPane, double buffer and bar store. The
 * drawing library is a stand-in that keeps each chart's candles. A "frame" is where the browser would paint: after the key's own task.
 *   B1 a ticker typed in the header is drawn while it is typed: Enter flips to it in its own task, whole, one paint, with the page's address
 *      still to come; the page follows, and so does Back
 *   B2 a pick before its drawing is up is an ordinary switch, and the page still follows
 *   B3 another tab open (no chart): the address changes in Enter's own task, as before
 *   B4 its switch off, a metered line, or no mouse (a phone): the code for two is not loaded, one chart that follows the page, nothing read ahead of Enter
 *   B5 every indicator hidden (Alt+Shift+I) on one ticker is hidden on the next and on the one after
 *   The page stands under the shell's page key here (lib/routePageKey.js), as in the app: a new address is a new page unless the page says otherwise.
 *   B6 (2026-12-31, SCREENS1231: 5 of 6 typed tickers were drawn more than once) from ticker to ticker (typed twice, Back, Forward, a link, a link to
 *      another tab and back) the two charts are the same two, and everything else is the new ticker's: its cards are built anew, what the page reads
 *      once from its address is read again, and it opens at its top
 *   B7 a link opened directly, and a ticker there is no such stock of: the page names it, no candle of the last ticker stays, and the next one is drawn ahead
 *   B8 Enter as the browser sends it, outside `act`: the picture and the chart's name are in the press's own frame
 *   B11 (review of #7028) back at the address the page was first opened with, the same other tab open: it is the new ticker's, by a link and by Back
 *   B12 (the same review) nothing of the last ticker while the new one's answers are out; the way back and the panel are those of each address
 *   B9 B10 CONTROL each switch off: the charts are built anew with the page (uct.research.onePage), the picture comes a task later (uct.solo.ownFrame)
 * Mutation proof: the header without its typed doors -> B1 red; the pick not handed to the chart -> B1 red; `arrived()` never called -> B1 red (Back);
 * `heard()` ignored -> B3 red; the switch, the line, the mouse not asked -> B4 red; the layers without the
 * widget's choices (chart/useSoloLayers.jsx) -> B5 red; useOnePage out of ResearchChart.jsx -> B1, B6 red; the cards or the header without their `key`, the page
 * not reading its address again, not opening at its top -> B6 red; useOwnFrame out of ResearchChart.jsx -> B8 red; its switch ignored -> B9 or B10 red; the other tabs without their `key` -> B11 red;
 * `from` or `panel` not read again, the overview's reads keeping the last ticker's data -> B12 red.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Fragment } from 'react'
import { MemoryRouter, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { pinWallClock } from '../../testing/pinnedWallClock'
import { hiddenIn, pricesIn } from '../../testing/chartLibrary'
import { loadWithBarStore } from '../../testing/barStoreModes'
import { frameOf } from '../../testing/ownTask'

const lib = vi.hoisted(() => ({ charts: [] }))
vi.mock('lightweight-charts', async orig => (await import('../../testing/chartLibrary')).chartLibrary(await orig(), lib))
vi.mock('../../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
const NO_PRICES = vi.hoisted(() => ({ prices: {}, staleSymbols: new Set(), connected: false }))
vi.mock('../../lib/priceStreamManager', () => ({
  subscribe: () => () => {}, getSnapshot: () => NO_PRICES, getLastResume: () => 0, reconnectNow: () => {}, isConnected: () => false, _resetForTests: () => {},
  MAX_SSE_TICKERS: 50, REBUILD_DEBOUNCE_MS: 400, openQuotesEventSource: () => null,
}))
vi.mock('../../utils/barsIDB', async orig => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../../hooks/useFilingWatch', () => ({ default: () => ({ enabled: false }) }))
// (a card below the charts, the notices above them and two other tabs, as things that keep what they were opened with; the Depth tab says the panel it was sent to)
const keeps = async (id) => { const { useState } = await import('react'); return { default: ({ sym }) => { const [born] = useState(sym); return <p data-testid={id}>{`${born} ${sym}`}</p> } } }
vi.mock('../../components/mobile/StockContext', () => keeps('card'))
vi.mock('./notices/ResearchNotices', () => keeps('notices'))
vi.mock('./tabs/FinancialsTab', () => keeps('statements'))
vi.mock('./tabs/OptionsChainTab', () => keeps('chain'))
vi.mock('./depth/DepthTab', () => ({ default: ({ sym, focus }) => <p data-testid="panel">{`${sym} ${focus}`}</p> }))

const two = { loaded: 0 }
const mm = Object.getOwnPropertyDescriptor(window, 'matchMedia')
const mouse = on => Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: q => ({ matches: on && /hover: hover/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) })

const clock = pinWallClock('2026-11-10T16:00:00Z') // a Tuesday, 11:00 in New York
afterAll(() => clock.restore())
const wait = ms => act(() => new Promise(r => setTimeout(r, ms)))
const PRICE = { NVDA: 100, AMD: 90, SPY: 500 }
const days = (price, out = []) => {
  for (const d = new Date(Date.UTC(2026, 10, 9)); out.length < 1000; d.setUTCDate(d.getUTCDate() - 1)) {
    if (d.getUTCDay() % 6) out.unshift({ t: d.toISOString().slice(0, 10), o: price, h: price + 2, l: price - 2, c: price, v: 1e6 })
  }
  return out
}
const box = { clientWidth: 1200, clientHeight: 800, offsetWidth: 600, offsetHeight: 400 }
const at = k => (k.startsWith('offset') ? HTMLElement : Element).prototype
const own = Object.fromEntries(Object.keys(box).map(k => [k, Object.getOwnPropertyDescriptor(at(k), k)]))
let M, asked, silent // (`silent`: the ticker whose company name is never answered)
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); lib.charts.length = 0; asked = []; silent = null; two.loaded = 0; mouse(true)
  // (registered again for each page load: a `vi.mock` factory's answer outlives the module reset, and the next page would get the last one's chart)
  vi.doMock('./ResearchChart', async orig => { two.loaded += 1; return await orig() })
  for (const [k, value] of Object.entries(box)) Object.defineProperty(at(k), k, { configurable: true, get: () => value })
  globalThis.fetch = vi.fn(async u => {
    const url = String(u), t = /\/api\/bars(?:-history)?\/([A-Z]+)/.exec(url)?.[1]
    asked.push(url)
    const answer = body => ({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body, text: async () => JSON.stringify(body) })
    const named = /\/api\/ticker-meta\/([A-Z]+)/.exec(url)?.[1]
    if (named) return named === silent ? new Promise(() => {}) : answer({ name: `${named} Company` })
    return answer(t ? { ticker: t, tf: 'D', bars: PRICE[t] ? days(PRICE[t]) : [], newest_bar_is_forming: false } : {})
  })
})
afterEach(async () => {
  await wait(600); cleanup(); delete navigator.connection; if (mm) Object.defineProperty(window, 'matchMedia', mm); else delete window.matchMedia
  for (const [k, d] of Object.entries(own)) if (d) Object.defineProperty(at(k), k, d); else delete at(k)[k]
})
const nav = { go: null }
/** The page, a new load of it (its switch and its line are read once). */
const open = async (path = '/research/NVDA', prepare = () => {}) => {
  prepare()
  M = await loadWithBarStore(true, async () => {
    const [page, auth, nf, dbm, key] = await Promise.all([import('./ResearchPage'), import('../../context/AuthContext'), import('../../components/chart/neighborFrames'), import('../../components/chart/doubleBuffer'), import('../../lib/routePageKey')])
    return { Page: page.default, AuthContext: auth.AuthContext, nf, dbm, usePageKey: key.usePageKey }
  })
  M.nf.__setNeighborFramesForTests(true); M.dbm.__setDoubleBufferForTests(true)
  const Where = () => { nav.go = useNavigate(); return <button data-testid="where" onClick={() => nav.go(-1)}>{useLocation().pathname}</button> }
  const { Page, AuthContext, usePageKey } = M
  const Shell = () => <Fragment key={usePageKey()}><Outlet /></Fragment>
  render(<MemoryRouter initialEntries={[path]}><AuthContext.Provider value={{ user: { id: 'member-a' }, isPaid: true, optionsChainEnabled: true, researchDepth: { call_replay_enabled: true } }}><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <Where /><Routes><Route element={<Shell />}><Route path="/research/:sym" element={<Page />} /><Route path="/else" element={<p>else</p>} /></Route></Routes></SWRConfig></AuthContext.Provider></MemoryRouter>)
}
const where = () => screen.getByTestId('where').textContent
const layer = role => document.querySelector(`[data-db-layer="${role}"]`)
const pricesOf = el => (el ? pricesIn(lib, el) : [])
const stats = () => M.dbm.doubleBufferStats()
const why = () => JSON.stringify(stats().log?.slice(-3))
const bars = () => [...new Set(asked.map(u => /\/api\/bars(?:-history)?\/([A-Z]+)/.exec(u)?.[1]).filter(Boolean))]
const field = () => screen.getByLabelText('Search symbol or company')
const type = async t => {
  fireEvent.click(screen.getByRole('button', { name: /click to search a different ticker/ }))
  fireEvent.change(field(), { target: { value: t } })
}
const enter = () => fireEvent.keyDown(field(), { key: 'Enter' }) // (React's work of the event is done when this returns, and no timer or frame has run)
const hideOrShowAll = async () => { fireEvent.keyDown(document.body, { key: 'I', code: 'KeyI', altKey: true, shiftKey: true }); await wait(400) }
const hidden = () => hiddenIn(lib, layer('front'))

describe('the research page with its real chart', () => {
  test('B1 a typed ticker is on screen in its Enter', async () => {
    await open()
    await waitFor(() => expect(pricesOf(layer('front'))).toEqual([PRICE.NVDA]), { timeout: 30000 })
    await waitFor(() => expect(pricesOf(layer('shadow')), 'built ahead, on a ticker nobody named').toEqual([PRICE.SPY]), { timeout: 15000 })
    await wait(1500)
    const ahead = asked.filter(u => /SPY/.test(u)).map(u => u.replace(/\?.*/, '')).sort()
    const charts = lib.charts.length
    await type('AMD')
    await waitFor(() => expect(pricesOf(layer('shadow')), `drawn while it is typed, ${why()}`).toEqual([PRICE.AMD]), { timeout: 15000 })
    await wait(500)
    const prepared = layer('shadow'), was = stats().flips
    enter()
    expect([layer('front') === prepared, pricesOf(layer('front')), stats().flips - was, where()], why()).toEqual([true, [PRICE.AMD], 1, '/research/NVDA'])
    const shown = lib.charts.filter(c => layer('front').contains(c.box)).at(-1), drew = shown.drawn.length
    await wait(1500)
    expect(where()).toBe('/research/AMD')
    expect([pricesOf(layer('front')), new Set(shown.drawn.slice(drew - 1)).size, stats().flips - was, lib.charts.length], 'one paint, no other chart').toEqual([[PRICE.AMD], 1, 1, charts])
    expect(two.loaded, 'NON-VACUITY: the code for two is counted').toBe(1)
    fireEvent.click(screen.getByTestId('where')) // Back
    await waitFor(() => expect(pricesOf(layer('front'))).toEqual([PRICE.NVDA]), { timeout: 15000 })
    expect(where()).toBe('/research/NVDA')
    expect([...new Set(ahead)], "what the hidden chart's own ticker asks for: its days, its facts, its price").toEqual(['/api/bars-history/SPY', '/api/bars/SPY', '/api/delisted/SPY', '/api/live-prices', '/api/ticker-ipo/SPY', '/api/ticker-meta/SPY'])
  }, 300_000)

  /** Up, its two charts drawn; `boxes`: what each was drawn in. */
  const up = async (path, price, prepare) => {
    await open(path, prepare)
    await waitFor(() => expect(pricesOf(layer('front')), why()).toEqual([price]), { timeout: 30000 })
    await waitFor(() => expect(pricesOf(layer('shadow')), why()).toEqual([PRICE.SPY]), { timeout: 15000 })
    await wait(500)
    return [layer('front'), layer('shadow')]
  }
  const ahead = async t => {
    await type(t)
    await waitFor(() => expect(pricesOf(layer('shadow')), `drawn while it is typed, ${why()}`).toEqual([PRICE[t]]), { timeout: 15000 })
    await wait(500)
  }
  const header = () => screen.getByRole('button', { name: /click to search a different ticker/ })
  const tab = () => screen.getByRole('navigation').querySelector('[class*="tabOn"]').textContent
  /** Is the page `t`'s: its address, its header, its cards (new ones, born with it), its chart, on the same two charts? */
  let last = []
  const onIt = async (t, two) => {
    await waitFor(() => expect([where(), pricesOf(layer('front'))], why()).toEqual([`/research/${t}`, [PRICE[t]]]), { timeout: 15000 })
    await wait(300)
    expect([header().textContent.includes(t), screen.getByTestId('notices').textContent, screen.getByTestId('card').textContent, tab(), document.querySelector('[class*="page"]').scrollTop]).toEqual([true, `${t} ${t}`, `${t} ${t}`, 'Overview', 0])
    const now = [header(), document.querySelector('section'), screen.getByTestId('notices'), screen.getByTestId('card')]
    expect(now.map(el => last.includes(el)), `${t}: the header, the first card, the notices, the last card are not the last ticker's`).toEqual([false, false, false, false])
    last = now
    expect([layer('front'), layer('shadow')].every(el => two.includes(el)), `${t}: the same two charts`).toBe(true)
  }
  const down = () => { document.querySelector('[class*="page"]').scrollTop = 120 }

  test('B6 (red first) the charts stay up from ticker to ticker, and all else is the new one\'s', async () => {
    const both = await up('/research/NVDA', PRICE.NVDA), charts = lib.charts.length
    await onIt('NVDA', both)
    await ahead('AMD'); down(); enter(); await onIt('AMD', both)
    await ahead('SPY'); down(); enter(); await onIt('SPY', both)
    act(() => nav.go(-1)); await onIt('AMD', both)
    down(); act(() => nav.go(-1)); await onIt('NVDA', both)
    act(() => nav.go(1)); await onIt('AMD', both)
    act(() => nav.go('/research/SPY?from=nothing')); await onIt('SPY', both)
    expect(lib.charts.length, 'no other chart was built').toBe(charts)
    // its other tabs, and back: the page is not built anew by that
    const head = header()
    fireEvent.click(screen.getByRole('button', { name: 'News' }))
    await waitFor(() => expect([tab(), layer('front')]).toEqual(['News', null]))
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }))
    await waitFor(() => expect([tab(), pricesOf(layer('front'))], why()).toEqual(['Overview', [PRICE.SPY]]), { timeout: 15000 })
    expect(header()).toBe(head)
    // a link to another tab of the next ticker opens that tab, and from there every ticker is a page of its own again, on its first tab
    act(() => nav.go('/research/AMD?section=news'))
    await waitFor(() => expect([where(), tab(), layer('front')]).toEqual(['/research/AMD', 'News', null]))
    act(() => nav.go('/research/NVDA'))
    await waitFor(() => expect([where(), tab(), pricesOf(layer('front'))], why()).toEqual(['/research/NVDA', 'Overview', [PRICE.NVDA]]), { timeout: 15000 })
    act(() => nav.go('/else'))
    await screen.findByText('else')
  }, 300_000)

  test('B7 a ticker there is no stock of, by a link opened directly and by a link from another', async () => {
    await open('/research/ZZZZ')
    await waitFor(() => expect(header().textContent).toContain('ZZZZ'), { timeout: 30000 })
    await wait(1500)
    expect([where(), pricesOf(layer('front'))]).toEqual(['/research/ZZZZ', []])
    act(() => nav.go('/research/NVDA'))
    await waitFor(() => expect(pricesOf(layer('front')), why()).toEqual([PRICE.NVDA]), { timeout: 15000 })
    act(() => nav.go('/research/ZZZZ'))
    await waitFor(() => expect([header().textContent.includes('ZZZZ'), screen.getByTestId('card').textContent, pricesOf(layer('front'))], why()).toEqual([true, 'ZZZZ ZZZZ', []]), { timeout: 15000 })
    await ahead('AMD'); enter()
    await waitFor(() => expect([where(), pricesOf(layer('front'))], why()).toEqual(['/research/AMD', [PRICE.AMD]]), { timeout: 15000 })
  }, 300_000)

  /** From the page on NVDA to AMD, typed, and there to another tab. */
  const toTabOfAmd = async (name, id) => {
    await ahead('AMD'); enter()
    await waitFor(() => expect([where(), pricesOf(layer('front'))], why()).toEqual(['/research/AMD', [PRICE.AMD]]), { timeout: 15000 })
    fireEvent.click(screen.getByRole('button', { name }))
    await waitFor(() => expect(screen.getByTestId(id).textContent).toBe('AMD AMD'))
  }

  test('B11 back at the address it was first opened with, the same other tab open: nothing of the last ticker under this one\'s name', async () => {
    await up('/research/NVDA', PRICE.NVDA)
    await toTabOfAmd('Financials', 'statements')
    act(() => nav.go('/research/NVDA?section=financials'))
    await waitFor(() => expect([where(), tab(), header().textContent.includes('NVDA')]).toEqual(['/research/NVDA', 'Financials', true]))
    expect(screen.getByTestId('statements').textContent, 'by a link').toBe('NVDA NVDA')
  }, 120_000)

  test('B11b the same by Back, to a page that was opened on that tab', async () => {
    await open('/research/NVDA?section=options')
    await waitFor(() => expect(screen.getByTestId('chain').textContent).toBe('NVDA NVDA'), { timeout: 30000 })
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }))
    await waitFor(() => expect([pricesOf(layer('front')), pricesOf(layer('shadow'))], why()).toEqual([[PRICE.NVDA], [PRICE.SPY]]), { timeout: 30000 })
    await wait(500)
    await toTabOfAmd('Options', 'chain')
    act(() => nav.go(-1))
    await waitFor(() => expect([where(), tab(), header().textContent.includes('NVDA')]).toEqual(['/research/NVDA', 'Options', true]))
    expect(screen.getByTestId('chain').textContent, 'by Back').toBe('NVDA NVDA')
  }, 120_000)

  test('B12 nothing of the last ticker while the new one\'s answers are out, and each address its own way back and panel', async () => {
    const wayBack = () => document.querySelector('[class*="returnLink"]')?.getAttribute('href') ?? null
    const company = () => document.querySelector('[class*="hdrCo"]').textContent
    silent = 'AMD'
    const both = await up('/research/NVDA?from=trade:t1', PRICE.NVDA)
    await waitFor(() => expect(company()).toContain('NVDA Company'))
    expect(wayBack()).toBe('/journal-2-0/trade/t1')
    await ahead('AMD'); enter(); await onIt('AMD', both)
    expect([company().replace(/\W/g, ''), wayBack()], 'AMD is not answered').toEqual(['', null])
    act(() => nav.go('/research/SPY?from=position:SPY')); await onIt('SPY', both)
    await waitFor(() => expect(company()).toContain('SPY Company'))
    expect(wayBack()).toBe('/journal-2-0/position/SPY')
    act(() => nav.go('/research/NVDA?section=depth&panel=call_replay_enabled'))
    await waitFor(() => expect(tab()).toBe('Depth'))
    expect([screen.getByTestId('panel').textContent, wayBack()]).toEqual(['NVDA call_replay_enabled', null])
  }, 120_000)

  const enterAlone = () => frameOf(() => field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })), () => [pricesOf(layer('front')), where()])

  test('B8 (red first) the picture is in the press\'s own frame, and nothing moves after', async () => {
    const both = await up('/research/NVDA', PRICE.NVDA)
    await ahead('AMD')
    const was = stats().flips, next = layer('shadow')
    expect(await enterAlone(), why()).toEqual([[PRICE.AMD], '/research/NVDA'])
    expect(layer('front')).toBe(next)
    const shown = lib.charts.filter(c => layer('front').contains(c.box)).at(-1), drew = shown.drawn.length
    await onIt('AMD', both)
    await wait(1000)
    expect([new Set(shown.drawn.slice(drew - 1)).size, stats().flips - was], why()).toEqual([1, 1])
  }, 300_000)

  test('B9 CONTROL uct.research.onePage off: every ticker is a page of its own, as before', async () => {
    const both = await up('/research/NVDA', PRICE.NVDA, () => localStorage.setItem('uct.research.onePage', '0'))
    await ahead('AMD'); enter()
    await waitFor(() => expect([where(), pricesOf(layer('front'))], why()).toEqual(['/research/AMD', [PRICE.AMD]]), { timeout: 15000 })
    expect(both.includes(layer('front')), 'a page of its own').toBe(false)
  }, 300_000)

  test('B10 CONTROL uct.solo.ownFrame off: the picture comes a task after its key, as before', async () => {
    await up('/research/NVDA', PRICE.NVDA, () => localStorage.setItem('uct.solo.ownFrame', '0'))
    await ahead('AMD')
    expect(await enterAlone(), why()).toEqual([[PRICE.NVDA], '/research/NVDA'])
    await waitFor(() => expect([where(), pricesOf(layer('front'))], why()).toEqual(['/research/AMD', [PRICE.AMD]]), { timeout: 15000 })
  }, 300_000)

  test('B5 every indicator hidden stays hidden on the next two tickers', async () => {
    await open()
    await waitFor(() => expect(pricesOf(layer('shadow'))).toEqual([PRICE.SPY]), { timeout: 30000 })
    expect(hidden()).toBe(0)
    await hideOrShowAll()
    expect(hidden(), 'NON-VACUITY: the key hides them').toBeGreaterThan(0)
    for (const t of ['AMD', 'NVDA']) {
      const was = stats().flips
      await type(t)
      await waitFor(() => expect(pricesOf(layer('shadow')), `drawn while it is typed, ${why()}`).toEqual([PRICE[t]]), { timeout: 15000 })
      await wait(500)
      enter()
      expect([pricesOf(layer('front')), stats().flips - was], why()).toEqual([[PRICE[t]], 1])
      expect(hidden(), t).toBeGreaterThan(0)
      await wait(1500)
      expect([where(), hidden() > 0]).toEqual([`/research/${t}`, true])
    }
  }, 300_000)

  test('B2 Enter before the drawing is up', async () => {
    await open()
    await waitFor(() => expect(pricesOf(layer('front'))).toEqual([PRICE.NVDA]), { timeout: 30000 })
    await type('AMD'); enter()
    await waitFor(() => expect([pricesOf(layer('front')), where()]).toEqual([[PRICE.AMD], '/research/AMD']), { timeout: 15000 })
  }, 300_000)

  test('B3 with no chart on the page the address changes at once', async () => {
    await open('/research/NVDA?section=news')
    await screen.findByRole('button', { name: /click to search a different ticker/ }, { timeout: 30000 })
    await type('AMD'); enter()
    expect(where()).toBe('/research/AMD')
  }, 300_000)

  test.each([['its switch off', () => localStorage.setItem('uct.listPress.research', '0')],
    ['a metered line', () => Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } })],
    ['no mouse', () => mouse(false)]])('B4 %s: one chart, and nothing ahead of Enter', async (_name, prepare) => {
    await open('/research/NVDA', prepare)
    await waitFor(() => expect(pricesOf(document.body)).toEqual([PRICE.NVDA]), { timeout: 30000 })
    await type('AMD')
    await wait(1500)
    expect([layer('front'), bars(), two.loaded]).toEqual([null, ['NVDA'], 0])
    enter()
    expect(where()).toBe('/research/AMD')
    await waitFor(() => expect(pricesOf(document.body)).toEqual([PRICE.AMD]), { timeout: 15000 })
  }, 300_000)
})
