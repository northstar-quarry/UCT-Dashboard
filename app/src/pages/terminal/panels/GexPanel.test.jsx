// GEX (C8): gamma exposure by strike as a board panel. Rails:
//   * the read is the Options Flow page's own (`/api/gex/data`, naive basis), bare GEX is SPY;
//   * every `{error}` sentence of the route is its own state, none is "no gamma", an unknown one
//     and a failed read offer Retry; signed out and switched off say so;
//   * the summary: net gamma with a word, the flip (a stand-in level is never called a flip), the
//     walls with the server's labels; the ladder is highest strike first, near strikes first, then all;
//   * a strike the chain could not price is not a row and is counted; a partial strike says so;
//   * the expiry chips ask the server for that window and write it back; closed market says so;
//   * "Open the full page" keeps the old door; no hard-coded color; axe.
// Every number is invented; the fixtures are the route's real shape with a made-up ticker.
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
import GexPanel, { GEX_SOURCE, gexUrl } from './GexPanel'
import { GEX_ASSUMPTION_BY_MODE } from '../../optionsFlow/gexAssumption'
import { colourLiteralsIn } from '../__tests__/themeScope'
import { expectNoAxeViolations } from '../../journal-2-0/a11y/axeHarness'

const strike = (k, gex, over = {}) => ({ strike: k, callGex: Math.max(gex, 0) + 1e6, putGex: Math.min(gex, 0) - 1e6, callOI: 1000, putOI: 800,
  gex, totalOI: 1800, missingContracts: 0, gexStatus: 'ok', ...over })
const answer = (over = {}) => ({
  ticker: 'ZZA', spot: 100, totalGex: 5.5e7, callGex: 9e7, putGex: -3.5e7, zeroGamma: 96.4, zeroGammaMethod: 'cumulative_flip',
  zeroGammaIsFlip: true, netDelta: 0, callWall: { strike: 105, gex: 4e7 }, putWall: { strike: 95, gex: -2e7 },
  strikes: [strike(80, -1e6), strike(95, -2e7), strike(100, 1e7), strike(103, 2e6, { gexStatus: 'partial', missingContracts: 2 }), strike(105, 4e7), strike(115, 3e6)],
  dteFilter: 'all', wallBandPct: 15, wallBandCapped: false, adjusted: false,
  levels: {
    call_wall: { strike: 105, gex: 4e7, above_spot: true, label: 'Ceiling', role: 'ceiling', distance_pct: 5 },
    put_wall: { strike: 95, gex: -2e7, above_spot: false, label: 'Floor', role: 'floor', distance_pct: -5 },
    zero_gamma: { strike: 96.4, above_spot: false, distance_pct: -3.6, near: false, spot_below: false, label: 'Gamma Flip', role: 'gamma_flip' },
  },
  regime: 'bearish', asymmetryPct: 50, warnings: { below_danger_active: false, spot_near_danger: false },
  chainSource: 'massive', chainTruncated: false, contractsMissingGreeksOrOi: 2, strikesUncomputable: [{ strike: 110, callMissing: 1, putMissing: 1, gexStatus: 'uncomputable' }],
  ...over,
})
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
const URL = gexUrl('ZZA')

function renderPanel(props = { sym: 'zza' }, { rerun = vi.fn(), setFreshness = vi.fn(), code = 'GEX' } = {}) {
  render(
    <MemoryRouter>
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <PanelFreshnessContext.Provider value={setFreshness}>
          <PanelListContext.Provider value={{ open: vi.fn(), run: vi.fn(), rerun, publish: vi.fn(), publishRows: vi.fn() }}>
            <TerminalPanelContext.Provider value={{ code, density: 'comfortable', inset: true }}>
              <GexPanel {...props} />
            </TerminalPanelContext.Provider>
          </PanelListContext.Provider>
        </PanelFreshnessContext.Provider>
      </SWRConfig>
    </MemoryRouter>,
  )
  return { rerun, setFreshness }
}
const HERE = path.dirname(fileURLToPath(import.meta.url))
const strikes = () => screen.getAllByTestId('terminal-gex-row').map((r) => Number(r.dataset.strike))

beforeEach(() => { jsonFetcher.mockReset(); market.isOpen = true })

describe('GEX reads the Options Flow page\'s own route', () => {
  it('one stock: the naive basis, every expiry in 180 days, the ticker upper-cased', async () => {
    serve({ [URL]: answer() })
    const { setFreshness } = renderPanel()
    await screen.findByTestId('terminal-gex-table')
    expect(asked()).toEqual(['/api/gex/data?ticker=ZZA&dte=all&adjusted=false'])
    const report = setFreshness.mock.calls.map(([r]) => r).filter(Boolean).pop()
    expect(report.source).toBe(GEX_SOURCE)
  })

  it('bare GEX is SPY, and says so', async () => {
    serve({ [gexUrl('SPY')]: answer({ ticker: 'SPY' }) })
    renderPanel({})
    await screen.findByTestId('terminal-gex-table')
    expect(asked()).toEqual(['/api/gex/data?ticker=SPY&dte=all&adjusted=false'])
    expect(screen.getByTestId('terminal-gex-scope')).toHaveTextContent('SPY (the S&P 500 fund')
  })
})

