import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'

import { INKS } from '../board/widgetColours'

vi.mock('../hooks/useJ2Accounts', () => ({ default: () => ({ accounts: [{ id: 'a1', name: 'Main' }] }) }))
vi.mock('./WrappedDoor', () => ({ default: ({ accountId }) => <div>Year door for {String(accountId)}</div> }))
import ReportPage from './ReportPage'

const trade = (id, over = {}) => ({ id, symbol: 'NVDA', side: 'Long', shares: 100, entryPrice: 10, exitPrice: 11, exitDate: '2026-12-02T15:00:00Z', setup: 'VCP', rMultiple: 1, pnlDollar: 100, result: 'Win', ...over })
const TRADES = [
  trade('t3', { exitDate: '2026-12-04T01:30:00Z', pnlDollar: -45, pnlDollarNet: -50, fees: 5, result: 'Loss' }),     // 8:30 PM on December 3 in New York
  trade('t1'),
  trade('t2', { symbol: 'AMD', setup: 'Flag', pnlDollar: 0, result: 'BE', rMultiple: 0 }),
  trade('t4', { symbol: 'GME', analyticsExcluded: true }),
  trade('t0', { exitDate: '2026-11-20T15:00:00Z' }),                                      // before the period
]
const RESULTS = {
  tradeCount: 3,
  strategyCount: 0,
  equity: { kpis: { peakPnl: 100, maxDrawdown: -50, maxDrawdownPct: -0.005 }, curve: [{ date: '2026-12-02', equity: 10100, drawdown: 0 }, { date: '2026-12-03', equity: 10050, drawdown: -50 }] },
  distribution: { longVsShort: { long: { totalPnl: 50 }, short: null } },
  risk: { decisiveCount: 2 },
  edgeScore: { score: null, components: { winRate: 0.5 } },
  performance: {
    byDay: [{ date: '2026-12-02', pnl: 100 }, { date: '2026-12-03', pnl: -50 }],
    dayOfWeek: [{ day: 'Wed', tradeCount: 2, pnl: 100 }, { day: 'Thu', tradeCount: 1, pnl: -50 }],
    hourly: Array.from({ length: 24 }, (_, hour) => ({ hour, tradeCount: hour === 10 ? 2 : hour === 20 ? 1 : 0, pnl: hour === 10 ? 100 : hour === 20 ? -50 : 0 })),
  },
  attribution: {
    bySetup: [{ setup: 'VCP', tradeCount: 2, winRate: 0.5, winCount: 1, lossCount: 1, avgR: 1, totalPnl: 50 }, { setup: 'Flag', tradeCount: 1, winRate: null, winCount: 0, lossCount: 0, avgR: 0, totalPnl: 0 }],
    bySymbol: [{ symbol: 'NVDA', tradeCount: 2, winRate: 0.5, winCount: 1, lossCount: 1, avgPnl: 25, totalPnl: 50 }, { symbol: 'AMD', tradeCount: 1, winRate: null, winCount: 0, lossCount: 0, avgPnl: 0, totalPnl: 0 }],
  },
}

let results
let list
let optionList
const asked = []
beforeEach(() => {
  results = RESULTS
  list = { trades: TRADES }
  optionList = { strategies: [] }
  asked.length = 0
  document.title = 'UCT'
  globalThis.fetch = vi.fn(async (url) => {
    asked.push(String(url))
    const body = String(url).startsWith('/api/j2/trades') ? list : String(url).startsWith('/api/j2/options') ? optionList : results
    return body ? { ok: true, json: async () => body } : { ok: false, status: 503, json: async () => ({ detail: 'boom' }) }
  })
})
afterEach(() => { vi.unstubAllGlobals() })
const open = (query = 'from=2026-12-01&to=2026-12-28&period=month') => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
    <MemoryRouter initialEntries={[`/journal-2-0/report?${query}`]}>
      <div data-testid="frame"><Routes><Route path="/journal-2-0/report" element={<ReportPage />} /><Route path="/journal" element={<p>The Journal</p>} /></Routes></div>
    </MemoryRouter>
  </SWRConfig>,
)
const read = async (query) => { const v = open(query); await screen.findByRole('heading', { level: 1, name: 'Trading report' }); await waitFor(() => expect(screen.queryByText('Loading')).toBeNull()); return v }
const part = (name) => screen.getByRole('heading', { level: 2, name: new RegExp(`^${name}`) }).closest('section')
/** A date and a side stay on one line: their spaces are the kind that never breaks. */
const lines = (name) => within(part(name)).getAllByRole('row').slice(1).map((r) => [...r.children].map((c) => c.textContent.replace(/\u00a0/g, ' ')))

