/**
 * The Scanner widget on the /charts board (owner 11-28, design A "library rail"):
 *   B1 nothing open: the scan library and an "Open a scan" pane with New scan
 *   B2 picking a starter scan from the rail opens it in the watchlist table, with the scan's criteria as its columns
 *      (a ✓ column for a yes/no criterion) and its own sort
 *   B3 New scan swaps the results for the builder; Cancel brings them back
 *   B4 a curated live scan still opens through ScannerResults (the bare preset key every saved widget holds)
 */
import { render, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { SWRConfig } from 'swr'
import { vi, describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest'

const tableProps = []
vi.mock('../../Watchlists', () => ({
  default: (p) => { tableProps.push(p); return <div data-testid="table">table:{p.pickName}{p.pickTitleBefore}{p.pickTitleAfter}</div> },
}))
vi.mock('./ScannerResults', () => ({ default: ({ scanKey }) => <div data-testid="preset">preset:{scanKey}</div> }))
vi.mock('./ScanBuilder', () => ({ default: ({ onCancel }) => <div data-testid="builder"><button onClick={onCancel}>cancel-build</button></div> }))

import ScannerWidget from './ScannerWidget'
import { UctHeaderSlotContext } from '../uctHeaderSlot'

const STARTER = {
  id: 'starter_x', name: 'Leaders test', group: 'Momentum leaders', description: 'd',
  spec: { filters: [{ key: 'adr_pct', op: 'gte', min: 4 }, { key: 'ema20_rising', op: 'eq', value: 1 }, { key: 'close_cv_pct', op: 'lte', max: 2 }], sort: { key: 'close_cv_pct', dir: 'asc' } },
}
const META = {
  categories: [{ key: 'technical', label: 'Technical' }],
  filters: [
    { key: 'adr_pct', label: 'ADR %', type: 'range', unit: '%', column: 'adr_pct', category: 'technical' },
    { key: 'ema20_rising', label: 'EMA20 Rising', type: 'bool', column: 'ema20_rising', category: 'technical' },
    { key: 'close_cv_pct', label: 'Close Tightness (CV)', type: 'range', unit: '%', column: 'close_cv_pct', category: 'technical' },
  ],
}
const scanBodies = []
const asofBodies = []
// the server's entry rule (asof_scan.ENTRY_RULE); B5b clears it to play a pre-fix server's answer
const asofEntryRule = { v: 'next_session_close' }
const realFetch = globalThis.fetch
const RealRO = globalThis.ResizeObserver
const realWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} disconnect() {} }
  window.ResizeObserver = globalThis.ResizeObserver
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 900 })
  globalThis.fetch = vi.fn(async (url, init) => {
    const u = String(url)
    const ok = (body) => ({ ok: true, status: 200, json: async () => body })
    if (u.includes('/api/screener/saved-screens')) return ok({ saved: [], starters: [STARTER] })
    if (u.includes('/api/screener/community-screens')) return ok({ screens: [] })
    if (u.includes('/api/screener/meta')) return ok(META)
    if (u.includes('/api/screener/asof/info')) return ok({ earliest: '2016-01-04', latest: '2026-11-26', sessions: 2700 })
    if (u.includes('/api/screener/asof')) {
      asofBodies.push(JSON.parse(init.body))
      return ok({ job: 'j1', state: 'done', done: 2, total: 2, result: {
        requested: '2024-11-28', session: '2024-11-27', market_closed: true, universe: 3381, total: 1,
        entry: '2024-11-29', ...(asofEntryRule.v ? { entry_rule: asofEntryRule.v } : {}),
        rows: [{ ticker: 'AAA', price: 10, chg_pct_1d: 1.5, adr_pct: 4.2, close_cv_pct: 0.9, close_then: 10, entry_move_pct: 2, fwd_1m: 12.5, fwd_3m: -3, since_pct: 40 }],
      } })
    }
    if (u.includes('/api/screener/scan')) {
      scanBodies.push(JSON.parse(init.body))
      return ok({ total: 2, rows: [{ ticker: 'AAA', close_cv_pct: 1.2 }, { ticker: 'BBB', close_cv_pct: 0.8 }], snapshot_date: '2026-11-27' })
    }
    return ok({})
  })
})
afterAll(() => {
  globalThis.fetch = realFetch
  globalThis.ResizeObserver = RealRO
  window.ResizeObserver = RealRO
  if (realWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', realWidth)
})
afterEach(() => { cleanup(); tableProps.length = 0; scanBodies.length = 0; asofBodies.length = 0; asofEntryRule.v = 'next_session_close' })

function Board({ initial = {} }) {
  const [opts, setOpts] = useState(initial)
  const [ctrl] = useState(() => document.createElement('span'))
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <UctHeaderSlotContext.Provider value={{ row: null, rowAlways: null, controls: ctrl, claim: null }}>
        <ScannerWidget color="A" opts={opts} onOptsChange={setOpts} />
      </UctHeaderSlotContext.Provider>
    </SWRConfig>
  )
}