describe('the summary and the ladder', () => {
  it('net gamma with a word, the flip, the walls with the server\'s labels', async () => {
    serve({ [URL]: answer() })
    renderPanel()
    await screen.findByTestId('terminal-gex-table')
    expect(screen.getByTestId('terminal-gex-total')).toHaveTextContent('+$55.0M (positive)')
    expect(screen.getByTestId('terminal-gex-flip')).toHaveTextContent('$96.40')
    expect(screen.getByTestId('terminal-gex-flip')).not.toHaveTextContent('stand-in')
    expect(screen.getByTestId('terminal-gex-call-wall')).toHaveTextContent('$105, call wall, read as a ceiling')
    expect(screen.getByTestId('terminal-gex-put-wall')).toHaveTextContent('$95, put wall, read as a floor')
  })

  it('a stand-in level is never called a gamma flip', async () => {
    serve({ [URL]: answer({ zeroGammaIsFlip: false, zeroGammaMethod: 'put_wall_fallback' }) })
    renderPanel()
    await screen.findByTestId('terminal-gex-table')
    const dl = screen.getByTestId('terminal-gex-summary')
    expect(within(dl).queryByText('Gamma flip')).toBeNull()
    expect(within(dl).getByText('Stand-in level')).toBeTruthy()
    expect(screen.getByTestId('terminal-gex-flip')).toHaveTextContent('not a flip')
  })

  it('highest strike first, the strikes within 5% first, then every strike', async () => {
    serve({ [URL]: answer() })
    renderPanel()
    await screen.findByTestId('terminal-gex-table')
    expect(strikes()).toEqual([105, 103, 100, 95])
    expect(screen.getByTestId('terminal-gex-cut')).toHaveTextContent('4 strikes within 5% of the price, of 6')
    fireEvent.click(screen.getByTestId('terminal-gex-more'))
    expect(strikes()).toEqual([115, 105, 103, 100, 95, 80])
  })

  it('walls are tagged, a negative strike carries a sign and a word, a partial strike says so', async () => {
    serve({ [URL]: answer() })
    renderPanel()
    await screen.findByTestId('terminal-gex-table')
    const rows = screen.getAllByTestId('terminal-gex-row')
    expect(rows[0].dataset.wall).toBe('call wall')
    expect(rows[3].dataset.wall).toBe('put wall')
    expect(within(rows[3]).getByTestId('terminal-gex-net')).toHaveTextContent('-$20.0M')
    expect(within(rows[3]).getByTestId('terminal-gex-net')).toHaveTextContent('negative')
    expect(within(rows[1]).getByTestId('terminal-gex-net')).toHaveTextContent('built without 2 contracts')
    expect(rows[0]).toHaveTextContent('+5.0% above')
  })

  it('a strike the chain could not price is not a row and is counted, never zero', async () => {
    serve({ [URL]: answer() })
    renderPanel()
    await screen.findByTestId('terminal-gex-table')
    fireEvent.click(screen.getByTestId('terminal-gex-more'))
    expect(strikes()).not.toContain(110)
    expect(screen.getByTestId('terminal-gex-missing')).toHaveTextContent('1 strike came back with no gamma or open interest and is not listed (not zero)')
  })

  it('a cut chain says so', async () => {
    serve({ [URL]: answer({ chainTruncated: true }) })
    renderPanel()
    expect(await screen.findByTestId('terminal-gex-truncated')).toBeTruthy()
  })
})

