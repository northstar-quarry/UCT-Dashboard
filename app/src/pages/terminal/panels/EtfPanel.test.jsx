// ETF: rendered text and real behaviour against a fake network (the three routes are served by a
// fake `fetch`; nothing on the panel's path is mocked).
//   * a stock shows its leveraged / inverse family and says plainly that the reverse lookup is not held;
//   * an ETF shows its holdings, top weights first, with the rest counted;
//   * a leveraged ETF names its underlying and marks itself in the family;
//   * a 402 on the family is a plan note, an ETF with no holdings is an error with Retry,
//     and both reads failing is one error with Retry (never "no ETFs");
//   * the registry: `NVDA ETF` resolves to this panel;
//   * D5 look-through: which ETFs hold a stock; an ETF by sector and country; off, not on our plan,
//     failed (Retry), computing (asks again); axe on the new states.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react'
import { SWRConfig } from 'swr'

import EtfPanel, { ETF_SYMBOLS_URL, HOLDINGS_SHOWN, familyRows, familyUrl, holdingsUrl } from './EtfPanel'
import { ViewHost, savedView } from '../__tests__/panelViewHarness'
import { BY_CODE, variantFor } from '../functions'
import { PANEL_IMPORTERS } from '../panels'
import parseCommand from '../parseCommand'
import { exposureUrl } from './etfExposureModel'
import { expectNoAxeViolations } from '../../journal-2-0/a11y/axeHarness'

const NVDA_FAMILY = {
  underlying: 'NVDA', best_long: 'NVDL', best_short: 'NVDS',
  long: [{ ticker: 'NVDL', name: 'GraniteShares 2x Long NVDA', factor: 2, avg_dollar_vol: 1.2e9 }],
  short: [{ ticker: 'NVDS', name: 'Tradr 1.5x Short NVDA', factor: 1.5, avg_dollar_vol: 3.4e7 }],
}
const EMPTY_FAMILY = { underlying: null, long: [], short: [], best_long: null, best_short: null }
const SMH_HOLDINGS = {
  symbol: 'SMH',
  holdings: Array.from({ length: 30 }, (_, i) => ({ sym: i === 0 ? 'NVDA' : `S${i}`, name: `Name ${i}`, weight: 20 - i * 0.5, sector: 'Technology' })),
}

