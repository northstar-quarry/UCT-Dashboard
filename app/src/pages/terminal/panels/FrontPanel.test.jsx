// FRONT: every card reads its own source; one that is down says so and leaves the rest standing; a stock's name opens its page.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { SWRConfig } from 'swr'
vi.mock('../../../hooks/useLivePrices', () => ({ default: () => ({ prices: { SPY: { price: 728.7, change_pct: -0.38 }, UPA: { price: 40, change_pct: 9 }, LOW: { price: 2, change_pct: 30 } } }) }))
let clock = { isOpen: true }
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => clock }))
vi.mock('../../../hooks/useMyTickers', () => ({ default: () => ({ syms: new Set(['ZZA']), state: 'ready', explainer: '' }) }))
import { expectNoAxeViolations } from '../../journal-2-0/a11y/axeHarness'
import { PanelListContext } from '../../../components/terminal'
import { biggestReports, breadthLine, headline, moneyShort, partsAhead, themeEnds } from './frontModel'
import FrontPanel from './FrontPanel'
import { useEtDay } from './marketRead'

let down, run, open
const samples = (v) => [[1893769200, v], [1893772800, v + 1]]
const answers = (url) => {
  if (url.includes('sector-strength')) { const period = new URL(url, 'http://x').searchParams.get('period'); return { period, sectors: [{ ticker: 'XLE', sector: 'Energy', change_pct: period === 'Today' ? 1.3 : 4.8 }, { ticker: 'XLK', sector: 'Technology', change_pct: -2.1 }] } }
  if (url.includes('breadth-monitor?')) return { rows: [{ date: '2030-01-04', advancing: 4231, declining: 5865, pct_above_50sma: 34.2 }] }
  if (url.includes('research/since')) return { status: 'ok', from: '2029-12-28', to: '2030-01-04', absent: [], rows: [{ symbol: 'ZZA', move: 12.1, changes: [{ group: 'price', tone: 'up', text: 'Made a new 52-week high' }] }] }
  if (url.includes('/api/movers')) return { ripping: [{ sym: 'UPA', pct: '9%' }, { sym: 'LOW', pct: '30%' }], drilling: [] }
  if (url.includes('catalysts')) return { rows: [] }
  if (url.includes('volume-scan')) return { rows: [] }
  if (url.includes('theme-performance')) return { themes: [{ name: 'Shipping', theme_id: 'ship', group_return: { '1d': 2 }, holdings: [{ sym: 'ZIM' }] }, { name: 'Photonics', theme_id: 'pho', group_return: { '1d': -6 }, holdings: [{ sym: 'COHR' }] }] }
  if (url.includes('market-tide')) return { scope: 'all', sessions: [{ session: '2030-01-04', net_premium: 1.26e9 }, { session: '2030-01-03', net_premium: -4.9e8 }] }
  if (url.includes('earnings-season')) return { status: 'ok', date: '2030-01-07', today: '2030-01-04', day_kind: 'future', sessions: { bmo: [{ sym: 'SML', name: 'Small Co', mc_b: 1 }, { sym: 'BIG', name: 'Big Co', mc_b: 90 }], amc: [], tbd: [] } }
  if (url.includes('session-path')) return { ok: true, date: '2030-01-04', path: { new_52w_highs: samples(80), new_52w_lows: samples(164) } }
  if (url.includes('/api/snapshot')) return { etfs: { VIX: { price: '18.20', chg: '+3.10%' } }, futures: {} }
  return {}
}
beforeEach(() => {
  clock = { isOpen: true }; down = []; run = vi.fn(); open = vi.fn()
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const bad = down.some((d) => String(url).includes(d))
    const body = bad ? {} : answers(String(url))
    return { ok: !bad, status: bad ? 500 : 200, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) }
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const show = () => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}><PanelListContext.Provider value={{ run, open }}><FrontPanel /></PanelListContext.Provider></SWRConfig>)
const card = (n) => screen.getByTestId(`terminal-front-${n}`)

it('writes the headline from the sectors and says each card\'s own day', async () => {
  const { container } = show()
  await waitFor(() => expect(card('headline').textContent).toBe('Energy leads and Technology lags'))
  await waitFor(() => expect(card('breadth').textContent).toBe('4,231 stocks rose and 5,865 fell on Jan 4, 2030. 34% of the stocks UCT tracks are above their 50-day average.'))
  expect(card('strip').textContent).toContain('S&P 500728.70-0.38%SPY')
  expect(card('strip').textContent).toContain('No price right now')
  await waitFor(() => expect(card('options').textContent).toContain('+$1.3B'))
  await waitFor(() => expect(card('since').textContent).toContain('Made a new 52-week high'))
  await waitFor(() => expect(card('reports').textContent).toMatch(/BIG.*SML/))
  await waitFor(() => expect(card('strip').textContent).toContain('18.20+3.10%'))
  await waitFor(() => expect(card('themes').textContent).toMatch(/Shipping\+2\.00%.*Photonics-6\.00%/))
  await waitFor(() => expect(card('highs').textContent).toMatch(/81at a 52-week high.*165at a 52-week low/))
  await expectNoAxeViolations(container)
})

it('after the close the movers are named as the regular day\'s moves, never as after-hours ones', async () => {
  clock = { isExtended: true }
  show()
  await waitFor(() => expect(card('movers').textContent).toContain('UPA'))
  expect(card('movers').textContent).toContain("Today's regular session, stocks at $5 or more")
  expect(card('movers').textContent).not.toMatch(/after hours/i)
})

