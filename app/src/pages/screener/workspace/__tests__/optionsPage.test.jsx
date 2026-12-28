// The Options side of the Screener as boards: what each widget shows, what a press in one does to the others, who may put a
// stock on the chart, and what is kept. The options log is a stand-in that answers as the server does.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
vi.mock('../../../charts/widgets/ChartWidget', async () => {
  const { useWorkspace } = await import('../../../charts/WorkspaceContext')
  const Chart = ({ color }) => { const { groupSyms, setGroupSym } = useWorkspace(); return <button data-testid={`chart-${color}`} data-sym={groupSyms[color] || ''} onClick={() => setGroupSym(color, 'TSLA')} /> }
  return { default: Chart }
})
vi.mock('../../../../components/StockChart', () => ({ default: () => null }))
vi.mock('../../../Watchlists', () => ({ default: () => null }))
vi.mock('../../shell/ScannerShell', () => ({ default: () => null }))
vi.mock('../../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../../../../hooks/useNeighborWarm', () => ({ useNeighborWarm: () => {} }))
vi.mock('../../../../utils/prefetchBars', () => ({ prefetchBars: () => {}, prefetchBarsToIDB: () => {}, warmMemFromIDB: () => {}, prewarmVisibleList: () => {}, prefetchListDeep: () => {} }))
import ScreenerWorkspace from '../ScreenerWorkspace'
import { AuthContext } from '../../../../context/AuthContext'
import { AgentContext } from '../../../../agent/agentApp'
import agentOnBoard from './agentOnBoard'
import { __resetRevisionStateForTests } from '../../../../hooks/usePreferences'
import { __resetCountCache } from '../../focus/useLazyCounts'
import { META, installFetch, net, pin, prefPosts, resetNet } from '../../focus/__tests__/rsHarness'
import { PLAIN_STARTERS } from '../../focus/__tests__/rsScreensFixture'
import { line } from '../../focus/__tests__/line'
import { WORKSPACE_PREF } from '../boardModel'
import { CONTRACT, CONTRACTS, INTEREST, IV_RANK, RESULTS, VOLUME } from '../widgetTypes'
import { SCREENER_BOARD_CHUNKS, preloadLazyChunks } from '../../../../testing/lazyChunks'

preloadLazyChunks(...SCREENER_BOARD_CHUNKS)

const [ONE, TWO] = PLAIN_STARTERS, DAY = '2026-12-24'
const option = (underlying, strike, type, over) => ({ contract: `${underlying}-${strike}-${type}`, underlying, expiration: '2027-01-15', dte: 22, type, strike, underlying_price: 100, otm_pct: 5, iv: 0.8, delta: type === 'put' ? -0.3 : 0.3, bid: 1.9, ask: 2,
  mid: 1.95, spread_pct: 5.1, open_interest: 1500, volume: null, session: DAY, ...over })
const ROWS = [option('NVDA', 110, 'call', { iv: 1.2 }), option('AMD', 90, 'put', { iv: 1.1 }), option('NVDA', 90, 'put')]
const TRADED = [{ underlying: 'KTOS', volume: 9000, call_volume: 8100, put_volume: 900, average: 300, ratio: 30, n_sessions: 20 }, { underlying: 'NVDA', volume: 6000, call_volume: 0, put_volume: 6000, average: 1000, ratio: 6, n_sessions: 20 }]
const ranked = (symbol, iv_rank, over) => ({ symbol, underlying: symbol, atm_iv: 0.6, iv_rank, low: 0.4, high: 0.8, sessions: 40, open_interest: 5000, ...over })
const W = (id, type, x, y, w, h, color = 'A', opts) => ({ id, type, x, y, w, h, color, ...(opts ? { opts } : {}) })
const CHART = W('w-c', 'chart', 12, 0, 12, 10)
const board = (widgets, over = {}) => ({ [WORKSPACE_PREF]: JSON.stringify({ v: 1, boardId: 'b-opt-1', settings: {}, boards: [
  { id: 'b-1', name: 'Mine', preset: null, changed: true, widgets: [W('w-s', RESULTS, 0, 0, 12, 20, 'A', { spec: ONE.spec, screen: { id: ONE.id, name: ONE.name, kind: 'starter', spec: ONE.spec } }), W('w-sc', 'chart', 12, 0, 12, 20)] },
  { id: 'b-opt-1', name: 'My options', preset: null, changed: true, widgets }], ...over }) })