const realFetch = globalThis.fetch
function serve(routes) {
  globalThis.fetch = vi.fn(async (url) => {
    const hit = routes[String(url)]
    if (hit === undefined) return new Response('{}', { status: 404 })
    if (typeof hit === 'number') return new Response('{"detail":"x"}', { status: hit })
    return new Response(JSON.stringify(hit), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
}
function renderPanel(sym) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <EtfPanel sym={sym} />
    </SWRConfig>,
  )
}
afterEach(() => { cleanup(); globalThis.fetch = realFetch })

describe('familyRows', () => {
  it('lists long then short, upper-cased, with a side', () => {
    expect(familyRows(NVDA_FAMILY).map((r) => `${r.ticker}:${r.dir}`)).toEqual(['NVDL:Long', 'NVDS:Short'])
    expect(familyRows(null)).toEqual([])
  })
})

describe('EtfPanel', () => {
  it('a stock: its leveraged and inverse ETFs, and an honest note about the reverse lookup', async () => {
    serve({ [holdingsUrl('NVDA')]: { symbol: 'NVDA', holdings: [] }, [familyUrl('NVDA')]: NVDA_FAMILY, [ETF_SYMBOLS_URL]: { symbols: ['SMH', 'SPY'] } })
    renderPanel('NVDA')
    const fam = await screen.findByTestId('terminal-etf-family')
    expect(within(fam).getByTestId('terminal-etf-family-row-NVDL').textContent).toContain('2x')
    expect(within(fam).getByTestId('terminal-etf-family-row-NVDS').textContent).toContain('Short')
    expect(within(fam).getByTestId('terminal-etf-family-row-NVDS').textContent).toContain('1.5x')
    expect(screen.getByTestId('terminal-etf-no-reverse').textContent).toContain('which index ETFs hold NVDA')
    expect(screen.queryByTestId('terminal-etf-holdings-error')).toBeNull()
  })

  it('an ETF: its holdings, top weights first, the rest counted', async () => {
    serve({ [holdingsUrl('SMH')]: SMH_HOLDINGS, [familyUrl('SMH')]: EMPTY_FAMILY, [ETF_SYMBOLS_URL]: { symbols: ['SMH'] } })
    renderPanel('SMH')
    const table = await screen.findByTestId('terminal-etf-holdings')
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows).toHaveLength(HOLDINGS_SHOWN)
    expect(rows[0].textContent).toContain('NVDA')
    expect(rows[0].textContent).toContain('20%')
    expect(screen.getByTestId('terminal-etf-more').textContent).toContain(`top ${HOLDINGS_SHOWN} of 30`)
    expect(screen.getByTestId('terminal-etf-family-empty').textContent).toContain('SMH is a fund. This list covers leveraged ETFs on single stocks')
  })

  it('a stock with no single-stock leveraged ETFs says so, naming the scope', async () => {
    serve({ [holdingsUrl('ACME')]: { symbol: 'ACME', holdings: [] }, [familyUrl('ACME')]: EMPTY_FAMILY, [ETF_SYMBOLS_URL]: { symbols: [] } })
    renderPanel('ACME')
    expect((await screen.findByTestId('terminal-etf-family-empty')).textContent)
      .toBe('No single-stock leveraged or inverse ETFs track ACME.')
  })

  it('a leveraged ETF names its underlying and marks itself', async () => {
    serve({ [holdingsUrl('NVDL')]: { symbol: 'NVDL', holdings: [] }, [familyUrl('NVDL')]: NVDA_FAMILY, [ETF_SYMBOLS_URL]: { symbols: [] } })
    renderPanel('NVDL')
    await screen.findByTestId('terminal-etf-family')
    expect(screen.getByText('NVDL is a leveraged ETF on NVDA. The NVDA family:')).toBeTruthy()
    expect(screen.getByTestId('terminal-etf-family-row-NVDL').textContent).toContain('(this one)')
  })

  it('a 402 on the family is a plan note; the holdings still render', async () => {
    serve({ [holdingsUrl('SMH')]: SMH_HOLDINGS, [familyUrl('SMH')]: 402, [ETF_SYMBOLS_URL]: { symbols: ['SMH'] } })
    renderPanel('SMH')
    expect((await screen.findByTestId('terminal-etf-family-error')).textContent).toContain('paid plan')
    expect(screen.getByTestId('terminal-etf-holdings')).toBeTruthy()
  })

  it('a known ETF with no holdings is an error with Retry, never "holds nothing"', async () => {
    serve({ [holdingsUrl('SPY')]: { symbol: 'SPY', holdings: [] }, [familyUrl('SPY')]: EMPTY_FAMILY, [ETF_SYMBOLS_URL]: { symbols: ['SPY'] } })
    renderPanel('SPY')
    const err = await screen.findByTestId('terminal-etf-holdings-error')
    expect(err.textContent).toContain('Could not read the holdings of SPY')
    serve({ [holdingsUrl('SPY')]: { symbol: 'SPY', holdings: [{ sym: 'AAPL', weight: 7 }] }, [familyUrl('SPY')]: EMPTY_FAMILY, [ETF_SYMBOLS_URL]: { symbols: ['SPY'] } })
    fireEvent.click(within(err).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByTestId('terminal-etf-holding-AAPL')).toBeTruthy()
  })

  it('both reads failing is one error with Retry', async () => {
    serve({ [holdingsUrl('NVDA')]: 500, [familyUrl('NVDA')]: 503, [ETF_SYMBOLS_URL]: 500 })
    renderPanel('NVDA')
    const err = await screen.findByTestId('terminal-etf-error')
    expect(err.textContent).toContain('Could not read ETF exposure for NVDA')
    expect(within(err).getByRole('button', { name: 'Retry' })).toBeTruthy()
  })

  it('with no ticker it asks for one and fetches nothing', () => {
    serve({})
    render(<EtfPanel sym={null} />)
    expect(screen.getByText('ETF needs a ticker.')).toBeTruthy()
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })
})

describe('ETF in the registry', () => {
  it('NVDA ETF opens the Etf panel', async () => {
    expect(BY_CODE.ETF.group).toBe('Security')
    expect(variantFor('ETF', true).variant.panel).toBe('Etf')
    expect(parseCommand('SMH ETF')).toMatchObject({ ok: true, type: 'function', code: 'ETF', sym: 'SMH' })
    expect((await PANEL_IMPORTERS.Etf()).default).toBe(EtfPanel)
  })
})