describe('honest states', () => {
  it.each([
    ['No options data with greeks for ZZA', 'terminal-gex-no-options'],
    ['No spot price for ZZA', 'terminal-gex-no-price'],
    ['GEX not computable for ZZA: 4 contracts came back without gamma or open interest', 'terminal-gex-uncomputable'],
    ['MASSIVE_API_KEY not set', 'terminal-gex-off'],
  ])('the route\'s "%s" is its own state, never a table of zeros', async (error, testId) => {
    serve({ [URL]: { error } })
    renderPanel()
    expect(await screen.findByTestId(testId)).toBeTruthy()
    expect(screen.queryByTestId('terminal-gex-table')).toBeNull()
  })

  it('an unknown error sentence and a 500 are failed reads with Retry and the full-page link', async () => {
    serve({ [URL]: { error: 'Massive API error: 502' } })
    renderPanel()
    const box = await screen.findByTestId('terminal-gex-error')
    expect(within(box).getByRole('button', { name: 'Retry' })).toBeTruthy()
    expect(within(box).getByTestId('terminal-gex-full').getAttribute('href')).toBe('/options-flow?view=gex&ticker=ZZA')
    cleanup()
    serve({})
    renderPanel()
    expect(await screen.findByTestId('terminal-gex-error')).toHaveTextContent('Gamma exposure could not be read just now')
  })

  it('signed out says so', async () => {
    serve({ [URL]: fail(401) })
    renderPanel()
    expect(await screen.findByTestId('terminal-gex-error')).toHaveTextContent('You are signed out')
  })

  it('loading is a skeleton, a closed market says the numbers are from the last close', async () => {
    serve({ [URL]: PENDING })
    renderPanel()
    expect(screen.getByTestId('terminal-gex-loading')).toBeTruthy()
    cleanup()
    market.isOpen = false
    serve({ [URL]: answer() })
    renderPanel()
    expect(await screen.findByTestId('terminal-gex-closed')).toHaveTextContent('The market is closed')
  })
})

describe('the expiry chips', () => {
  it('a chip asks the server for that window and writes it into the command', async () => {
    serve({ [URL]: answer(), [gexUrl('ZZA', '0dte')]: answer({ dteFilter: '0dte' }) })
    const { rerun } = renderPanel()
    await screen.findByTestId('terminal-gex-table')
    fireEvent.click(screen.getByTestId('terminal-gex-dte-0dte'))
    await screen.findByTestId('terminal-gex-table')
    expect(asked()).toContain('/api/gex/data?ticker=ZZA&dte=0dte&adjusted=false')
    expect(rerun).toHaveBeenCalledWith('ZZA GEX 0DTE')
  })

  it('the typed window seeds the chip; bare GEX writes back without a ticker', async () => {
    serve({ [gexUrl('SPY', 'week')]: answer({ ticker: 'SPY' }), [gexUrl('SPY', 'month')]: answer({ ticker: 'SPY' }) })
    const { rerun } = renderPanel({ dte: 'week' })
    await screen.findByTestId('terminal-gex-table')
    expect(screen.getByTestId('terminal-gex-dte-week').getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByTestId('terminal-gex-dte-month'))
    expect(rerun).toHaveBeenCalledWith('GEX MONTH')
    await screen.findByTestId('terminal-gex-table')
  })
})

// Polish pass 3 (gap audit item 9): the page's second basis, trade-aware (`adjusted=true`), with write-back, each basis's
// own assumption sentence, and how far the flow reached; the default stays naive.
const AWARE = gexUrl('ZZA', 'all', 'aware')
const aware = (over = {}) => answer({ adjusted: true, totalGex: -1.2e7, contractsWithDp: 30, contractsWithoutDp: 10, attributionDays: 12,
  avgConfidence: 0.62, coveragePct: 0.75, ...over })
