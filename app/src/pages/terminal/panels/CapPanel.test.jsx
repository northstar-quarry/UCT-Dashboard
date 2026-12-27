// CAP: loading; the switched-off server (404 on the status read) said plainly, with no Retry; a ticker not held; a
// failed read with Retry (never "no history"); the line, the headline, the gaps and the no-share-count sentence; the
// span chips write back; no hard-coded color; axe. Every symbol and number is invented.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { SWRConfig } from 'swr'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

vi.mock('../../../utils/jsonFetcher', () => ({ default: vi.fn() }))
import jsonFetcher from '../../../utils/jsonFetcher'
import { PanelFreshnessContext, PanelListContext, TerminalPanelContext } from '../../../components/terminal'
import CapPanel from './CapPanel'
import { CAP_SOURCE, CAP_STATUS_URL } from './capModel'
import { colourLiteralsIn } from '../__tests__/themeScope'
import { expectNoAxeViolations } from '../../journal-2-0/a11y/axeHarness'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const httpError = (status) => Object.assign(new Error(`http ${status}`), { status })
const PENDING = Symbol('pending')
const SERIES = {
  ticker: 'QQZA', listing: { start: '2020-01-02', end: null }, points: [['2031-01-02', 1.0e12], ['2031-01-03', 1.1e12], ['2031-01-09', 1.2e12], ['2031-01-10', 1.25e12]],
  gaps: [{ start: '2031-01-06', end: '2031-01-08', reason: 'CORPORATE_ACTION_HOLD', n_days: 3 }],
  structure: [{ start: '2020-01-02', end: '2031-01-10', kind: 'SINGLE', reason: null, components: [['COMMON', 'QQZA', 1, 'listed']] }],
  currentness: { state: 'CURRENT' },
}
const LATEST = { ticker: 'QQZA', date: '2031-01-10', company_market_cap: 1.25e12, security_market_cap: 1.25e12 }
const isSeries = (u) => /^\/api\/marketcap\/pit\/QQZA(\?|$)/.test(u)
function serve({ status = { authority: {} }, series = SERIES, latest = LATEST } = {}) {
  jsonFetcher.mockImplementation((u) => {
    const hit = u === CAP_STATUS_URL ? status : isSeries(u) ? series : u.endsWith('/latest') ? latest : httpError(500)
    if (hit === PENDING) return new Promise(() => {})
    return hit instanceof Error ? Promise.reject(hit) : Promise.resolve(hit)
  })
}
function renderPanel(props = { sym: 'QQZA' }, { code = null, rerun = vi.fn(), setFreshness = vi.fn() } = {}) {
  const view = render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <PanelFreshnessContext.Provider value={setFreshness}>
        <PanelListContext.Provider value={{ open: vi.fn(), run: vi.fn(), rerun, publish: vi.fn(), publishRows: vi.fn() }}>
          {code ? <TerminalPanelContext.Provider value={{ code, density: 'comfortable', inset: true }}><CapPanel {...props} /></TerminalPanelContext.Provider>
            : <CapPanel {...props} />}
        </PanelListContext.Provider>
      </PanelFreshnessContext.Provider>
    </SWRConfig>,
  )
  return { rerun, setFreshness, container: view.container }
}

beforeEach(() => { jsonFetcher.mockReset() })
afterEach(cleanup)

describe('a renamed company held back under its older symbol', () => {
  const HELD = { ...SERIES, held_as: 'QQOLD', listing: { start: '2020-01-02', end: '2031-01-10' } }
  it('names the older symbol and the day it stops, and never says the NEW symbol stopped trading', async () => {
    serve({ series: HELD, latest: { ...LATEST, held_as: 'QQOLD' } })
    renderPanel()
    const said = (await screen.findByTestId('terminal-cap-held-as')).textContent
    expect(said).toContain('QQZA is the new symbol of QQOLD')
    expect(said).toContain('stops on Jan 10, 2031')
    expect(screen.queryByTestId('terminal-cap-listing-end')).toBeNull()
  })
  it('CONTROL: an ended listing of its own still says so, with no older symbol', async () => {
    serve({ series: { ...HELD, held_as: undefined } })
    renderPanel()
    expect((await screen.findByTestId('terminal-cap-listing-end')).textContent).toContain('QQZA stopped trading under this symbol')
    expect(screen.queryByTestId('terminal-cap-held-as')).toBeNull()
  })
})

describe('CAP states', () => {
  it('a loading skeleton while the reads are out', () => {
    serve({ status: PENDING, series: PENDING, latest: PENDING })
    renderPanel()
    expect(screen.getByTestId('terminal-cap-loading').textContent).toContain("QQZA's market cap history")
  })

  it('switched off for this server: said plainly, no Retry, never an empty chart', async () => {
    serve({ status: httpError(404), series: httpError(404), latest: httpError(404) })
    renderPanel()
    const off = await screen.findByTestId('terminal-cap-error')
    expect(off.textContent).toContain('switched off for this server')
    expect(off.textContent).toContain('Nothing is wrong with your account')
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(screen.queryByTestId('terminal-cap-line')).toBeNull()
    expect(screen.getByTestId('terminal-cap').dataset.state).toBe('off')
  })

  it('a ticker the build does not hold is an answer, not a failure', async () => {
    serve({ series: httpError(404), latest: httpError(404) })
    renderPanel()
    expect((await screen.findByTestId('terminal-cap-none')).textContent).toContain('No market cap history is held for QQZA')
  })

  it('a failed read is an error with Retry, never "no history"', async () => {
    serve({ series: httpError(500) })
    renderPanel()
    const err = await screen.findByTestId('terminal-cap-error')
    expect(err.textContent).toContain('could not be read just now')
    expect(err.textContent).not.toContain('No market cap history')
    serve()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByTestId('terminal-cap-headline')).toBeTruthy()
  })

  it('no checked build (503) offers Retry; no plan is locked', async () => {
    serve({ series: httpError(503) })
    renderPanel()
    expect((await screen.findByTestId('terminal-cap-error')).textContent).toContain('no checked build')
    cleanup()
    serve({ status: httpError(403), series: httpError(403), latest: httpError(403) })
    renderPanel()
    expect((await screen.findByTestId('terminal-cap-error')).textContent).toContain('needs a plan with chart data')
  })
})

