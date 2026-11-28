// DP (C8): dark pool prints as a board panel. Rails:
//   * one stock: the page's two reads (prints, levels), which fail apart; newest first; no cap;
//   * the market: the held aggregated window (computing is a working state that asks again), the
//     last session by default, five sessions and today so far by chip or word, written back;
//   * an empty list is "no large print", never "no dark pool trading"; a failed read has Retry;
//   * no market cap anywhere (the page's is Yahoo-backed); no print is called a buy or a sell;
//   * "Open the full page" keeps the old door; rows publish their symbols; no hard-coded color; axe.
// Every number is invented; the fixtures are the routes' real shape with made-up tickers.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

vi.mock('../../../utils/jsonFetcher', () => ({ default: vi.fn() }))
const market = { isOpen: true, isPremarket: false, isExtended: false, isHalfDay: false }
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => market }))
import jsonFetcher from '../../../utils/jsonFetcher'
import { PanelFreshnessContext, PanelListContext, TerminalPanelContext } from '../../../components/terminal'
import DarkPoolPanel, { DP_SOURCE, PAGE_ROWS, dpMarketUrl, dpPrintsUrl, dpZonesUrl } from './DarkPoolPanel'
import { colourLiteralsIn } from '../__tests__/themeScope'
import { expectNoAxeViolations } from '../../journal-2-0/a11y/axeHarness'

const print = (over = {}) => ({ date: '11/26', dateLong: 'Nov 26, 2026', dateRaw: '11/26/2026', price: 101.25, notional: 12.5e6,
  pctAvgVol: 350, volume: 123457, type: 'B', ...over })
const prints = (over = {}) => ({ ticker: 'ZZA', days: 30, count: 2, totalNotional: 20.5e6,
  prints: [print({ isLatest: true }), print({ date: '11/20', dateLong: 'Nov 20, 2026', dateRaw: '11/20/2026', price: 98, notional: 8e6, pctAvgVol: null })], ...over })
const zones = (over = {}) => ({ ticker: 'ZZA', days: 180, zonePct: 0.02, count: 1, totalNotional: 40e6,
  zones: [{ price: 99.5, priceLow: 97.5, priceHigh: 101.5, notional: 40e6, volume: 400000, printCount: 4, dateLong: 'Nov 26, 2026', dateRaw: '11/26/2026' }], ...over })
const item = (t, n, over = {}) => ({ t, cat: 'Large', n, lo: 10, hi: 12, last: 11.5, vwap: 11, c: 3, days: 1, pos: 0, pct: 0, u: false,
  prices: [11], w: [1], top5: [], bigPrint: 11.6, bigPrintN: n / 2, bigPrintDk: '2026-11-27', bigPrintDate: '11/27', bigPrintPctAvgVol: 120,
  avg30: 0, industry: 'x', sector: 'Technology', securityType: 'Equity', accDist: 'Acc', mktcap: 0, signals: [], ...over })
const agg = (items, over = {}) => ({ dates: ['2026-11-27'], dateLabels: ['Nov 27'],
  meta: { generatedAt: 'x', dateRange: 'Nov 27, 2026', tradingDays: 1, totalTrades: 9, totalTickers: items.length, totalNotional: 1.2e9 },
  categories: [], above: [], below: [], unusual: [], phantom: [], options: [], alpha: [], cancelled: [], allItems: items, themes: [], ...over })
const fail = (status) => Object.assign(new Error(`http ${status}`), { status })
const PENDING = Symbol('pending')
function serve(routes) {
  jsonFetcher.mockImplementation((url) => {
    const hit = routes[url]
    if (hit === undefined) return Promise.reject(fail(500))
    if (hit === PENDING) return new Promise(() => {})
    return hit instanceof Error ? Promise.reject(hit) : Promise.resolve(hit)
  })
}
const asked = () => [...new Set(jsonFetcher.mock.calls.map(([url]) => url))]

function renderPanel(props = {}, { rerun = vi.fn(), setFreshness = vi.fn(), publishRows = vi.fn(), code = 'DP' } = {}) {
  render(
    <MemoryRouter>
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <PanelFreshnessContext.Provider value={setFreshness}>
          <PanelListContext.Provider value={{ open: vi.fn(), run: vi.fn(), rerun, publish: vi.fn(), publishRows }}>
            <TerminalPanelContext.Provider value={{ code, density: 'comfortable', inset: true }}>
              <DarkPoolPanel {...props} />
            </TerminalPanelContext.Provider>
          </PanelListContext.Provider>
        </PanelFreshnessContext.Provider>
      </SWRConfig>
    </MemoryRouter>,
  )
  return { rerun, setFreshness, publishRows }
}
const HERE = path.dirname(fileURLToPath(import.meta.url))
const syms = () => screen.getAllByTestId('terminal-dp-row').map((r) => r.dataset.sym)
const TICKER = { [dpPrintsUrl('ZZA')]: prints(), [dpZonesUrl('ZZA')]: zones() }

beforeEach(() => { jsonFetcher.mockReset(); market.isOpen = true })