describe('the basis chips (naive / trade-aware)', () => {
  it('naive is the default and says what it assumes; Trade-aware asks adjusted=true, writes AWARE back and says its own', async () => {
    serve({ [URL]: answer(), [AWARE]: aware() })
    const { rerun } = renderPanel()
    await screen.findByTestId('terminal-gex-table')
    expect(screen.getByTestId('terminal-gex-basis-naive').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByTestId('terminal-gex-basis').textContent).toBe(`Naive basis: ${GEX_ASSUMPTION_BY_MODE.naive}`)
    expect(screen.getByTestId('terminal-gex-method').textContent).toContain(GEX_ASSUMPTION_BY_MODE.naive)
    expect(screen.queryByTestId('terminal-gex-flow')).toBeNull()
    fireEvent.click(screen.getByTestId('terminal-gex-basis-aware'))
    expect(rerun).toHaveBeenCalledWith('ZZA GEX AWARE')
    await screen.findByText(/75% of contracts \(30 of 40\) carry a flow estimate/)
    expect(asked()).toContain('/api/gex/data?ticker=ZZA&dte=all&adjusted=true')
    expect(screen.getByTestId('terminal-gex-basis').textContent).toBe(`Trade-aware basis: ${GEX_ASSUMPTION_BY_MODE.tradeAware}`)
    expect(screen.getByTestId('terminal-gex-method').textContent).toContain(GEX_ASSUMPTION_BY_MODE.tradeAware)
    expect(screen.getByTestId('terminal-gex-method').textContent).not.toContain(GEX_ASSUMPTION_BY_MODE.naive)
    expect(screen.getByTestId('terminal-gex-flow').dataset.level).toBe('ok')
    expect(screen.getByTestId('terminal-gex-total').textContent).toContain('negative')
  })

  it('the typed basis seeds the chip and keeps the window; a window pick keeps the basis in the command', async () => {
    serve({ [gexUrl('ZZA', 'week', 'aware')]: aware({ dteFilter: 'week' }), [gexUrl('ZZA', 'month', 'aware')]: aware({ dteFilter: 'month' }) })
    const { rerun } = renderPanel({ sym: 'zza', dte: 'week', basis: 'aware' })
    await screen.findByTestId('terminal-gex-table')
    expect(screen.getByTestId('terminal-gex-basis-aware').getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByTestId('terminal-gex-dte-month'))
    expect(rerun).toHaveBeenCalledWith('ZZA GEX MONTH AWARE')
    fireEvent.click(screen.getByTestId('terminal-gex-basis-naive'))
    expect(rerun).toHaveBeenLastCalledWith('ZZA GEX MONTH')
  })

  it('trade-aware with no flow matched says these ARE the naive numbers; low coverage says mostly naive', async () => {
    serve({ [AWARE]: aware({ contractsWithDp: 0, contractsWithoutDp: 40, attributionDays: 0, avgConfidence: 0, coveragePct: 0 }) })
    renderPanel({ sym: 'zza', basis: 'aware' })
    await screen.findByTestId('terminal-gex-table')
    const none = screen.getByTestId('terminal-gex-flow')
    expect(none.dataset.level).toBe('none')
    expect(none.textContent).toContain('these are the naive numbers')
    cleanup()
    serve({ [AWARE]: aware({ contractsWithDp: 4, contractsWithoutDp: 36, coveragePct: 0.1 }) })
    renderPanel({ sym: 'zza', basis: 'aware' })
    await screen.findByTestId('terminal-gex-table')
    expect(screen.getByTestId('terminal-gex-flow').dataset.level).toBe('low')
    expect(screen.getByTestId('terminal-gex-flow').textContent).toContain('mostly naive; treat the flip as tentative')
  })

  it('the naive numbers are never drawn under the trade-aware label while its answer loads, or when it fails', async () => {
    serve({ [URL]: answer(), [AWARE]: PENDING })
    renderPanel()
    await screen.findByTestId('terminal-gex-table')
    fireEvent.click(screen.getByTestId('terminal-gex-basis-aware'))
    expect(await screen.findByTestId('terminal-gex-basis-loading')).toBeTruthy()
    expect(screen.queryByTestId('terminal-gex-table')).toBeNull()
    expect(screen.queryByTestId('terminal-gex-total')).toBeNull()
    expect(screen.getByTestId('terminal-gex-basis-naive')).toBeTruthy()   // the way back stays on screen
    cleanup()
    serve({ [URL]: answer(), [AWARE]: fail(500) })
    renderPanel()
    await screen.findByTestId('terminal-gex-table')
    fireEvent.click(screen.getByTestId('terminal-gex-basis-aware'))
    const err = await screen.findByTestId('terminal-gex-error')
    expect(err.textContent).toContain('not shown in its place')
    expect(screen.queryByTestId('terminal-gex-table')).toBeNull()
  })

  it('the trade-aware panel passes axe', async () => {
    serve({ [AWARE]: aware({ contractsWithDp: 4, contractsWithoutDp: 36 }) })
    renderPanel({ sym: 'zza', basis: 'aware' })
    await screen.findByTestId('terminal-gex-table')
    await expectNoAxeViolations(document.body.firstElementChild)
  })
})

describe('the old door stays inside the panel', () => {
  it('"Open the full page" is the Options Flow page on its GEX view for this ticker', async () => {
    serve({ [URL]: answer() })
    renderPanel()
    await screen.findByTestId('terminal-gex-table')
    expect(screen.getByTestId('terminal-gex-full').getAttribute('href')).toBe('/options-flow?view=gex&ticker=ZZA')
  })
})

describe('GEX follows the member\'s theme', () => {
  it('the panel and its model hold no hard-coded color', () => {
    for (const f of ['GexPanel.jsx', 'gexModel.js']) {
      const text = fs.readFileSync(path.join(HERE, f), 'utf8')
      expect(colourLiteralsIn(`pages/terminal/panels/${f}`, text).map((h) => h.lit), f).toEqual([])
    }
  })
})

describe('GEX accessibility', () => {
  it('the full panel, an empty window and a failed read pass axe', async () => {
    serve({ [URL]: answer() })
    renderPanel()
    await screen.findByTestId('terminal-gex-table')
    await expectNoAxeViolations(document.body.firstElementChild)
    cleanup()
    serve({ [URL]: { error: 'No options data with greeks for ZZA' } })
    renderPanel()
    await screen.findByTestId('terminal-gex-no-options')
    await expectNoAxeViolations(document.body.firstElementChild)
    cleanup()
    serve({})
    renderPanel()
    await screen.findByTestId('terminal-gex-error')
    await expectNoAxeViolations(document.body.firstElementChild)
  })
})