describe('ETF sorts and picks columns, kept with the board (customization pass 1)', () => {
  const renderIn = (sym, saved) => render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <ViewHost saved={saved}><EtfPanel sym={sym} /></ViewHost>
    </SWRConfig>,
  )
  const holdingSyms = () => within(screen.getByTestId('terminal-etf-holdings')).getAllByRole('row').slice(1)
    .map((r) => r.getAttribute('data-testid').replace('terminal-etf-holding-', ''))
  it('the holdings shown stay the top 25 by weight and sort among themselves; kept on remount', async () => {
    serve({ [holdingsUrl('SMH')]: SMH_HOLDINGS, [familyUrl('SMH')]: EMPTY_FAMILY, [ETF_SYMBOLS_URL]: { symbols: ['SMH'] } })
    const saved = savedView()
    renderIn('SMH', saved)
    await screen.findByTestId('terminal-etf-holdings')
    fireEvent.click(screen.getByTestId('terminal-etf-holdings-sort-h.weight'))
    fireEvent.click(screen.getByTestId('terminal-etf-holdings-sort-h.weight'))
    expect(holdingSyms()).toHaveLength(HOLDINGS_SHOWN)
    expect(holdingSyms()[0]).toBe(`S${HOLDINGS_SHOWN - 1}`)
    expect(holdingSyms()).not.toContain(`S${HOLDINGS_SHOWN}`)
    expect(screen.getByTestId('terminal-etf-more').textContent).toContain('sorted here by the column header you picked')
    fireEvent.click(screen.getByTestId('terminal-etf-holdings-columns'))
    fireEvent.click(screen.getByTestId('terminal-etf-holdings-columns-col-h.sector'))
    cleanup()
    serve({ [holdingsUrl('SMH')]: SMH_HOLDINGS, [familyUrl('SMH')]: EMPTY_FAMILY, [ETF_SYMBOLS_URL]: { symbols: ['SMH'] } })
    renderIn('SMH', saved)
    await screen.findByTestId('terminal-etf-holdings')
    expect(holdingSyms()[0]).toBe(`S${HOLDINGS_SHOWN - 1}`)
    expect(within(screen.getByTestId('terminal-etf-holdings')).queryByRole('columnheader', { name: 'Sector' })).toBeNull()
  })
  it('the family table sorts on its own; hiding a family column leaves the holdings alone', async () => {
    serve({ [holdingsUrl('NVDA')]: { symbol: 'NVDA', holdings: [] }, [familyUrl('NVDA')]: NVDA_FAMILY, [ETF_SYMBOLS_URL]: { symbols: ['SMH'] } })
    const saved = savedView({ cols: { hidden: ['h.sector'] } })
    renderIn('NVDA', saved)
    await screen.findByTestId('terminal-etf-family')
    fireEvent.click(screen.getByTestId('terminal-etf-family-sort-f.factor'))
    fireEvent.click(screen.getByTestId('terminal-etf-family-sort-f.factor'))
    const fam = within(screen.getByTestId('terminal-etf-family')).getAllByRole('row').slice(1).map((r) => r.getAttribute('data-testid'))
    expect(fam).toEqual(['terminal-etf-family-row-NVDS', 'terminal-etf-family-row-NVDL'])
    fireEvent.click(screen.getByTestId('terminal-etf-family-columns'))
    fireEvent.click(screen.getByTestId('terminal-etf-family-columns-col-f.name'))
    expect(saved.view.cols.hidden.sort()).toEqual(['f.name', 'h.sector'])
    expect(saved.view.sort).toEqual({ key: 'f.factor', dir: 'asc' })
  })
})