it('a source that is down is one card\'s words, never an empty list, and the rest stands', async () => {
  down = ['theme-performance', 'research/since']
  show()
  await waitFor(() => expect(card('themes').textContent).toContain('Themes could not be read just now.'))
  await waitFor(() => expect(card('since').textContent).toContain('could not be read just now'))
  expect(card('since').textContent).not.toContain('Nothing worth telling')
  expect(within(card('themes')).getByRole('button', { name: 'Retry' })).toBeTruthy()
  await waitFor(() => expect(card('sectors').textContent).toContain('Energy'))
})

it('a stock opens its own page, a card opens its tool, a period asks again, and penny stocks stay out', async () => {
  show()
  fireEvent.click(await screen.findByTestId('page-stock-UPA'))
  expect(run).toHaveBeenCalledWith('$UPA STOCK')
  expect(screen.queryByTestId('page-stock-LOW')).toBeNull()
  fireEvent.click(within(card('sectors')).getByText('All sectors'))
  expect(open).toHaveBeenCalledWith('SCTR')
  fireEvent.click(within(card('sectors')).getByRole('button', { name: '1 month' }))
  await waitFor(() => expect(card('sectors').textContent).toContain('+4.80%'))
})

it('the pure half: headlines for one-way days, missing counts left out, sizes and signs', () => {
  const s = (...v) => v.map((pct, i) => ({ name: `S${i}`, pct }))
  expect([headline(s(2, 1)), headline(s(-1, -2)), headline(s(0.01, -0.01)), headline(s(1))]).toEqual(['No sector is down, and S0 leads', 'No sector is up, and S1 is down the most', 'Every sector is flat', null])
  expect(breadthLine({ rows: [{ date: '2030-01-04', advancing: 5, declining: null, pct_above_50sma: 40 }] }).words).toBe('40% of the stocks UCT tracks are above their 50-day average.')
  expect([breadthLine({ rows: [] }), breadthLine(null)]).toEqual([null, null])
  expect([moneyShort(1.26e9), moneyShort(-4.9e8), moneyShort(2500)]).toEqual(['+$1.3B', '-$490M', '+$2.5K'])
  expect(themeEnds({ leaders: ['a', 'b'], laggards: ['z', 'y'] }, 2)).toEqual(['a', 'b', 'y', 'z'])
  expect(biggestReports({ dayKind: 'future', groups: { bmo: [{ sym: 'A', capB: null }, { sym: 'B', capB: 2 }, { sym: 'C', capB: 9, reported: true }] } }, 1000, 1)).toMatchObject({ rows: [{ sym: 'B' }], more: 1 })
})

it('with every source down, each card says so with a Retry, and Retry asks again', async () => {
  const failed = { ok: false, status: 500, headers: { get: () => null }, json: async () => ({}), text: async () => '{}' }
  fetch.mockImplementation(async () => failed)
  show()
  for (const n of ['sectors', 'since', 'movers', 'themes', 'highs', 'options', 'reports']) {
    await waitFor(() => expect(within(card(n)).getByRole('button', { name: 'Retry' }), n).toBeTruthy())
    expect(card(n).textContent, n).toContain('could not be read just now')
  }
  const asked = () => fetch.mock.calls.filter(([u]) => String(u).includes('sector-strength')).length
  const before = asked()
  fireEvent.click(within(card('sectors')).getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(asked()).toBeGreaterThan(before))
})

it('a page left open past midnight Eastern moves to the new day', () => {
  vi.useFakeTimers({ now: new Date('2030-01-05T04:59:30Z') })
  try {
    const { result, unmount } = renderHook(() => useEtDay())
    expect(result.current).toBe('2030-01-04')
    act(() => { vi.advanceTimersByTime(60 * 1000) })
    expect(result.current).toBe('2030-01-05')
    unmount()
  } finally { vi.useRealTimers() }
})

it('today\'s morning reports are not "next" once the market has opened', () => {
  const today = { dayKind: 'today', groups: { bmo: [{ sym: 'AM', capB: 9 }], amc: [{ sym: 'PM', capB: 2 }], tbd: [] } }
  expect(biggestReports(today, 9 * 60).rows.map((r) => r.sym)).toEqual(['AM', 'PM'])
  expect(biggestReports(today, 9 * 60 + 30).rows.map((r) => r.sym)).toEqual(['PM'])
  expect(biggestReports(today, 20 * 60)).toEqual({ rows: [], more: 0 })
  expect(partsAhead({ dayKind: 'future' }, 23 * 60)).toEqual(['bmo', 'amc', 'tbd'])
})

it('with nothing left today, the card moves to the next session that has a report', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2030-01-03T21:49:00Z') })   // a Thursday, 4:49 PM in New York
  try {
    const day = (date, bmo) => ({ status: 'ok', date, today: '2030-01-03', day_kind: date === '2030-01-03' ? 'today' : 'future', sessions: { bmo, amc: [], tbd: [] } })
    const base = globalThis.fetch
    const asked = []
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      if (!String(url).includes('earnings-season')) return base(url)
      const date = new URL(String(url), 'http://x').searchParams.get('date')
      asked.push(date)
      const body = date === null ? day('2030-01-03', [{ sym: 'DONE', name: 'This Morning Co', mc_b: 5 }]) : date === '2030-01-04' ? day(date, []) : day(date, [{ sym: 'MON', name: 'Monday Co', mc_b: 1 }])
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) }
    }))
    show()
    await waitFor(() => expect(card('reports').textContent).toContain('Monday Co'))
    expect(card('reports').textContent).toContain('Jan 7')
    expect(card('reports').textContent).not.toContain('This Morning Co')
    expect([...new Set(asked)]).toEqual([null, '2030-01-04', '2030-01-07'])
  } finally { vi.useRealTimers() }
})
