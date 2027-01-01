// What was closed, as a table and on a phone as a list: what each row says, how it sorts, what a press opens, and the setup that can be
// changed where it stands. The figures themselves are lib/tradeLog.test.js, the table BookTable.test.jsx.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { standAt } from '../../../testing/clock'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { SWRConfig } from 'swr'

const screenIs = vi.hoisted(() => ({ phone: false }))
vi.mock('../../../hooks/useBreakpoint', async (real) => ({ ...(await real()), useIsPhone: () => screenIs.phone }))

import TradesTable from './TradesTable'
import { BoardChartContext, createPickStore } from '../lib/boardChart'
import { __resetNotebookFlags, latchNotebookFlags } from '../lib/offline/notebookFlags'
import { TRADE_COLUMNS } from '../lib/tradeLog'
import { contractBody, contractResponse } from '../__fixtures__/contract'

standAt('2026-12-28T15:00:00Z')

const YSS = { id: 't1', symbol: 'YSS', side: 'Long', shares: 100, entryPrice: 29.57, entryDate: '2026-04-09T00:00:00Z', exitPrice: 34.5, exitDate: '2026-04-10T00:00:00Z', originalStop: 27.9, setup: 'VCP', pnlDollar: 493, pnlDollarNet: 491.5, fees: 1.5, pnlPercent: 0.166723, rMultiple: 2.9521, holdDays: 1, result: 'Win' }
const CALL = { id: 't1', isOption: true, symbol: 'NVDA Jan 15 $140C', underlying: 'NVDA', side: 'Long call', shares: 2, entryPrice: 5, exitPrice: 8, entryDate: '2026-04-01', exitDate: '2026-04-07', pnlDollar: 596, pnlDollarNet: 596, fees: 4, pnlPercent: 0.596, rMultiple: null, holdDays: 6, result: 'Win', setup: null, strategy: { id: 't1' } }
const trade = (id, symbol, day, more) => ({ ...YSS, id, symbol, entryDate: `2026-09-${day}T00:00:00Z`, exitDate: `2026-09-${day}T00:00:00Z`, ...more })

const Where = () => { const l = useLocation(); return <output data-testid="where" data-walk={JSON.stringify(l.state?.walk)}>{l.pathname + l.search}</output> }
const at = () => screen.getByTestId('where').textContent
const walk = () => JSON.parse(screen.getByTestId('where').dataset.walk || 'null')
function log(trades, { store = null, ...rest } = {}) {
  const props = { columns: TRADE_COLUMNS, setups: ['VCP', 'Flag'], hrefOf: (t) => `/journal-2-0/trade/${t.id}?sc_side=Long`, onOption: vi.fn(), ...rest }
  const grid = <TradesTable trades={trades} {...props} />
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><MemoryRouter><Where />
      {store ? <BoardChartContext.Provider value={{ store, follows: true }}>{grid}</BoardChartContext.Provider> : grid}
    </MemoryRouter></SWRConfig>)
  return props
}
const heads = () => [...document.querySelectorAll('thead th')].map((th) => th.textContent.replace(/[▲▼]/g, ''))
const rows = () => [...document.querySelectorAll('tbody tr, li[data-book-row]')]
const rowOf = (sym) => rows().find((r) => r.textContent.includes(sym))
const cell = (sym, label) => rowOf(sym).children[heads().indexOf(label)]
const order = () => rows().map((r) => r.querySelector('td a, td button').textContent)

beforeEach(() => { globalThis.fetch = vi.fn(async () => contractResponse('plan-grades.status')) })
afterEach(() => { screenIs.phone = false; __resetNotebookFlags(); vi.restoreAllMocks() })