describe('ETF look-through (D5): which ETFs hold a stock, an ETF by sector and country', () => {
  const HELD_BY = (leg = {}) => ({
    status: 'ok', sym: 'NVDA', read_at: '2026-11-28T15:00:00Z', source: 'Financial Modeling Prep',
    held_by: { state: 'ok', total: 3, cut: false, dropped: 0, rows: [
      { etf: 'SMH', name: 'Chip Fund', weight: 20.5, value: 3.2e9 },
      { etf: 'XLK', name: null, weight: 14.1, value: null },
      { etf: 'QQQ', name: 'Big Fund', weight: 8.9, value: 2.1e10 },
    ], ...leg },
  })
  const base = (sym, extra) => ({ [holdingsUrl(sym)]: { symbol: sym, holdings: [] }, [familyUrl(sym)]: NVDA_FAMILY, [ETF_SYMBOLS_URL]: { symbols: ['SMH'] }, ...extra })

  it('lists the ETFs that hold a stock, largest weight first, numbered after the family, with its source', async () => {
    serve(base('NVDA', { [exposureUrl('NVDA', 'held_by')]: HELD_BY() }))
    const view = renderPanel('NVDA')
    const table = await screen.findByTestId('terminal-etf-heldby')
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual(['terminal-etf-heldby-SMH', 'terminal-etf-heldby-XLK', 'terminal-etf-heldby-QQQ'])
    expect(rows[0].textContent).toContain('20.5%')
    expect(rows[0].querySelector('[aria-hidden="true"]').textContent).toBe('3') // numbered after the two family rows
    expect(rows[1].textContent).toContain('n/a')
    expect(screen.queryByTestId('terminal-etf-no-reverse')).toBeNull()
    expect(screen.getByTestId('terminal-etf-heldby-method').textContent).toContain('From FMP ETF data')
    await expectNoAxeViolations(view.container)
  })

  it('off (the switch, or a server without the route) keeps the old honest sentence', async () => {
    serve(base('NVDA', { [exposureUrl('NVDA', 'held_by')]: { status: 'off' } }))
    renderPanel('NVDA')
    expect((await screen.findByTestId('terminal-etf-no-reverse')).textContent).toContain('which index ETFs hold NVDA')
    expect(screen.queryByTestId('terminal-etf-heldby')).toBeNull()
  })

  it('a refused endpoint says not on our data plan, never that no ETF holds it, and offers no Retry', async () => {
    serve(base('NVDA', { [exposureUrl('NVDA', 'held_by')]: HELD_BY({ state: 'not_in_plan', rows: [] }) }))
    const view = renderPanel('NVDA')
    const line = await screen.findByTestId('terminal-etf-heldby-state')
    expect(line.textContent).toContain('Which ETFs hold NVDA is not on our data plan')
    expect(line.textContent).not.toMatch(/no ETF/i)
    expect(within(line).queryByRole('button')).toBeNull()
    await expectNoAxeViolations(view.container)
  })

  it('a failed read offers Retry and says it is not the same as none', async () => {
    serve(base('NVDA', { [exposureUrl('NVDA', 'held_by')]: 500 }))
    renderPanel('NVDA')
    const line = await screen.findByTestId('terminal-etf-heldby-state')
    expect(line.textContent).toContain('That is not the same as none')
    serve(base('NVDA', { [exposureUrl('NVDA', 'held_by')]: HELD_BY() }))
    fireEvent.click(within(line).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByTestId('terminal-etf-heldby-SMH')).toBeTruthy()
  })

  it('while the server is computing it says so and asks again on its own', async () => {
    serve(base('NVDA', { [exposureUrl('NVDA', 'held_by')]: { status: 'computing' } }))
    renderPanel('NVDA')
    expect((await screen.findByTestId('terminal-etf-heldby-state')).textContent).toContain('reading from FMP ETF data')
    serve(base('NVDA', { [exposureUrl('NVDA', 'held_by')]: HELD_BY() }))
    expect(await screen.findByTestId('terminal-etf-heldby-SMH', {}, { timeout: 6000 })).toBeTruthy()
  }, 10000)

  it('an ETF shows its weight by sector and by country under its holdings; a refused country list says so', async () => {
    const WEIGHTS = {
      status: 'ok', sym: 'SMH', read_at: '2026-11-28T15:00:00Z',
      sectors: { state: 'ok', cut: false, dropped: 0, rows: [{ name: 'Technology', weight: 92.4 }, { name: 'Industrials', weight: 7.6 }] },
      countries: { state: 'not_in_plan', rows: [] },
    }
    serve({ [holdingsUrl('SMH')]: SMH_HOLDINGS, [familyUrl('SMH')]: EMPTY_FAMILY, [ETF_SYMBOLS_URL]: { symbols: ['SMH'] }, [exposureUrl('SMH', 'weights')]: WEIGHTS })
    const view = renderPanel('SMH')
    const sectors = await screen.findByTestId('terminal-etf-weights-sectors')
    expect(within(sectors).getAllByRole('row')[1].textContent).toBe('Technology92.4%')
    expect(screen.getByTestId('terminal-etf-weights-countries-state').textContent).toContain('not on our data plan')
    expect(screen.queryByTestId('terminal-etf-heldby')).toBeNull()      // a fund is never asked who holds it
    await expectNoAxeViolations(view.container)
  })

  it('with the look-through off an ETF shows no weights section at all', async () => {
    serve({ [holdingsUrl('SMH')]: SMH_HOLDINGS, [familyUrl('SMH')]: EMPTY_FAMILY, [ETF_SYMBOLS_URL]: { symbols: ['SMH'] }, [exposureUrl('SMH', 'weights')]: { status: 'off' } })
    renderPanel('SMH')
    await screen.findByTestId('terminal-etf-holdings')
    expect(screen.queryByTestId('terminal-etf-weights')).toBeNull()
  })
})