describe('one stock: NVDA DP', () => {
  it('reads the page\'s two routes, lists prints newest first, and the levels', async () => {
    serve(TICKER)
    const { setFreshness } = renderPanel({ sym: 'zza' })
    await screen.findByTestId('terminal-dp-prints')
    expect(asked().sort()).toEqual(['/api/darkpool/ticker-detail?sym=ZZA&days=30&limit=100', '/api/darkpool/zones?sym=ZZA&days=180&limit=10'])
    const rows = screen.getAllByTestId('terminal-dp-print')
    expect(rows.map((r) => r.dataset.day)).toEqual(['2026-11-26', '2026-11-20'])
    expect(rows[0]).toHaveTextContent('$12.5M')
    expect(rows[0]).toHaveTextContent('123,457 shares')
    expect(rows[1]).toHaveTextContent('not given')     // an absent % of average volume is never 0%
    expect(screen.getByTestId('terminal-dp-prints-total')).toHaveTextContent('2 prints, $20.5M in all')
    expect(screen.getAllByTestId('terminal-dp-zone')[0]).toHaveTextContent('$97.50 to $101.50')
    const report = setFreshness.mock.calls.map(([r]) => r).filter(Boolean).pop()
    expect(report.source).toBe(DP_SOURCE)
    expect(report.age.asOfDate).toBe('2026-11-26')
  })

  it('the two reads fail apart: levels failing keeps the prints, prints failing keeps the levels', async () => {
    serve({ [dpPrintsUrl('ZZA')]: prints(), [dpZonesUrl('ZZA')]: fail(500) })
    renderPanel({ sym: 'ZZA' })
    await screen.findByTestId('terminal-dp-prints')
    expect(await screen.findByTestId('terminal-dp-zones-error')).toBeTruthy()
    cleanup()
    serve({ [dpPrintsUrl('ZZA')]: fail(500), [dpZonesUrl('ZZA')]: zones() })
    renderPanel({ sym: 'ZZA' })
    await screen.findByTestId('terminal-dp-zones')
    expect(await screen.findByTestId('terminal-dp-prints-error')).toBeTruthy()
  })

  it('both failing is one failed read with Retry; signed out says so', async () => {
    serve({})
    renderPanel({ sym: 'ZZA' })
    const box = await screen.findByTestId('terminal-dp-error')
    expect(within(box).getByRole('button', { name: 'Retry' })).toBeTruthy()
    cleanup()
    serve({ [dpPrintsUrl('ZZA')]: fail(401), [dpZonesUrl('ZZA')]: fail(401) })
    renderPanel({ sym: 'ZZA' })
    expect(await screen.findByTestId('terminal-dp-error')).toHaveTextContent('You are signed out')
  })

  it('no print is "no large print", never "no dark pool trading"', async () => {
    serve({ [dpPrintsUrl('ZZA')]: prints({ prints: [], count: 0, totalNotional: 0 }), [dpZonesUrl('ZZA')]: zones({ zones: [] }) })
    renderPanel({ sym: 'ZZA' })
    expect(await screen.findByTestId('terminal-dp-no-prints')).toHaveTextContent('No large dark pool print of ZZA')
    expect(screen.getByTestId('terminal-dp-no-prints')).toHaveTextContent('Smaller off-exchange trades happen and are not kept')
    expect(screen.getByTestId('terminal-dp-no-zones')).toBeTruthy()
  })

  it('the full-page link is the page on this ticker', async () => {
    serve(TICKER)
    renderPanel({ sym: 'ZZA' })
    await screen.findByTestId('terminal-dp-prints')
    expect(screen.getByTestId('terminal-dp-full').getAttribute('href')).toBe('/dark-pool?ticker=ZZA')
  })
})