describe('a row', () => {
  it('every figure, the result after fees', () => {
    log([{ ...YSS, accountId: 'a2' }], { accountNames: new Map([['a2', 'Swing']]) })
    expect(Object.fromEntries(heads().map((h, i) => [h, rows()[0].children[i].querySelector('button[aria-haspopup]')?.textContent ?? rows()[0].children[i].textContent]))).toEqual({
      Symbol: 'YSS', Side: 'Long', Account: 'Swing', 'Entry date': 'Apr 9', 'Exit date': 'Apr 10', Shares: '100', Entry: '$29.57', Exit: '$34.50', 'P&L': '+$491.50', 'P&L %': '+16.67%', R: '+3.0R', Held: '1d',
      Setup: 'VCP', Result: 'Win', 'Before fees': '+$493.00', Fees: '$1.50', 'First stop': '$27.90',
    })
  })
  it('what is not there is a dash with its reason, never a zero', () => {
    log([{ ...YSS, originalStop: 0, rMultiple: null, fees: 0, setup: null }], { onSetup: null })
    const why = (label) => within(cell('YSS', label)).getByText('—').getAttribute('title')
    expect([why('R'), why('First stop'), why('Fees'), why('Setup')]).toEqual(['There was no stop, so there is nothing to compare it with.', 'There was no stop.', 'No fees.', 'No setup.'])
  })
  it("the member's own size and money can be hidden", () => {
    log([YSS])
    expect(heads().filter((h, i) => rows()[0].children[i].querySelector('[data-private]'))).toEqual(['Shares', 'P&L', 'Before fees', 'Fees'])
  })
  it.each([false, true])('holds no control inside another one (phone: %s)', (phone) => {
    screenIs.phone = phone
    log([YSS, CALL], { onSetup: vi.fn(), store: createPickStore() })
    const inside = 'button, a[href], input, select, [tabindex]'
    for (const row of rows()) for (const el of row.querySelectorAll('button, a[href]')) expect(el.querySelector(inside), el.outerHTML.slice(0, 80)).toBeNull()
    expect(rows().every((r) => r.querySelectorAll('button, a[href]').length)).toBe(true)
  })
  it('only shares that were held short stand out, as in the open book', () => {
    log([{ ...YSS, side: 'Short' }, { ...CALL, side: 'Short' }])
    expect([cell('YSS', 'Side'), cell('NVDA', 'Side')].map((el) => [el.textContent, el.children.length])).toEqual([['Short', 1], ['Short', 0]])
  })
  it('says when Compass has written about it', () => {
    log([YSS, trade('t2', 'AAPL', '10')], { reviewedIds: new Set(['t1']) })
    expect(rowOf('YSS')).toContainElement(screen.getByRole('img', { name: 'Compass reviewed this trade' }))
    expect(screen.getAllByRole('img', { name: 'Compass reviewed this trade' })).toHaveLength(1)
  })
})

describe('sorting', () => {
  it('the newest first to begin with', () => {
    log([trade('a', 'OLD', '01'), trade('b', 'NEW', '20')])
    expect(order()).toEqual(['NEW', 'OLD'])
  })
  it('by the result after fees: the one the column shows', () => {
    log([trade('a', 'GROSS', '01', { pnlDollar: 900, pnlDollarNet: 100 }), trade('b', 'NET', '02', { pnlDollar: 500, pnlDollarNet: 490 })])
    fireEvent.click(screen.getByRole('button', { name: 'P&L' }))
    expect(order()).toEqual(['NET', 'GROSS'])
    fireEvent.click(screen.getByRole('button', { name: 'P&L' }))
    expect(order()).toEqual(['GROSS', 'NET'])
  })
  it('names from A to Z; one without a setup is last both ways', () => {
    log([trade('a', 'ZZZ', '01', { setup: null }), trade('b', 'MMM', '02'), trade('c', 'AAA', '03', { setup: 'Flag' })])
    fireEvent.click(screen.getByRole('button', { name: 'Symbol' }))
    expect(order()).toEqual(['AAA', 'MMM', 'ZZZ'])
    fireEvent.click(screen.getByRole('button', { name: 'Setup' }))
    expect(order()).toEqual(['AAA', 'MMM', 'ZZZ'])
    fireEvent.click(screen.getByRole('button', { name: 'Setup' }))
    expect(order()).toEqual(['MMM', 'AAA', 'ZZZ'])
  })
})