describe('ReportPage: before there is a report', () => {
  it('while the results are read it says so, and there is no paper with zeros on it', () => {
    globalThis.fetch = vi.fn(() => new Promise(() => {}))
    open()
    expect(screen.getByRole('status')).toHaveTextContent('Loading')
    expect(screen.queryByRole('heading', { name: 'Trading report' })).toBeNull()
    expect(document.body.textContent).not.toMatch(/\$|No trades|Preparing/)
  })

  it('a failed read says so with Try again, in words, and the report comes when it works', async () => {
    results = null
    open()
    expect(await screen.findByText("Couldn't load your report.")).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/503|boom|No trades|\$/)
    results = RESULTS
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Trading report' })).toBeInTheDocument()
  })

  it('a period without trades says so and has no empty tables', async () => {
    results = { ...RESULTS, tradeCount: 0 }
    await read()
    expect(screen.getByText('No trades in this period.')).toBeInTheDocument()
    expect(screen.queryByRole('table')).toBeNull()
  })

})

describe('ReportPage: the paper', () => {
  it('says which account and time it is about, and asks for exactly those', async () => {
    await read('from=2026-12-01&to=2026-12-28&period=month&account_id=a1')
    expect(screen.getByRole('banner').textContent).toBe('Trading reportMainThis monthDec 1, 2026 to Dec 28, 2026')
    expect(document.title).toBe('Trading report, Main, This month, Dec 1, 2026 to Dec 28, 2026')
    expect(asked).toEqual(expect.arrayContaining(['/api/j2/analytics?account_id=a1&date_from=2026-12-01&date_to=2026-12-28', '/api/j2/trades?account_id=a1']))
    expect(screen.getByText('Year door for a1')).toBeInTheDocument()
  })

  it('gives the tab its name back when it is left', async () => {
    const { unmount } = await read()
    unmount()
    expect(document.title).toBe('UCT')
  })

  it('a period in which every trade broke even has a report as well: no win rate, and no score', async () => {
    results = { ...RESULTS, edgeScore: { score: null, components: null, trend: [] }, risk: { decisiveCount: 0 } }
    await read()
    expect(part('Summary')).toHaveTextContent('Win rate—')
    expect(part('Summary').textContent).not.toMatch(/Edge score/)
  })

  it('leads with the result, a win rate with its count, and leaves out a score there is none of', async () => {
    await read()
    const figures = Object.fromEntries([...part('Summary').querySelectorAll('dl > div')].map((d) => [d.querySelector('dt').textContent, d.querySelector('dd').textContent]))
    expect(figures).toEqual({ 'Net P&L': '+$50.00', Trades: '3', 'Win rate': '1 of 2', 'Peak P&L': '+$100.00', 'Max drawdown': '-$50.00' })
    expect(part('Summary').textContent).not.toMatch(/edge score/i)
  })

  it('lists the days once, with the result, the balance and the drawdown of each', async () => {
    await read()
    expect(lines('Day by day')).toEqual([['Dec 2, 2026', '+$100.00', '$10,100.00', '$0'], ['Dec 3, 2026', '-$50.00', '$10,050.00', '-$50.00']])
    expect(screen.getByRole('img', { name: 'Balance, Dec 2, 2026 to Dec 3, 2026' })).toBeInTheDocument()
  })

  it('has only the hours with a trade, and says whose clock it is', async () => {
    await read()
    expect(lines('By hour')).toEqual([['10 AM', '2', '+$100.00'], ['8 PM', '1', '-$50.00']])
    expect(part('By hour').textContent).toContain('New York time, by when the trade was closed')
  })

  it('counts the wins of a setup without its break-even trades, and says once that all stand on too few', async () => {
    await read()
    expect(lines('By setup')).toEqual([['VCP', '2', '1 of 2', '+1.00R', '+$50.00'], ['Flag', '1', '—', '0.00R', '$0']])
    expect(within(part('By setup')).getAllByText('Too few to judge')).toHaveLength(1)
  })

  it('a setup with enough trades is not called too few, and the others are, each in its row', async () => {
    results = { ...RESULTS, attribution: { ...RESULTS.attribution, bySetup: [{ setup: 'VCP', tradeCount: 30, winRate: 0.6071, winCount: 17, lossCount: 11, avgR: 1, totalPnl: 50 }, RESULTS.attribution.bySetup[1]] } }
    await read()
    expect(lines('By setup')).toEqual([['VCP', '30', '61% (17 of 28)', '+1.00R', '+$50.00'], ['FlagToo few to judge', '1', '—', '0.00R', '$0']])
  })

  // The count came from the list of trades under it, so a report whose list did not load had "50%" of two trades.
  it('the win rate of a setup has the count of the results themselves, whether the list of trades came or not', async () => {
    list = null
    await read()
    expect(lines('By setup')[0][2]).toBe('1 of 2')
    expect(lines('By symbol')[0]).toEqual(['NVDA', '2', '1 of 2', '+$25.00', '+$50.00'])
  })

  it('says under the setups how many trades have none, and nothing where every trade has one', async () => {
    const { unmount } = await read()
    expect(part('By setup').textContent).not.toMatch(/no setup/)
    unmount()
    results = { ...RESULTS, tradeCount: 12 }
    await read()
    expect(within(part('By setup')).getByText('9 closed trades have no setup and are not here.')).toBeInTheDocument()
    expect(within(part('By setup')).queryByRole('link')).toBeNull()      // it is paper
  })

  it('a total after fees and what an average trade made have the names they have everywhere; one trade has its result', async () => {
    await read()
    const names = (name) => within(part(name)).getAllByRole('columnheader').map((h) => h.textContent)
    expect(['By weekday', 'By hour', 'By setup'].map((n) => names(n).at(-1))).toEqual(['Net P&L', 'Net P&L', 'Net P&L'])
    expect(names('By symbol')).toEqual(['Symbol', 'Trades', 'Win rate', 'Expectancy', 'Net P&L'])
    expect(within(part('By symbol')).getByRole('columnheader', { name: 'Expectancy' })).toHaveAttribute('title', 'What an average trade makes, after fees')
    expect(names('Day by day')).toEqual(['Day', 'Net P&L', 'Balance', 'Drawdown'])
    expect(names('Every trade')).toContain('P&L')
  })

  it('lists each trade under the New York day it was closed on, oldest first, after fees, and only those of the period', async () => {
    await read()
    expect(lines('Every trade').map((r) => [r[0], r[1], r[8], r[9]])).toEqual([
      ['Dec 2, 2026', 'NVDA', '+$100.00', 'Win'], ['Dec 2, 2026', 'AMD', '$0', 'Breakeven'], ['Dec 2, 2026', 'GME', '+$100.00', 'Win'], ['Dec 3, 2026', 'NVDA', '-$50.00', 'Loss'],
    ])
    expect(part('Every trade').textContent).toContain('1 trade in this list is not counted in the results above.')
  })

  it('trades of one day stand in the order they were closed in, however the broker writes the time', async () => {
    list = { trades: [trade('b', { symbol: 'LATE', exitDate: '2026-12-02T10:30:00-05:00' }), trade('a', { symbol: 'EARLY' })] }      // 15:30 and 15:00 in Greenwich
    await read()
    expect(lines('Every trade').map((r) => r[1])).toEqual(['EARLY', 'LATE'])
  })

  // The sums hold both kinds (2026-12-30), so the lists under them do too.
  it('option trades stand in the list and in the groups under their stock, by the New York day they ended on', async () => {
    const option = (id, closedAt, over = {}) => ({
      id, tradeRef: `id:${id}`, underlying: 'NVDA', status: 'closed', strategyType: 'long_call', result: 'Win', entryDate: '2026-11-30', closedAt, netEntry: 500, netExit: 700,
      pnlDollar: 200, fees: 0, pnlPercent: 0.4, rMultiple: 0.4, setup: 'VCP', legs: [{ legIndex: 0, side: 'buy', contractType: 'call', expiration: '2026-12-18', strike: 200, qty: 2, entryPrice: 2.5, exitPrice: 3.5 }], ...over,
    })
    optionList = { strategies: [
      option('t1', '2026-12-03T00:30:00Z'),                                                  // the evening of December 2, and the number of a share trade
      option('o2', '2026-12-04', { status: 'expired', pnlDollar: -500, result: 'Loss' }),     // only its day is known
      option('open', null, { status: 'open', result: null }), option('old', '2026-11-20T15:00:00Z'),
    ] }
    await read()
    const rows = lines('Every trade')
    expect(rows.map((r) => [r[0], r[1].replace(/^(NVDA).*/, '$1'), r[8]])).toEqual([
      ['Dec 2, 2026', 'NVDA', '+$100.00'], ['Dec 2, 2026', 'AMD', '$0'], ['Dec 2, 2026', 'GME', '+$100.00'], ['Dec 2, 2026', 'NVDA', '+$200.00'],
      ['Dec 3, 2026', 'NVDA', '-$50.00'], ['Dec 4, 2026', 'NVDA', '-$500.00'],
    ])
    expect(rows[3][1]).toMatch(/\$200C/)
    expect(within(part('Every trade')).getByRole('columnheader', { name: 'Quantity' })).toBeInTheDocument()
    expect(asked).toContain('/api/j2/options?')
  })

  it('says how many trades have no hour, when some have none', async () => {
    const { unmount } = await read()
    expect(part('By hour').textContent).not.toMatch(/no time of exit/)
    unmount()
    results = { ...RESULTS, tradeCount: 5 }
    await read()
    expect(part('By hour').textContent).toContain('2 trades have no time of exit and are not in the hours.')
  })

  it('option trades that did not load: the share trades stand, and it is said, with Try again', async () => {
    optionList = null
    await read()
    expect(lines('Every trade')).toHaveLength(4)
    expect(within(part('Every trade')).getByText("Couldn't load the list of trades.")).toBeInTheDocument()
    optionList = { strategies: [] }
    fireEvent.click(within(part('Every trade')).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(within(part('Every trade')).queryByText("Couldn't load the list of trades.")).toBeNull())
  })

  it('a list of trades that did not load is said on the paper, with Try again', async () => {
    list = null
    await read()
    expect(await within(part('Every trade')).findByText("Couldn't load the list of trades.")).toBeInTheDocument()
    list = { trades: TRADES }
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(within(part('Every trade')).getAllByRole('row')).toHaveLength(5))
  })

  it('holds only the parts that were asked for', async () => {
    await read('period=all&sections=summary,dow')
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Summary', 'By weekday'])
    expect(screen.getByRole('banner').textContent).toBe('Trading reportAll accountsAll time')
  })

  it('says what time it is about, also when its address does not', async () => {
    await read('sections=summary')
    expect(screen.getByRole('banner').textContent).toBe('Trading reportAll accountsAll time')
  })

  it('on a phone a row of a wide table is its name and its result, with the rest named under them', async () => {
    list = { trades: [trade('t1'), trade('t2', { setup: null, rMultiple: null })] }
    await read()
    const table = (name) => within(part(name)).getByRole('table')
    const cells = (name, row = 1) => [...within(table(name)).getAllByRole('row')[row].children].map((c) => [c.dataset.place ?? c.dataset.label, 'unknown' in c.dataset])
    expect(['By weekday', 'Day by day', 'By setup', 'By symbol', 'Every trade'].map((n) => 'wide' in table(n).dataset)).toEqual([false, false, true, true, true])
    expect(cells('By setup').map(([place]) => place)).toEqual(['name', 'Trades', 'Win rate', 'Average R', 'result'])
    expect(cells('Every trade').map(([place]) => place)).toEqual(['top', 'top', 'top', 'Shares', 'Entry', 'Exit', 'low', 'low', 'result', 'low'])
    // What is not known is a dash on paper and is left out on the phone.
    expect(cells('Every trade', 2).filter(([, unknown]) => unknown)).toHaveLength(2)
    expect(lines('Every trade')[1].slice(6, 8)).toEqual(['—', '—'])
    const css = readFileSync(join(process.cwd(), 'src/pages/journal-2-0/components/ReportPage.module.css'), 'utf8')
    expect(css).toMatch(/@media screen and \(max-width: 640px\) \{\s*\.table\[data-wide\]/)
  })

  it('masks every amount in privacy mode', async () => {
    await read()
    const open = [...document.querySelectorAll('td, dd')].filter((el) => /[-+]\$/.test(el.textContent) && !el.closest('[data-private]') && !el.querySelector('[data-private]')).map((el) => el.textContent)
    expect(open).toEqual([])
    // Between its two prices the number of shares gives the amount away.
    const shares = [...within(part('Every trade')).getByRole('table').querySelectorAll('td[data-label="Shares"]')]
    expect(shares.map((td) => td.querySelector('[data-private]')?.textContent)).toEqual(['100', '100', '100', '100'])
  })
})