describe('Scanner widget on the board', () => {
  it('B1 nothing open: the library rail and an Open a scan pane', async () => {
    render(<Board />)
    expect(screen.getByRole('navigation', { name: 'Scan library' })).toBeTruthy()
    expect(screen.getByText('Open a scan')).toBeTruthy()
    await screen.findByText('Leaders test')
    expect(screen.getByRole('tab', { name: 'Community' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'My scans' })).toBeTruthy()
  })

  it('B2 a starter scan opens in the watchlist table with its criteria as columns', async () => {
    render(<Board />)
    fireEvent.click(await screen.findByText('Leaders test'))
    await waitFor(() => expect(tableProps.at(-1)?.scanSymbols).toEqual(['AAA', 'BBB']))
    const p = tableProps.at(-1)
    expect(p.pickList).toBe('__scan__')
    expect(p.defaultColCfg.order).toEqual(['flag', 'sym', 'chg', 'price', 'adr', 'sc:ema20_rising', 'sc:close_cv_pct'])
    expect(p.defaultColCfg.sort).toEqual({ key: 'sc:close_cv_pct', dir: 'asc' })
    expect(p.scanColumns['sc:ema20_rising']).toMatchObject({ check: true, cells: { AAA: true, BBB: true } })
    expect(p.scanColumns['sc:close_cv_pct'].cells.BBB.v).toBeCloseTo(0.8)
    // the scan run asked for the criteria column it shows
    expect(scanBodies.at(-1).columns).toEqual(['ticker', 'close_cv_pct'])
  })

  it('B3 New scan opens the builder; Cancel returns', async () => {
    render(<Board />)
    await screen.findByText('Leaders test')
    fireEvent.click(screen.getAllByRole('button', { name: /New scan/ })[0])
    expect(await screen.findByTestId('builder')).toBeTruthy()
    fireEvent.click(screen.getByText('cancel-build'))
    expect(screen.getByText('Open a scan')).toBeTruthy()
  })

  it('B4 a curated live scan (bare preset key) still opens through ScannerResults', () => {
    render(<Board initial={{ scanKey: 'highest-volume-1y', scanName: 'Highest Volume In 1-Year' }} />)
    expect(screen.getByTestId('preset').textContent).toBe('preset:highest-volume-1y')
  })

  it('B5 a past day lists that day’s values and what came next', async () => {
    render(<Board initial={{ scanKey: 'starter:starter_x', scanName: 'Leaders test', scanSpec: STARTER.spec, scanAsOf: '2024-11-28' }} />)
    await waitFor(() => expect(tableProps.at(-1)?.scanSymbols).toEqual(['AAA']))
    expect(asofBodies.at(-1)).toEqual({ spec: STARTER.spec, date: '2024-11-28' })
    const p = tableProps.at(-1)
    // no live watchlist column: ADR is read from that day's row, not the live `adr` column
    expect(p.defaultColCfg.order).toEqual(['flag', 'sym', 'h:close', 'h:chg', 'sc:adr_pct', 'sc:ema20_rising', 'sc:close_cv_pct',
      'h:entry', 'h:fwd1w', 'h:fwd1m', 'h:fwd3m', 'h:fwd6m', 'h:since'])
    expect(p.scanColumns['sc:adr_pct'].cells.AAA.v).toBeCloseTo(4.2)
    expect(p.scanColumns['h:entry'].cells.AAA.t).toBe('+2.0%')
    expect(p.scanColumns['h:fwd1m'].cells.AAA.t).toBe('+12.5%')
    expect(p.scanColumns['h:fwd3m'].cells.AAA.t).toBe('-3.0%')
    render(p.pickSubHeader)
    // owner 12-03: a short banner — what it is, the day in full, how many of the universe matched
    expect(screen.getByText('Historical scan results')).toBeTruthy()
    expect(screen.getByText('Screened on Wednesday, November 27, 2024')).toBeTruthy()
    expect(screen.getByText(/Market closed Nov 28, 2024, showing the trading day before/)).toBeTruthy()
    const count = screen.getByText('1 of 3,381 stocks in the universe matched.')
    // ⛔ the fine print is still there, one hover away: the entry day (the next session's close, never the screened
    // day's) and the today-sourced classification
    expect(count.getAttribute('title')).toMatch(/measured from Fri, Nov 29, 2024's close/)
    expect(count.getAttribute('title')).toMatch(/Sector, industry, theme, type, exchange, country, IPO date and company name are today's classification, not that day's\./)
    expect(screen.queryByText(/published the next morning\), entered at/)).toBeNull()
    // the footer is one short line
    render(p.scanFooter)
    expect(screen.getByText('1 stock · Nov 27, 2024')).toBeTruthy()
    // no workspace replay here (a bare board): no replay chip
    expect(screen.queryByRole('button', { name: 'Replay this day' })).toBeNull()
  })

  it('B5b a past-day result measured the old way (no entry rule) is never shown', async () => {
    asofEntryRule.v = null
    render(<Board initial={{ scanKey: 'starter:starter_x', scanName: 'Leaders test', scanSpec: STARTER.spec, scanAsOf: '2024-11-28' }} />)
    expect(await screen.findByText(/measured the old way/)).toBeTruthy()
    expect(tableProps.some((p) => (p.scanSymbols || []).includes('AAA'))).toBe(false)
  })

  it('B6 the As-of picker sets a past day and Back to today returns', async () => {
    render(<Board initial={{ scanKey: 'starter:starter_x', scanName: 'Leaders test', scanSpec: STARTER.spec }} />)
    await waitFor(() => expect(tableProps.length).toBeGreaterThan(0))
    const { container } = render(<>{tableProps.at(-1).pickTitleAfter}</>)
    fireEvent.click(container.querySelector('[data-guide="scanner.asOf"]'))
    // the chart's own calendar, with the line saying what this is
    expect(await screen.findByText('Check this scan on a past date.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Go to a date'), { target: { value: '11282024' } })
    fireEvent.click(screen.getByRole('button', { name: 'Go' }))
    await waitFor(() => expect(asofBodies.length).toBe(1))
    expect(asofBodies[0].date).toBe('2024-11-28')
  })
})