let asked, refuse, answers, width
const box = { clientWidth: () => width, clientHeight: () => 800 }
const real = Object.fromEntries(Object.keys(box).map(k => [k, Object.getOwnPropertyDescriptor(Element.prototype, k)]))
const answer = (path, q) => {
  if (answers[path]) return answers[path](q)
  const only = (q.get('underlyings') || q.get('symbols'))?.split(','), of = rows => rows.filter(r => !only || only.includes(r.underlying))
  if (path === 'screen') { const rows = of(ROWS).filter(r => !q.get('type') || r.type === q.get('type')); return { status: 'ok', session: DAY, rows, matched: rows.length, shown: rows.length, source: 'log' } }
  if (path === 'unusual-volume') { const rows = of(TRADED).filter(r => r.volume >= Number(q.get('min_volume') || 0)); return { status: 'ok', session: DAY, ranked: rows, matched: rows.length, volume_source: 'flow_tape', source: 'log' } }
  if (path === 'iv-rank') return { status: 'ok', session: DAY, rankable_sessions: 49, list_rule: 'Only tight quotes.', high: [ranked('KTOS', 98), ranked('NVDA', 91)], low: [ranked('AMD', 2)], source: 'log' }
  if (path === 'iv-percentile') return { status: 'ok', session: DAY, rankable_sessions: 49, ranked: of([ranked('NVDA', 91), ranked('AMD', 2)]), source: 'log' }
  if (path.startsWith('oi-change/')) { const symbol = path.slice(10); return { status: 'ok', session: DAY, prior_session: '2026-12-23', symbol, matched: 1, rows: [{ contract: `${symbol}-1`, expiration: '2027-01-15', type: 'call', strike: 120, oi: 900, prior_oi: null, kind: 'new' }], source: 'log' } }
  return { status: 'ok', session: DAY, prior_session: '2026-12-23', matched: 2, rows: [{ symbol: 'AMD', oi: 9000, prior_oi: 8000, change: 1000, change_pct: 12.5, call_change: 1200, put_change: -200 }, { symbol: 'NVDA', oi: 7000, prior_oi: 9000, change: -2000, change_pct: -22.2, call_change: -2000, put_change: 0 }], source: 'log' }
}
beforeEach(() => {
  __resetCountCache(); __resetRevisionStateForTests(); localStorage.clear(); sessionStorage.clear(); resetNet()
  width = 1200
  window.history.replaceState(null, '', '/screener')
  for (const [k, get] of Object.entries(box)) Object.defineProperty(Element.prototype, k, { configurable: true, get })
  net.starters = PLAIN_STARTERS; net.meta = META
  net.scan = () => [{ ticker: 'AMD', company: 'AMD Inc', price: 90, chg_pct_1d: 1, rs_rank: 90 }, { ticker: 'MU', company: 'MU Inc', price: 80, chg_pct_1d: 1, rs_rank: 88 }]
  pin([ONE.id]); installFetch()
  asked = []; refuse = null; answers = {}
  const plain = globalThis.fetch
  globalThis.fetch = vi.fn(async (u, o) => {
    const at = String(u).split('/api/options-screener/')[1]
    if (at === undefined) return plain(u, o)
    asked.push(at)
    const [path, q] = at.split('?'), status = refuse?.(path)
    if (status) return { ok: false, status, headers: new Headers(), json: async () => ({ detail: 'no' }), text: async () => 'no' }
    const body = answer(decodeURIComponent(path), new URLSearchParams(q))
    return { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => body, text: async () => JSON.stringify(body) }
  })
})
const settle = ms => act(() => new Promise(r => setTimeout(r, ms)))
// A change waits half a second before it is saved; the page must still be there when it is.
afterEach(async () => { await settle(550); for (const [k, d] of Object.entries(real)) if (d) Object.defineProperty(Element.prototype, k, d) })