describe('what a press opens', () => {
  it('a share trade: its own page, with the filter it was found under', async () => {
    log([YSS])
    await userEvent.setup().click(cell('YSS', 'P&L'))
    expect(at()).toBe('/journal-2-0/trade/t1?sc_side=Long')
  })
  it('the list as it stands goes along, so Previous and Next on the trade\'s page walk it', () => {
    log([trade('a', 'ZZZ', '01'), trade('b', 'MMM', '02'), CALL, trade('c', 'AAA', '03')])
    fireEvent.click(screen.getByRole('button', { name: 'Symbol' }))
    expect(order()).toEqual(['AAA', 'MMM', 'NVDA Jan 15 $140C', 'ZZZ'])
    fireEvent.click(cell('MMM', 'P&L'))
    expect([at(), walk()]).toEqual(['/journal-2-0/trade/b?sc_side=Long', ['c', 'b', 'a']])      // an option trade has no page to stop at
  })
  it('an option strategy: its window, never the share trade that happens to have the same id', async () => {
    const user = userEvent.setup()
    const { onOption } = log([YSS, CALL])
    await user.click(screen.getByRole('button', { name: 'NVDA Jan 15 $140C' }))
    await user.click(cell('NVDA Jan 15 $140C', 'P&L'))
    expect(onOption.mock.calls).toEqual([[CALL], [CALL]])
    expect(at()).toBe('/')
  })
  it('beside a chart that follows, the row goes to the chart and the symbol still opens the trade', () => {
    const store = createPickStore()
    log([YSS, CALL], { store })
    fireEvent.click(cell('YSS', 'Held'))
    expect(store.get()).toMatchObject({ sym: 'YSS', id: 't1', day: '2026-04-09' })
    expect(store.get().lines.map((l) => l.price)).toEqual([29.57, 34.5])
    expect(at()).toBe('/')
    fireEvent.click(cell('NVDA Jan 15 $140C', 'Held'))
    expect(store.get()).toMatchObject({ sym: 'NVDA', lines: [] })      // the stock's chart; the option's price is not on it
    fireEvent.click(screen.getByRole('link', { name: 'YSS' }))
    expect(at()).toBe('/journal-2-0/trade/t1?sc_side=Long')
  })
})

describe('the setup, changed where it stands', () => {
  const pick = async (user, sym, name) => {
    await user.click(screen.getByRole('button', { name: new RegExp(`^Setup for ${sym}`) }))
    await user.click(screen.getByRole('option', { name }))
  }
  it("the member's own list, and taking it off again", async () => {
    const user = userEvent.setup()
    const { onSetup } = log([YSS, trade('t2', 'AAPL', '10', { setup: null })], { onSetup: vi.fn() })
    await pick(user, 'AAPL', 'Flag')
    await pick(user, 'YSS', 'No setup')
    expect(onSetup.mock.calls.map(([t, v]) => [t.symbol, v])).toEqual([['AAPL', 'Flag'], ['YSS', null]])
    expect(at()).toBe('/')      // choosing one opens nothing
  })
  it('one that was taken off the list since is still there to keep', async () => {
    const user = userEvent.setup()
    log([{ ...YSS, setup: 'Custom XYZ' }], { onSetup: vi.fn() })
    const box = screen.getByRole('button', { name: /^Setup for YSS/ })
    expect(box).toHaveTextContent('Custom XYZ')
    await user.click(box)
    expect(screen.getAllByRole('option').map((o) => o.textContent.replace('✓', ''))).toEqual(['No setup', 'VCP', 'Flag', 'Custom XYZ'])
    expect(screen.getByRole('option', { selected: true })).toHaveTextContent('Custom XYZ')
  })
  it("an option trade's too: a broker's arrives without one", async () => {
    const user = userEvent.setup()
    const { onSetup } = log([{ ...CALL, setup: null }], { onSetup: vi.fn() })
    await pick(user, 'NVDA', 'VCP')
    expect(onSetup.mock.calls.map(([t, v]) => [t.isOption, t.id, v])).toEqual([[true, 't1', 'VCP']])
    expect(at()).toBe('/')
  })
})