describe('ReportPage: the member\'s own up and down colours', () => {
  const css = readFileSync(join(process.cwd(), 'src/pages/journal-2-0/components/ReportPage.module.css'), 'utf8').replace(/\/\*[^]*?\*\//g, '')
  const screenOnly = css.slice(css.indexOf('@media screen {'), css.indexOf("[data-testid='wrapped-years']"))

  // Until 2026-12-31 the paper was green and red for everybody: for who reads by red for up, a gain in the colour of a loss.
  it.each(['blue-orange', 'red-green'])('%s: the paper has that pair, in the inks for a light ground, on the screen alone', (pair) => {
    const [up, down] = INKS.light.pairs[pair]
    expect(screenOnly).toContain(`:global(:root[data-updown='${pair}']) .wrap { --set-up: ${up}; --set-down: ${down}; }`)
    expect(css.split(`data-updown='${pair}'`)).toHaveLength(2)      // nowhere else, so the print rule still makes both black
  })
})

describe('ReportPage: printing and closing', () => {
  it('Print prints', async () => {
    const print = vi.fn()
    vi.stubGlobal('print', print)
    await read()
    fireEvent.click(screen.getByRole('button', { name: 'Print or save as PDF' }))
    expect(print).toHaveBeenCalledTimes(1)
  })

  it('marks what the paper stands in while it is open, so that the print rule can open it up', async () => {
    const { unmount } = await read()
    const marked = [...document.querySelectorAll('[data-print-path]')]
    expect(marked).toEqual(expect.arrayContaining([document.documentElement, document.body, screen.getByTestId('frame')]))
    unmount()
    expect(document.querySelectorAll('[data-print-path]')).toHaveLength(0)
  })

  it('the print rule: everything beside the paper goes, no frame cuts a page off, black on white in every theme', () => {
    const css = readFileSync(join(process.cwd(), 'src/pages/journal-2-0/components/ReportPage.module.css'), 'utf8').replace(/\/\*[^]*?\*\//g, '')
    const print = css.slice(css.indexOf('@media print'))
    expect(print).toMatch(/display: none !important/)
    expect(print).toMatch(/height: auto !important/)
    expect(print).toMatch(/overflow: visible !important/)
    expect(print).toMatch(/color-scheme: light !important/)
  })

  it('Close leads back to the Journal where the browser will not close the tab', async () => {
    vi.stubGlobal('close', vi.fn())
    await read()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(await screen.findByText('The Journal')).toBeInTheDocument()
  })
})