let went, CACHE
function Page({ first = 'options', on = true, agent = null }) {
  const [side, setSide] = useState(first)
  useEffect(() => { went = side }, [side])
  return <AuthContext.Provider value={{ user: { id: 'member-a' }, optionsScreenerEnabled: on }}><AgentContext.Provider value={agent?.app || null}><SWRConfig value={CACHE}>
    <ScreenerWorkspace side={side} onSide={setSide} modeTabs={<><button onClick={() => setSide('stocks')}>Stocks</button><button onClick={() => setSide('options')}>Options</button></>} /></SWRConfig></AgentContext.Provider></AuthContext.Provider>
}
const open = (prefs, props) => { net.prefs = prefs; const cache = new Map(); CACHE = { provider: () => cache, dedupingInterval: 0 }; render(<MemoryRouter><Page {...props} /></MemoryRouter>) }
const grid = name => screen.findByRole('grid', { name })
const rowText = r => [...r.children].map((c, i) => (i ? c.textContent : r.dataset.stock)).join(' ')
const rowsOf = g => within(g).getAllByRole('row').slice(1).map(r => r.dataset.key)
const chosen = g => within(g).getAllByRole('row', { selected: true }).map(r => r.dataset.key)
const chart = (color = 'A') => screen.getByTestId(`chart-${color}`).dataset.sym
const press = (g, key) => fireEvent.click(within(g).getAllByRole('row').find(r => r.dataset.key === key))
const kept = async () => { await waitFor(() => expect(prefPosts(WORKSPACE_PREF).length).toBeGreaterThan(0), { timeout: 3000 }); await settle(600); return prefPosts(WORKSPACE_PREF).at(-1) }
const asks = path => asked.filter(a => a.startsWith(path))
const sheet = f => readFileSync(resolve(globalThis.process.cwd(), 'src/pages/screener/workspace', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const rule = (css, name) => css.split('\n').find(l => l.trim().startsWith(`${name} {`)) || ''

describe('contracts', () => {
  test('a list, its chart and the contract: the first row leads, a press and the arrows move all three, and none of it is saved', async () => {
    open(board([W('w-1', CONTRACTS, 0, 0, 12, 20), CHART, W('w-2', CONTRACT, 12, 10, 12, 10)]))
    const g = await grid('Option contracts')
    await waitFor(() => expect([chart(), ...chosen(g)]).toEqual(['NVDA', 'NVDA-110-call']))
    expect(rowsOf(g)).toEqual(['NVDA-110-call', 'AMD-90-put', 'NVDA-90-put'])
    expect(await screen.findByRole('heading', { name: "NVDA Jan 15 '27 $110 Call" })).toBeInTheDocument()
    press(g, 'AMD-90-put')
    expect([chart(), ...chosen(g)]).toEqual(['AMD', 'AMD-90-put'])
    expect(screen.getByRole('heading', { name: "AMD Jan 15 '27 $90 Put" })).toBeInTheDocument()
    fireEvent.keyDown(g, { key: 'ArrowDown' })
    expect([chart(), ...chosen(g)]).toEqual(['NVDA', 'NVDA-90-put'])
    await settle(700)
    expect(prefPosts(WORKSPACE_PREF)).toEqual([])
  })
  test('a header asks for the other order, which is kept, and the chart stays where it was', async () => {
    open(board([W('w-1', CONTRACTS, 0, 0, 12, 20), CHART]))
    const g = await grid('Option contracts')
    press(g, 'NVDA-90-put')
    fireEvent.click(within(g).getByRole('button', { name: /^Ask/ }))
    await waitFor(() => expect(asks('screen').at(-1)).toMatch(/sort=ask&order=desc/))
    expect((await kept()).boards[1].widgets[0].opts.sort).toEqual({ key: 'ask', dir: 'desc' })
    expect(chosen(await grid('Option contracts'))).toEqual(['NVDA-90-put'])
  })
  test('a filter of the member\'s own is asked for when it is done, said in the line, and can be taken back', async () => {
    open(board([W('w-1', CONTRACTS, 0, 0, 12, 20), CHART]))
    await grid('Option contracts')
    fireEvent.click(screen.getByRole('button', { name: /^Filters:/ }))
    const panel = within(await screen.findByRole('dialog', { name: 'Filters' })), end = panel.getByRole('textbox', { name: 'Open interest, at least' })
    const before = asked.length
    fireEvent.change(end, { target: { value: '2500' } })
    expect(asked.length).toBe(before)
    fireEvent.keyDown(end, { key: 'Enter' })
    await waitFor(() => expect(asks('screen').at(-1)).toMatch(/oi_min=2500/))
    expect(screen.getByRole('button', { name: /^Filters:.*open interest 2,500 or more/ })).toBeInTheDocument()
    fireEvent.click(panel.getByRole('button', { name: 'Back to High IV, short premium' }))
    await waitFor(() => expect(screen.getByRole('button', { name: /^Filters:.*open interest 500 or more/ })).toBeInTheDocument())
  })
  test('nothing found says so, with the filters one press from gone', async () => {
    answers.screen = q => ({ status: 'ok', session: DAY, rows: q.get('iv_min') ? [] : ROWS, matched: q.get('iv_min') ? 0 : 3, shown: 3, source: 'log' })
    open(board([W('w-1', CONTRACTS, 0, 0, 12, 20), CHART]))
    expect(await screen.findByText('No contract at the close of Dec 24 fits all of these filters.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Clear the filters' }))
    expect(rowsOf(await grid('Option contracts'))).toHaveLength(3)
  })
  test('where it is narrow whole columns go, and the last price stays', async () => {
    width = 420
    open(board([W('w-1', CONTRACTS, 0, 0, 12, 20), CHART]))
    const heads = within(await grid('Option contracts')).getAllByRole('columnheader').map(h => h.textContent)
    expect(heads).toEqual(['Contract', 'Days', 'IV↓', 'Ask'])
  })
  // What a name takes is measured as it is drawn. Here a letter is 10 wide, and 12 once the page's type is there.
  test('a name is never cut: its column has what the longest one takes, also once the type has loaded', async () => {
    let letter = 10, loaded
    const was = Object.getOwnPropertyDescriptor(document, 'fonts')
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise(r => { loaded = r }) } })
    Range.prototype.getBoundingClientRect = function drawn() { return { width: this.toString().length * letter } }
    try {
      answers.screen = () => ({ status: 'ok', session: DAY, rows: [option('SNDK', 106.25, 'call'), option('AMD', 90, 'put')], matched: 2, shown: 2, source: 'log' })
      open(board([W('w-1', CONTRACTS, 0, 0, 12, 20), CHART]))
      const g = await grid('Option contracts'), first = () => Number(/^minmax\(calc\(([\d.]+)px/.exec(g.style.getPropertyValue('--tcols'))[1])
      const name = within(g).getAllByRole('rowheader')[0].textContent
      expect(name).toMatch(/SNDKJan 15 '27 \$106\.25 Call$/)
      expect(first()).toBe(name.length * 10 + 12)
      letter = 12
      await act(async () => { loaded(); await Promise.resolve() })
      expect(first()).toBe(name.length * 12 + 12)
      letter = 1 // short names leave the column as it is
      answers.screen = () => ({ status: 'ok', session: DAY, rows: [option('AMD', 90, 'put')], matched: 1, shown: 1, source: 'log' })
      fireEvent.click(within(g).getByRole('button', { name: /^Ask/ }))
      await waitFor(() => expect(first()).toBe(214))
    } finally { delete Range.prototype.getBoundingClientRect; if (was) Object.defineProperty(document, 'fonts', was); else delete document.fonts }
  })
})

describe('which stocks', () => {
  test('about the stock on its color it follows it, and never puts one there', async () => {
    open(board([W('w-0', VOLUME, 0, 0, 12, 10), W('w-1', CONTRACTS, 0, 10, 12, 10, 'A', { of: 'stock' }), CHART]))
    const market = await grid('Unusual options volume')
    await waitFor(() => expect(chart()).toBe('KTOS'))
    expect(await screen.findByText(/^No contract at the close/)).toBeInTheDocument() // KTOS has none here
    press(market, 'NVDA')
    await waitFor(() => expect(rowsOf(screen.getByRole('grid', { name: 'Option contracts' }))).toEqual(['NVDA-110-call', 'NVDA-90-put']))
    expect(chosen(market)).toEqual(['NVDA'])
  })
  test('with no stock on its color it says what to do', async () => {
    open(board([W('w-1', CONTRACTS, 0, 0, 12, 10, 'B', { of: 'stock' }), W('w-2', CONTRACT, 0, 10, 12, 10, 'B'), CHART]))
    expect(await screen.findByText('Select a stock on this color and its options show here.')).toBeInTheDocument()
    expect(screen.getByText('Select a stock or a contract on this color and it shows here.')).toBeInTheDocument()
    expect(asks('screen')).toEqual([])
  })
  test('named stocks are typed, asked for when that is done, and kept', async () => {
    open(board([W('w-1', IV_RANK, 0, 0, 12, 20), CHART]))
    await grid('IV rank')
    fireEvent.click(screen.getByRole('button', { name: 'Stocks: Every stock. Change' }))
    fireEvent.click(await screen.findByRole('option', { name: /Stocks you name/ }))
    const only = await screen.findByRole('textbox', { name: 'Only these stocks' })
    expect(only).toHaveValue('KTOS') // the one on the chart, to start from
    fireEvent.change(only, { target: { value: 'amd, nvda' } })
    fireEvent.keyDown(only, { key: 'Enter' })
    await waitFor(() => expect(asks('iv-percentile').at(-1)).toBe('iv-percentile?symbols=AMD%2CNVDA'))
    await waitFor(() => expect(rowsOf(screen.getByRole('grid', { name: 'IV rank' }))).toEqual(['NVDA', 'AMD']))
    expect((await kept()).boards[1].widgets[0].opts).toEqual({ of: 'named', stocks: ['AMD', 'NVDA'] })
  })
  test('none named yet says to type them', async () => {
    open(board([W('w-1', VOLUME, 0, 0, 12, 20, 'A', { of: 'named' }), CHART]))
    expect(await screen.findByText('Type the symbols you want above, with a space between them.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Every stock' }))
    expect(rowsOf(await grid('Unusual options volume'))).toEqual(['KTOS', 'NVDA'])
  })
  test('the list on its color: its stocks, and the list leads', async () => {
    open(board([W('w-0', RESULTS, 0, 0, 12, 10, 'A', { spec: ONE.spec, screen: { id: ONE.id, name: ONE.name, kind: 'starter', spec: ONE.spec } }), W('w-1', CONTRACTS, 0, 10, 12, 10, 'A', { of: 'list', rules: {} }), CHART]))
    await waitFor(() => expect(asks('screen').at(-1)).toMatch(/underlyings=AMD%2CMU/))
    expect(rowsOf(await grid('Option contracts'))).toEqual(['AMD-90-put'])
    expect(screen.getByRole('button', { name: 'Stocks: The list on this color. Change' })).toHaveTextContent(ONE.name)
    await waitFor(() => expect(chart()).toBe('AMD'))
  })
  test('with no list on its color it says so, and every stock is one press away', async () => {
    open(board([W('w-1', CONTRACTS, 0, 0, 12, 20, 'A', { of: 'list' }), CHART]))
    expect(await screen.findByText(/there is none yet/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Every stock' }))
    expect(rowsOf(await grid('Option contracts'))).toHaveLength(3)
  })
})

describe('who leads the chart', () => {
  test('one list on a color does, the first; a second one follows', async () => {
    answers.screen = () => ({ status: 'ok', session: DAY, rows: [ROWS[1]], matched: 1, shown: 1, source: 'log' })
    open(board([W('w-1', VOLUME, 0, 0, 12, 10), W('w-2', CONTRACTS, 0, 10, 12, 10), CHART]))
    await grid('Unusual options volume'); await grid('Option contracts')
    await settle(100)
    expect(chart()).toBe('KTOS')
  })
  test('it turns to the first row when it asks something else, unless the stock is in that too', async () => {
    open(board([W('w-1', IV_RANK, 0, 0, 12, 20), CHART]))
    press(await grid('IV rank'), 'NVDA')
    fireEvent.click(screen.getByRole('button', { name: /^Show:/ }))
    fireEvent.click(await screen.findByRole('option', { name: 'Lowest in their range' }))
    await waitFor(() => expect(rowsOf(screen.getByRole('grid', { name: 'IV rank' }))).toEqual(['AMD']))
    await waitFor(() => expect(chart()).toBe('AMD'))
  })
  test('IV rank asks for stocks people trade, says what its list leaves out, and keeps another size', async () => {
    open(board([W('w-1', IV_RANK, 0, 0, 12, 20), CHART]))
    await grid('IV rank')
    expect(asks('iv-rank')).toEqual(['iv-rank?min_open_interest=25000'])
    expect(screen.getByText(line(/Range of 49 closes · Tight quotes only$/))).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^At least:/ }))
    fireEvent.click(await screen.findByRole('option', { name: 'Any number' }))
    await waitFor(() => expect(asks('iv-rank').at(-1)).toBe('iv-rank'))
    expect((await kept()).boards[1].widgets[0].opts).toEqual({ floor: 0 })
  })
  test('a stock typed on the chart stays there, though no row is about it', async () => {
    open(board([W('w-1', VOLUME, 0, 0, 12, 20), CHART]))
    await grid('Unusual options volume')
    await waitFor(() => expect(chart()).toBe('KTOS'))
    fireEvent.click(screen.getByTestId('chart-A'))
    await settle(100)
    expect(chart()).toBe('TSLA')
  })
  test('other filters keep the contract that was selected while it is still in the answer', async () => {
    open(board([W('w-1', CONTRACTS, 0, 0, 12, 20), CHART]))
    press(await grid('Option contracts'), 'NVDA-90-put')
    fireEvent.click(screen.getByRole('button', { name: /^Filters:/ }))
    const end = within(await screen.findByRole('dialog', { name: 'Filters' })).getByRole('textbox', { name: 'Open interest, at least' })
    fireEvent.change(end, { target: { value: '900' } })
    fireEvent.keyDown(end, { key: 'Enter' })
    await waitFor(() => expect(asks('screen').at(-1)).toMatch(/oi_min=900/))
    await settle(100)
    expect(chosen(await grid('Option contracts'))).toEqual(['NVDA-90-put'])
  })
  test('a color no list leads keeps its stock over a reload; one a list leads is not read back', async () => {
    const symbols = { A: 'TSLA', B: 'TSLA' }
    open(board([W('w-1', VOLUME, 0, 0, 12, 10), W('w-2', CONTRACTS, 0, 10, 12, 10, 'B', { of: 'stock' }), CHART, W('w-4', 'chart', 12, 10, 12, 10, 'B')], { settings: { symbols } }))
    await grid('Unusual options volume')
    await waitFor(() => expect([chart('A'), chart('B')]).toEqual(['KTOS', 'TSLA']))
  })
  test('before the list has answered, its color is empty rather than on the stock of the last visit', async () => {
    refuse = path => (path === 'unusual-volume' ? 503 : null)
    open(board([W('w-1', VOLUME, 0, 0, 12, 10), CHART, W('w-4', 'chart', 12, 10, 12, 10, 'B')], { settings: { symbols: { A: 'TSLA', B: 'TSLA' } } }))
    await waitFor(() => expect([chart('A'), chart('B')]).toEqual(['', 'TSLA']))
  })
})