describe('the market: DP', () => {
  it('the last session by default, biggest total first, the symbols published, no market cap', async () => {
    serve({ [dpMarketUrl('last')]: agg([item('ZZB', 5e6), item('ZZA', 9e7, { securityType: 'ETF/Fund' })]) })
    const { publishRows, setFreshness } = renderPanel()
    await screen.findByTestId('terminal-dp-table')
    expect(asked()).toEqual(['/api/darkpool/aggregated?days=1'])
    expect(syms()).toEqual(['ZZA', 'ZZB'])
    expect(screen.getAllByTestId('terminal-dp-row')[0]).toHaveTextContent('fund')
    expect(screen.getAllByTestId('terminal-dp-row')[0]).toHaveTextContent('at or above the average print price')
    expect(document.body.textContent).not.toMatch(/market cap\b(?! is)/i)
    expect(document.body.textContent).not.toMatch(/\bbought\b(?! or)|\bbuying\b|\bselling\b/i)
    expect(publishRows).toHaveBeenCalled()
    const report = setFreshness.mock.calls.map(([r]) => r).filter(Boolean).pop()
    expect(report.age.asOfDate).toBe('2026-11-27')
  })

  it('a cold window is a working state that fills in on its own', async () => {
    serve({ [dpMarketUrl('last')]: { status: 'computing', days: 1, all_data: false } })
    renderPanel()
    expect(await screen.findByTestId('terminal-dp-computing')).toHaveTextContent('That is not the same as no prints')
    expect(screen.queryByTestId('terminal-dp-table')).toBeNull()
  })

  it('a chip asks for that window and writes it back; a typed word seeds it', async () => {
    serve({ [dpMarketUrl('last')]: agg([item('ZZA', 9e7)]), [dpMarketUrl('week')]: agg([item('ZZC', 9e7)], { dates: ['2026-11-21', '2026-11-27'] }) })
    const { rerun } = renderPanel()
    await screen.findByTestId('terminal-dp-table')
    fireEvent.click(screen.getByTestId('terminal-dp-view-week'))
    expect(rerun).toHaveBeenCalledWith('DP 5D')
    await screen.findByText('ZZC')
    expect(asked()).toContain('/api/darkpool/aggregated?days=5')
    cleanup()
    jsonFetcher.mockReset()
    serve({ [dpMarketUrl('today')]: { payload: agg([item('ZZD', 9e7)]), stats: { total_rows: 3, tickers: 1, date: '11/28/2026', total_notional: 9e7, last_timestamp: '14:31:05' } } })
    renderPanel({ view: 'today' })
    await screen.findByText('ZZD')
    expect(asked()).toEqual(['/api/darkpool/today'])
    expect(screen.getByTestId('terminal-dp-today-note')).toHaveTextContent('Newest print stamp: 14:31:05')
  })

  it('today with nothing yet is "no large print today", and a closed market says so', async () => {
    market.isOpen = false
    serve({ [dpMarketUrl('today')]: { payload: agg([], { dates: [] }), stats: { total_rows: 0 } } })
    renderPanel({ view: 'today' })
    expect(await screen.findByTestId('terminal-dp-empty')).toHaveTextContent('No large print is on record today yet')
    expect(screen.getByTestId('terminal-dp-today-note')).toHaveTextContent('The market is closed')
  })

  it('a long list shows 50 and counts the rest, never drops them silently', async () => {
    serve({ [dpMarketUrl('last')]: agg(Array.from({ length: 70 }, (_, i) => item(`Z${String(i).padStart(3, '0')}`, 1e9 - i))) })
    renderPanel()
    await screen.findByTestId('terminal-dp-table')
    expect(syms()).toHaveLength(PAGE_ROWS)
    expect(screen.getByTestId('terminal-dp-cut')).toHaveTextContent('Showing the first 50 of 70')
    fireEvent.click(screen.getByTestId('terminal-dp-more'))
    expect(syms()).toHaveLength(70)
  })

  it('a failed read is an error with Retry, not an empty list', async () => {
    serve({})
    renderPanel()
    const box = await screen.findByTestId('terminal-dp-error')
    expect(within(box).getByRole('button', { name: 'Retry' })).toBeTruthy()
    expect(screen.queryByTestId('terminal-dp-empty')).toBeNull()
    cleanup()
    serve({ [dpMarketUrl('last')]: { nothing: true } })
    renderPanel()
    expect(await screen.findByTestId('terminal-dp-error')).toHaveTextContent('came back in a form this panel cannot read')
  })

  it('the full-page link is the whole Dark Pool page', async () => {
    serve({ [dpMarketUrl('last')]: agg([item('ZZA', 9e7)]) })
    renderPanel()
    await screen.findByTestId('terminal-dp-table')
    expect(screen.getByTestId('terminal-dp-full').getAttribute('href')).toBe('/dark-pool')
  })
})

describe('DP adds no Yahoo read', () => {
  it('the panel and its model never call the market-cap batch', () => {
    for (const f of ['DarkPoolPanel.jsx', 'darkPoolModel.js']) {
      const text = fs.readFileSync(path.join(HERE, f), 'utf8').replace(/^\s*\/\/.*$/gm, '')
      expect(text, f).not.toMatch(/mktcap-batch|mktcap_batch/)
    }
  })

  it('the panel and its model hold no hard-coded color', () => {
    for (const f of ['DarkPoolPanel.jsx', 'darkPoolModel.js']) {
      const text = fs.readFileSync(path.join(HERE, f), 'utf8')
      expect(colourLiteralsIn(`pages/terminal/panels/${f}`, text).map((h) => h.lit), f).toEqual([])
    }
  })
})

describe('DP accessibility', () => {
  it('one stock, the market list and the working state pass axe', async () => {
    serve(TICKER)
    renderPanel({ sym: 'ZZA' })
    await screen.findByTestId('terminal-dp-prints')
    await screen.findByTestId('terminal-dp-zones')
    await expectNoAxeViolations(document.body.firstElementChild)
    cleanup()
    serve({ [dpMarketUrl('last')]: agg([item('ZZA', 9e7), item('ZZB', 5e6)]) })
    renderPanel()
    await screen.findByTestId('terminal-dp-table')
    await expectNoAxeViolations(document.body.firstElementChild)
    cleanup()
    serve({ [dpMarketUrl('last')]: { status: 'computing' } })
    renderPanel()
    await screen.findByTestId('terminal-dp-computing')
    await expectNoAxeViolations(document.body.firstElementChild)
  })
})