// The statuses are the REAL server's answer to GET /api/j2/plan-grades/status (`__fixtures__/contract`); the ids are the ones it was asked about.
describe('a trade without a plan', () => {
  const STATUSES = contractBody('plan-grades.status').statuses
  const FOUR = [trade('pg-unplanned', 'AAA', '04'), trade('pg-planned', 'BBB', '03'), trade('pg-pick', 'CCC', '02'), { ...CALL, id: 'o' }]
  it('is said beside its symbol; every row stays, and an option is not asked about', async () => {
    latchNotebookFlags({ notebook_plan_grading_enabled: true })
    log(FOUR)
    const mark = await screen.findByTestId('unplanned-chip')
    expect(['pg-unplanned', 'pg-planned', 'pg-pick'].map((id) => STATUSES[id].status)).toEqual(['unplanned', 'planned', 'needs_pick'])
    expect(rowOf('AAA')).toContainElement(mark)
    expect(mark).toHaveTextContent('Unplanned. No plan was written for this trade before entry.')      // the rest is for a screen reader
    expect(screen.getAllByTestId('unplanned-chip')).toHaveLength(1)
    expect(rows()).toHaveLength(4)
    expect(String(globalThis.fetch.mock.calls[0][0])).toBe('/api/j2/plan-grades/status?ids=pg-pick,pg-planned,pg-unplanned')
  })
  it('is not said on every row of a member who writes no plans', async () => {
    latchNotebookFlags({ notebook_plan_grading_enabled: true })
    globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ statuses: { a: { status: 'unplanned' }, b: { status: 'unplanned' } } }) }))
    log([trade('a', 'AAA', '04'), trade('b', 'BBB', '03')])
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 30))
    expect(screen.queryByTestId('unplanned-chip')).toBeNull()
  })
  it('is not guessed: nothing is said while grading is off or when the answer did not come', async () => {
    log(FOUR)
    expect(globalThis.fetch).not.toHaveBeenCalled()
    document.body.innerHTML = ''
    latchNotebookFlags({ notebook_plan_grading_enabled: true })
    globalThis.fetch = vi.fn(async () => contractResponse('plan-grades.status.too-many'))
    log(FOUR)
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 30))
    expect(screen.queryByTestId('unplanned-chip')).toBeNull()
  })
})

describe('on a phone', () => {
  beforeEach(() => { screenIs.phone = true })
  it('two short lines a trade, no table, and nothing to type in', () => {
    log([YSS, CALL])
    expect(document.querySelector('table, select, input')).toBeNull()
    expect(within(rowOf('YSS')).getByText('+$491.50')).toHaveAttribute('data-private')
    expect(rowOf('YSS')).toHaveTextContent('YSS+$491.50+16.67%Long 100 · Apr 9 – Apr 10 · VCP+3.0R')
    expect(rowOf('NVDA')).toHaveTextContent('Long call · 2 contracts · Apr 1 – Apr 7')
  })
  // Its name says call or put, and never whether it was bought or sold: that is the opposite risk (until 2026-12-31 the row left it out).
  it.each([['Short put', 1, 'Short put · 1 contract · '], ['Short', 3, 'Short · 3 contracts · ']])('an option says how it was held, in the words of the table: %s', (side, shares, says) => {
    log([{ ...CALL, side, shares }])
    expect(rowOf('NVDA')).toHaveTextContent(says)
  })
  it('the whole row opens it: a page for shares, the window for an option', () => {
    const { onOption } = log([YSS, CALL])
    fireEvent.click(screen.getByRole('button', { name: 'Open NVDA Jan 15 $140C' }))
    expect(onOption).toHaveBeenCalledWith(CALL)
    fireEvent.click(screen.getByRole('link', { name: 'Open YSS' }))
    expect([at(), walk()]).toEqual(['/journal-2-0/trade/t1?sc_side=Long', ['t1']])
  })
  it('beside a chart that follows, the row goes to the chart and the symbol opens the trade', () => {
    const store = createPickStore()
    log([YSS], { store })
    fireEvent.click(screen.getByRole('button', { name: 'Show YSS on the chart' }))
    expect(store.get()).toMatchObject({ sym: 'YSS' })
    expect(rowOf('YSS')).toHaveAttribute('data-on-chart')
    fireEvent.click(screen.getByRole('link', { name: 'YSS' }))
    expect(at()).toBe('/journal-2-0/trade/t1?sc_side=Long')
  })
  it('is the same one Tab stop, takes letters, and can be landed on', () => {
    log([trade('a', 'NVDA', '20'), trade('b', 'TSLA', '15'), trade('c', 'CRWD', '05')])
    const list = document.querySelector('[data-route-landing]')
    expect([list.tagName, list.getAttribute('aria-label')]).toEqual(['UL', 'Trades'])
    expect(list.querySelectorAll('[tabindex="0"]')).toHaveLength(1)
    const first = screen.getByRole('link', { name: 'Open NVDA' })
    first.focus()
    fireEvent.keyDown(first, { key: 'c' })
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Open CRWD' }))
    fireEvent.keyDown(document.activeElement, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Open TSLA' }))
  })
  it('a hundred to begin with, and more on demand', () => {
    log(Array.from({ length: 130 }, (_, i) => trade(`x${i}`, `S${i}`, '10')))
    expect(rows()).toHaveLength(100)
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(rows()).toHaveLength(130)
  })
})