describe('the other lists', () => {
  test('unusual volume says calls or puts, whichever there were more of, and how much is enough can be changed', async () => {
    open(board([W('w-1', VOLUME, 0, 0, 12, 20), CHART]))
    const g = await grid('Unusual options volume')
    expect(within(g).getAllByRole('row').slice(1).map(rowText)).toEqual(['KTOS 30× 9,000 90% calls 300', 'NVDA 6.0× 6,000 100% puts 1,000'])
    expect(asks('unusual-volume')[0]).toMatch(/min_volume=5000/)
    expect(screen.getByText(/Large prints only, not every trade/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^At least:/ }))
    fireEvent.click(await screen.findByRole('option', { name: 'Any number' }))
    await waitFor(() => expect(asks('unusual-volume').at(-1)).not.toMatch(/min_volume/))
  })
  test('the line of a put that keeps gaining stops where it leaves the picture', async () => {
    open(board([W('w-1', CONTRACTS, 0, 0, 12, 20), CHART, W('w-2', CONTRACT, 12, 10, 12, 10)]))
    fireEvent.click(within(await grid('Option contracts')).getAllByRole('row')[3])
    const picture = await screen.findByRole('img', { name: /breaks even with NVDA at \$88\.00/ })
    const at = d => d.slice(1).split('L').map(p => Number(p.split(',')[1])), [, won] = [...picture.querySelectorAll('path[class*="Line"]')].map(p => at(p.getAttribute('d')))
    expect(won.length).toBeGreaterThan(1)
    expect(won.slice(1).every((y, i) => y !== won[i])).toBe(true)
  })
  test('all calls is said only when every one was', async () => {
    answers['unusual-volume'] = () => ({ status: 'ok', session: DAY, matched: 2, volume_source: 'flow_tape', source: 'log', ranked: [{ ...TRADED[0], volume: 158_013, call_volume: 157_900, put_volume: 113 }, { ...TRADED[1], call_volume: 6000, put_volume: 0 }] })
    open(board([W('w-1', VOLUME, 0, 0, 12, 20), CHART]))
    const g = await grid('Unusual options volume')
    expect(within(g).getAllByRole('row').slice(1).map(r => r.children[3].textContent)).toEqual(['99% calls', '100% calls'])
  })
  test('open interest: opened in green, closed in red, by stock or by contract, and one stock\'s own', async () => {
    open(board([W('w-1', INTEREST, 0, 0, 12, 20), CHART]))
    const g = await grid('Open interest change')
    expect(within(g).getAllByRole('gridcell').filter(c => c.dataset.way).map(c => [c.textContent, c.dataset.way])).toEqual([['+1,000', 'up'], ['+1,200', 'up'], ['-200', 'down'], ['-2,000', 'down'], ['-2,000', 'down']])
    fireEvent.click(screen.getByRole('button', { name: 'Stocks: Every stock. Change' }))
    fireEvent.click(await screen.findByRole('option', { name: /The stock on this color/ }))
    await waitFor(() => expect(asks('oi-change/AMD')).toHaveLength(1))
    await waitFor(() => expect(within(screen.getByRole('grid', { name: 'Open interest change' })).getAllByRole('row')[1].textContent).toContain('New'))
    expect(screen.queryByRole('button', { name: /^By:/ })).toBeNull()
  })
  test('a contract that has expired is left out of the changes, and that is said', async () => {
    const row = (strike, expiration, change) => ({ contract: `AMD-${strike}`, expiration, type: 'call', strike, oi: 9000, prior_oi: 9000 - change, change, change_pct: 10, kind: 'change' })
    const say = (rows, matched) => { answers['oi-change/AMD'] = () => ({ status: 'ok', session: DAY, prior_session: '2026-12-23', symbol: 'AMD', matched, rows, source: 'log' }) }
    say([row(100, DAY, 3000), row(105, '2026-12-28', 2000), row(110, '2026-12-23', 1500), row(115, '2027-01-15', 1000)], 812)
    open(board([W('w-0', VOLUME, 0, 0, 12, 10), W('w-1', INTEREST, 0, 10, 12, 10, 'A', { of: 'stock' }), CHART]))
    answers['unusual-volume'] = () => ({ status: 'ok', session: DAY, ranked: [{ ...TRADED[0], underlying: 'AMD' }], matched: 1, source: 'log' })
    const rows = within(await grid('Open interest change')).getAllByRole('row').slice(1).map(r => r.children[1].textContent)
    expect(rows).toEqual(['+2,000', '+1,000'])
    expect(screen.getByText(line('The 4 biggest of 812, without 2 that expired · Dec 23 to Dec 24'))).toBeInTheDocument()
  })
  test('when every change was in a contract that has expired, it does not say nothing changed', async () => {
    answers['oi-change'] = () => ({ status: 'ok', session: DAY, prior_session: '2026-12-23', matched: 1, rows: [{ symbol: 'SPY', contract: 'SPY-740', expiration: DAY, type: 'put', strike: 740, oi: 9, prior_oi: 1, change: 8, change_pct: 800 }], source: 'log' })
    open(board([W('w-1', INTEREST, 0, 0, 12, 20, 'A', { by: 'contracts' }), CHART]))
    expect(await screen.findByText('The biggest changes were all in contracts that have expired.')).toBeInTheDocument()
    expect(screen.getByText(line('Without 1 that expired · Dec 23 to Dec 24'))).toBeInTheDocument()
  })
  // Measured on the page at the normal size: eight digits and the space beside them take 83px, seven take 75px.
  test('no count is cut: a stock\'s own has room for eight digits, one contract\'s for seven', async () => {
    const room = (g, names) => {
      const wide = [...g.style.getPropertyValue('--tcols').matchAll(/minmax\(calc\((\d+)px/g)].map(m => Number(m[1])), heads = within(g).getAllByRole('columnheader').map(h => h.textContent.replace(/[↑↓]/, ''))
      expect(wide).toHaveLength(heads.length)
      return Math.min(...names.map(n => wide[heads.indexOf(n)]))
    }
    open(board([W('w-1', VOLUME, 0, 0, 12, 10), W('w-2', IV_RANK, 0, 10, 12, 10), W('w-3', INTEREST, 12, 0, 12, 10, 'B'), W('w-4', CONTRACTS, 12, 10, 12, 10, 'B')]))
    expect(room(await grid('Unusual options volume'), ['Contracts', 'Average'])).toBeGreaterThanOrEqual(83)
    expect(room(await grid('IV rank'), ['Open int.'])).toBeGreaterThanOrEqual(83)
    expect(room(await grid('Open interest change'), ['Change', 'Open int.', 'Calls', 'Puts'])).toBeGreaterThanOrEqual(83)
    expect(room(await grid('Option contracts'), ['Open int.'])).toBeGreaterThanOrEqual(75)
  })
  test('at 1536 across, unusual volume has room for all of its columns', async () => {
    width = 491
    open(board([W('w-1', VOLUME, 0, 0, 12, 20), CHART]))
    expect(within(await grid('Unusual options volume')).getAllByRole('columnheader').map(h => h.textContent.replace(/[↑↓]/, ''))).toEqual(['Stock', 'Times usual', 'Contracts', 'Calls and puts', 'Average'])
  })
  // A window 1280 wide leaves the two lists that stand at the side of their boards 396 and 345.
  test.each([[VOLUME, 'Unusual options volume', 380], [IV_RANK, 'IV rank', 345]])('at 1280 across, %s is not scrolled sideways', async (type, name, room) => {
    width = room
    open(board([W('w-1', type, 0, 0, 12, 20), CHART]))
    const g = await grid(name)
    expect(Number(/^calc\((\d+)px/.exec(g.style.getPropertyValue('--tmin'))[1])).toBeLessThanOrEqual(room)
    expect(within(g).getAllByRole('columnheader')).toHaveLength(4)
  })
  test('what a list leaves out is said whole, fact by fact, on as many lines as it takes', async () => {
    open(board([W('w-1', IV_RANK, 0, 0, 12, 20), CHART]))
    await grid('IV rank')
    const foot = screen.getByText('Tight quotes only').parentElement
    expect([...foot.children].map(f => f.textContent.replace(' · ', ''))).toEqual(['2 stocks', 'Close of Dec 24', 'Range of 49 closes', 'Tight quotes only'])
    expect(rule(sheet('options/Options.module.css'), '.foot > span')).toMatch(/white-space: normal/)
    expect(rule(sheet('options/Options.module.css'), '.cardHead p')).not.toMatch(/nowrap/)
  })
  test('its headings have no menu, and the room kept for one where nothing hovers is only on headings that do', async () => {
    open(board([W('w-1', VOLUME, 0, 0, 12, 20), CHART]))
    for (const h of within(await grid('Unusual options volume')).getAllByRole('columnheader')) expect(h.querySelector('[aria-haspopup]')).toBeNull()
    const [, touch] = /@media \(hover: none\) \{([\s\S]*?)\n\}/.exec(sheet('Table.module.css'))
    const room = touch.split('\n').filter(l => /\.name \{/.test(l))
    expect(room).toHaveLength(2)
    for (const l of room) expect(l).toMatch(/\.cell(\[data-text\])?:where\(:has\(\.more\)\) \.name \{ padding/)
  })
  test('a day still being worked out says so, and asks again by itself', async () => {
    let n = 0
    answers['oi-change'] = () => { n += 1; return n === 1 ? { status: 'computing' } : { status: 'ok', session: DAY, prior_session: '2026-12-23', matched: 1, rows: [{ symbol: 'AMD', oi: 9, prior_oi: 8, change: 1, change_pct: 12, call_change: 1, put_change: 0 }], source: 'log' } }
    open(board([W('w-1', INTEREST, 0, 0, 12, 20), CHART]))
    expect(await screen.findByText(/^Comparing the two newest closes/)).toBeInTheDocument()
    expect(await screen.findByRole('grid', { name: 'Open interest change' }, { timeout: 7000 })).toBeInTheDocument()
    await settle(600)
    expect(n).toBe(2)
  }, 12_000)
  test('a failure is never shown as nothing found, and can be tried again', async () => {
    refuse = () => 503
    open(board([W('w-1', IV_RANK, 0, 0, 12, 20), CHART]))
    expect(await screen.findByText(/That does not mean there is nothing to show/)).toBeInTheDocument()
    refuse = null
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await grid('IV rank')).toBeInTheDocument()
  })
  test('switched off, or without a plan for it, says which', async () => {
    refuse = path => (path === 'iv-rank' ? 404 : 402)
    open(board([W('w-1', IV_RANK, 0, 0, 12, 10), W('w-2', VOLUME, 0, 10, 12, 10), CHART]))
    expect(await screen.findByText('The options log is switched off right now.')).toBeInTheDocument()
    expect(await screen.findByText('Option data needs a paid plan.')).toBeInTheDocument()
  })
})

describe('one contract', () => {
  test('for a stock nobody picked one of, the usual one; its cost, breakeven and rank', async () => {
    open(board([W('w-1', VOLUME, 0, 0, 12, 20), CHART, W('w-2', CONTRACT, 12, 10, 12, 10)]))
    press(await grid('Unusual options volume'), 'NVDA')
    expect(await screen.findByRole('heading', { name: "NVDA Jan 15 '27 $110 Call" })).toBeInTheDocument()
    const facts = Object.fromEntries([...document.querySelectorAll('dl > div')].map(d => [d.querySelector('dt').textContent, d.querySelector('dd').textContent]))
    await waitFor(() => expect(document.querySelector('dl').textContent).toContain('Rank 91 of 100'))
    expect(facts).toMatchObject({ Costs: '$2002.00 a share, at the ask', 'Breaks even at': '$112.00NVDA up 12.0%', Delta: '0.30$30 per $1 move', Spread: '5.1%1.90 bid, 2.00 ask', 'Open interest': '1,500' })
    // The stock's price is the last trade when the log was recorded, which can differ from the close the chart shows.
    const foot = screen.getByText(line('The most held near the price · After the close of Dec 24, not live'))
    expect(foot.closest('[title]').title).toContain('Recorded around 4:30 p.m. Eastern')
    expect(screen.getByText(/stock at \$100\.00/).closest('[title]').title).toContain('Recorded around 4:30 p.m. Eastern')
    // Each fact in a box of its own: where they need two lines, the line breaks between two of them.
    expect([...screen.getByText(/stock at \$100\.00/).parentElement.children].map(f => f.textContent.replace(' · ', ''))).toEqual(['22 days left', 'stock at $100.00', '5.0% out of the money'])
    expect(screen.getByRole('img', { name: /^At expiry one contract loses at most \$200, breaks even with NVDA at \$112\.00, and makes more the higher it goes/ })).toBeInTheDocument()
  })
  test('one pressed in an open interest list, which has no quote, is looked up', async () => {
    answers['oi-change'] = () => ({ status: 'ok', session: DAY, prior_session: '2026-12-23', matched: 1, rows: [{ symbol: 'NVDA', contract: 'NVDA-90-put', expiration: '2027-01-15', type: 'put', strike: 90, oi: 9, prior_oi: 1, change: 8, change_pct: 800 }], source: 'log' })
    open(board([W('w-1', INTEREST, 0, 0, 12, 20, 'A', { by: 'contracts' }), CHART, W('w-2', CONTRACT, 12, 10, 12, 10)]))
    await grid('Open interest change')
    expect(await screen.findByRole('heading', { name: "NVDA Jan 15 '27 $90 Put" })).toBeInTheDocument()
    expect(asks('screen').at(-1)).toMatch(/underlyings=NVDA&type=put&dte_min=22&dte_max=22/)
  })
})

describe('the two sides', () => {
  const STOCKS_ONLY = () => { const p = JSON.parse(board([])[WORKSPACE_PREF]); return { [WORKSPACE_PREF]: JSON.stringify({ ...p, boardId: 'b-1', boards: [p.boards[0]] }) } }
  test('Options opens its ready-made boards the first time, Stocks is as it was left, and both are saved', async () => {
    open(STOCKS_ONLY(), { first: 'stocks' })
    await screen.findByTestId('focus-row-AMD')
    expect(screen.queryByRole('tab', { name: 'Unusual volume' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Options' }))
    expect(await grid('Option contracts')).toBeInTheDocument()
    expect(['Contracts', 'Unusual volume', 'Volatility'].map(name => !!screen.queryByRole('tab', { name }))).toEqual([true, true, true])
    expect(screen.queryByRole('tab', { name: 'Mine' })).toBeNull()
    const saved = await kept()
    expect(saved.boards.map(b => b.name)).toEqual(['Mine', 'Contracts', 'Unusual volume', 'Volatility'])
    fireEvent.click(screen.getByRole('button', { name: 'Stocks' }))
    await screen.findByTestId('focus-row-AMD')
    expect(screen.getByRole('tab', { name: 'Mine' })).toBeInTheDocument()
  })
  test('UCT Agent adds an options widget, and a board of the other side it opens brings that side in front', async () => {
    const agent = agentOnBoard()
    open(board([W('w-1', CONTRACTS, 0, 0, 12, 10), CHART]), { agent })
    await grid('Option contracts')
    await waitFor(() => expect(agent.reads()?.writable).toBe(true))
    expect((await agent.adds('IV rank')).lines.join()).toContain('IV rank')
    expect(await grid('IV rank')).toBeInTheDocument()
    expect((await agent.does(['openBoard', { board: 'mine', start: null }])).ok).toBe(true)
    await screen.findByTestId('focus-row-AMD')
    expect([went, !!screen.queryByRole('tab', { name: 'Mine' }), !!screen.queryByRole('tab', { name: 'My options' })]).toEqual(['stocks', true, false])
  })
  test.each([['shared', '?screen=tok'], ['saved', '?savedScreen=9']])('a %s screen from a link is a Stocks one: those boards come in front and it opens there', async (_, search) => {
    window.history.replaceState(null, '', `/screener${search}`)
    net.saved = [{ id: 9, name: 'Kept', spec: TWO.spec }]
    net.scan = body => (JSON.stringify(body.filters) === JSON.stringify(TWO.spec.filters) ? [{ ticker: 'LLY', company: 'LLY Inc', price: 9, chg_pct_1d: 1, rs_rank: 90 }] : [{ ticker: 'AMD', company: 'AMD Inc', price: 90, chg_pct_1d: 1, rs_rank: 90 }])
    const plain = globalThis.fetch
    globalThis.fetch = vi.fn(async (u, o) => (String(u).includes('tok') ? { ok: true, status: 200, json: async () => ({ spec: TWO.spec }) } : plain(u, o)))
    open(board([W('w-1', CONTRACTS, 0, 0, 12, 20), CHART]))
    expect(await screen.findByTestId('focus-row-LLY')).toBeInTheDocument()
    expect([went, !!screen.queryByRole('tab', { name: 'Mine' })]).toEqual(['stocks', true])
  })
  test('Add widget leads with the widgets of the side the member is on, and one it adds is asked for at once', async () => {
    open(board([CHART]))
    await screen.findByTestId('chart-A')
    fireEvent.click(await screen.findByRole('button', { name: /Add widget/ }))
    await screen.findByText('Option contracts')
    const offered = [...document.querySelectorAll('[data-add-widget]')].map(b => b.dataset.addWidget)
    expect(offered.indexOf(CONTRACTS)).toBeLessThan(offered.indexOf(RESULTS))
    fireEvent.click(document.querySelector(`[data-add-widget="${VOLUME}"]`))
    expect(rowsOf(await grid('Unusual options volume'))).toEqual(['KTOS', 'NVDA'])
    expect((await kept()).boards[1].widgets.map(w => w.type)).toEqual(['chart', VOLUME])
  })
  test('with option data off none of its widgets are offered', async () => {
    open(STOCKS_ONLY(), { first: 'stocks', on: false })
    await screen.findByTestId('focus-row-AMD')
    fireEvent.click(screen.getByRole('button', { name: /Add widget/ }))
    await screen.findAllByText('Results')
    expect(screen.queryByText('Option contracts')).toBeNull()
  })
  test('with every board in use it says why and stays on Stocks', async () => {
    const p = JSON.parse(STOCKS_ONLY()[WORKSPACE_PREF])
    p.boards = Array.from({ length: 24 }, (_, i) => ({ ...p.boards[0], id: `b-${i + 1}`, name: `B${i}`, widgets: p.boards[0].widgets.map(w => ({ ...w, id: `${w.id}-${i}` })) }))
    open({ [WORKSPACE_PREF]: JSON.stringify(p) }, { first: 'stocks' })
    await screen.findByTestId('focus-row-AMD')
    fireEvent.click(screen.getByRole('button', { name: 'Options' }))
    expect(await screen.findByText(/Delete one and the options boards have room/)).toBeInTheDocument()
    expect(went).toBe('stocks')
  })
})