describe('CAP draws the history', () => {
  it('the headline, the change, the line broken at the gap, the gap in words, what is counted, no share count invented', async () => {
    serve()
    const { setFreshness } = renderPanel()
    const head = await screen.findByTestId('terminal-cap-headline')
    expect(head.textContent).toContain('$1.25T')
    expect(head.textContent).toContain('Jan 10, 2031')
    expect(screen.getByTestId('terminal-cap-change').textContent).toContain('+25.0%')
    const line = screen.getByTestId('terminal-cap-line').querySelector('path')
    expect(line.getAttribute('d').match(/M/g)).toHaveLength(2)
    expect(screen.getByTestId('terminal-cap-gap').textContent).toContain('3 trading days: held for a corporate action')
    expect(screen.getByTestId('terminal-cap-regime').textContent).toContain('one listed share class (QQZA)')
    expect(screen.getByTestId('terminal-cap-no-shares').textContent).toContain('not in this answer')
    expect(screen.getByTestId('terminal-cap-footer').textContent).toContain(CAP_SOURCE)
    expect(setFreshness).toHaveBeenLastCalledWith(expect.objectContaining({ source: CAP_SOURCE }))
  })

  it('a stale build is said above the line', async () => {
    serve({ series: { ...SERIES, currentness: { state: 'STALE' } } })
    renderPanel()
    expect((await screen.findByTestId('terminal-cap-currentness')).textContent).toContain('behind')
  })

  it('a span chip writes the span back into the command (and switches in place outside the shell)', async () => {
    serve()
    const { rerun } = renderPanel({ sym: 'QQZA' }, { code: 'CAP' })
    await screen.findByTestId('terminal-cap-headline')
    fireEvent.click(screen.getByTestId('terminal-cap-span-10Y'))
    expect(rerun).toHaveBeenLastCalledWith('QQZA CAP 10Y')
    fireEvent.click(screen.getByTestId('terminal-cap-span-5Y'))
    cleanup()
    serve()
    renderPanel({ sym: 'QQZA' })
    await screen.findByTestId('terminal-cap-headline')
    fireEvent.click(screen.getByTestId('terminal-cap-span-HISTORY'))
    expect(screen.getByTestId('terminal-cap-span-HISTORY').getAttribute('aria-pressed')).toBe('true')
    expect(jsonFetcher.mock.calls.map(([u]) => u)).toContain('/api/marketcap/pit/QQZA')
  })

  it('no stock: it asks for one', () => {
    renderPanel({ sym: '' })
    expect(screen.getByTestId('terminal-cap-needs-ticker').textContent).toContain('NVDA CAP')
  })
})

describe('CAP follows the member\'s theme and is accessible', () => {
  it('no hard-coded color in the panel, the model, the shared picture or its sheet', () => {
    for (const f of ['CapPanel.jsx', 'capModel.js', 'SeriesLineFigure.jsx', 'seriesLineModel.js', 'seriesLine.module.css']) {
      const text = fs.readFileSync(path.join(HERE, f), 'utf8')
      expect(colourLiteralsIn(`pages/terminal/panels/${f}`, text).map((h) => h.lit), f).toEqual([])
    }
  })

  it('axe: drawn, switched off, failed', async () => {
    serve()
    const ok = renderPanel()
    await screen.findByTestId('terminal-cap-headline')
    await expectNoAxeViolations(ok.container)
    cleanup()
    serve({ status: httpError(404), series: httpError(404), latest: httpError(404) })
    const off = renderPanel()
    await screen.findByTestId('terminal-cap-error')
    await expectNoAxeViolations(off.container)
    cleanup()
    serve({ series: httpError(500) })
    const failed = renderPanel()
    await screen.findByTestId('terminal-cap-error')
    await expectNoAxeViolations(failed.container)
  })
})

describe('a company this history has no recent value for', () => {
  const OLD = { ...LATEST, date: '2031-01-10', screener: { market_cap: 1.8e12, as_of: '2033-05-02' } }
  it("shows the Screener's figure for now, says so, and says where the history stops", async () => {
    serve({ latest: OLD })
    renderPanel()
    const said = (await screen.findByTestId('terminal-cap-now')).textContent
    expect(said).toContain('$1.8')
    expect(said).toMatch(/Screener's figure.*stops on/)
    expect(screen.queryByTestId('terminal-cap-headline')).toBeNull()
  })
  it('shows it above a history with no value at all, and not at all when none is sent', async () => {
    serve({ series: { ...SERIES, points: [] }, latest: { ...OLD, company_market_cap: null, date: '2031-01-10' } })
    renderPanel()
    expect((await screen.findByTestId('terminal-cap-now')).textContent).toContain('has no value yet')
    cleanup()
    serve()
    renderPanel()
    await screen.findByTestId('terminal-cap-headline')
    expect(screen.queryByTestId('terminal-cap-now')).toBeNull()
  })
})
