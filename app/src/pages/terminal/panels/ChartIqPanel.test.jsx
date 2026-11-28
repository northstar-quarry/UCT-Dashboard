// CIQ: switched off (the sign-in payload) is said plainly and nothing is fetched; loading; a failed read with Retry
// (never "no read"); the engine's own "no read" (404) and the plan (402); the thesis, setting up, the levels table,
// the trendline count with the chart link, events and the education-only line; no hard-coded color; axe.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

vi.mock('../../../utils/jsonFetcher', () => ({ default: vi.fn() }))
import jsonFetcher from '../../../utils/jsonFetcher'
import { AuthContext } from '../../../context/AuthContext'
import { PanelFreshnessContext } from '../../../components/terminal'
import ChartIqPanel from './ChartIqPanel'
import { CIQ_SOURCE } from './chartIqModel'
import { colourLiteralsIn } from '../__tests__/themeScope'
import { expectNoAxeViolations } from '../../journal-2-0/a11y/axeHarness'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const httpError = (status) => Object.assign(new Error(`http ${status}`), { status })
const ON = { user: { id: 'u1' }, chartIqEnabled: true, loading: false }
const OFF = { user: { id: 'u1' }, chartIqEnabled: false, loading: false }
const BODY = {
  ticker: 'QQZA', asof: '2031-02-20', thesis: 'A tight base above the 50-day.', context: 'RS 91, group strong.', market: 'Uptrend.',
  clean: [
    { kind: 'hline', price: 120.5, role: 'Resistance', ptype: 'Swing high' },
    { kind: 'base', ptype: 'Flat base', buy_point: 112, low: 101, start: '2031-01-02', end: '2031-02-20' },
    { kind: 'trendline', d1: '2031-01-02', p1: 90, d2: '2031-02-02', p2: 100 },
  ],
  card: [['Trend', 'Up'], ['Base', 'Flat, 7 weeks']],
  watches: [{ kind: 'Breakout', text: 'over the flat base', trigger: 112.1, stop: 106, risk_pct: 5.4, dist_atr: 1.2 }],
  candles: [{ d: '2031-02-19', name: 'Inside day', why: 'tight', bear: false }], cycle: [], buydays: [], gaps: [],
}
function serve(hit) {
  jsonFetcher.mockImplementation(() => (hit instanceof Error ? Promise.reject(hit) : hit === 'pending' ? new Promise(() => {}) : Promise.resolve(hit)))
}
function renderPanel(auth = ON, props = { sym: 'QQZA' }, setFreshness = vi.fn()) {
  const view = render(
    <MemoryRouter>
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <AuthContext.Provider value={auth}>
          <PanelFreshnessContext.Provider value={setFreshness}><ChartIqPanel {...props} /></PanelFreshnessContext.Provider>
        </AuthContext.Provider>
      </SWRConfig>
    </MemoryRouter>,
  )
  return { container: view.container, setFreshness }
}

beforeEach(() => { jsonFetcher.mockReset() })
afterEach(cleanup)

describe('CIQ states', () => {
  it('switched off for this account: said plainly, nothing fetched', () => {
    serve(BODY)
    renderPanel(OFF)
    expect(screen.getByTestId('terminal-ciq-off').textContent).toContain('not switched on for your account yet')
    expect(jsonFetcher).not.toHaveBeenCalled()
    cleanup()
    renderPanel(null)
    expect(screen.getByTestId('terminal-ciq-off')).toBeTruthy()
  })

  it('loading while the engine reads; while the account loads it waits', () => {
    serve('pending')
    renderPanel()
    expect(screen.getByTestId('terminal-ciq-loading').textContent).toContain("QQZA's daily chart")
    cleanup()
    renderPanel({ ...ON, loading: true })
    expect(screen.getByTestId('terminal-ciq-loading').textContent).toContain('Checking your account')
  })

  it('a failed read is an error with Retry, never "no read"', async () => {
    serve(httpError(500))
    renderPanel()
    const err = await screen.findByTestId('terminal-ciq-error')
    expect(err.textContent).toContain('could not read this chart just now')
    serve(BODY)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByTestId('terminal-ciq-thesis')).toBeTruthy()
  })

  it('the engine\'s own "no read" (404) and the plan (402) are answers, without Retry', async () => {
    serve(httpError(404))
    renderPanel()
    expect((await screen.findByTestId('terminal-ciq-error')).textContent).toContain('no read for this symbol')
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    cleanup()
    serve(httpError(402))
    renderPanel()
    expect((await screen.findByTestId('terminal-ciq-error')).textContent).toContain('needs a paid plan')
  })
})

describe('CIQ lists the read', () => {
  it('the close it reads, the thesis, setting up, levels highest first, trendlines counted with a chart link', async () => {
    serve(BODY)
    const { setFreshness } = renderPanel()
    expect((await screen.findByTestId('terminal-ciq-asof')).textContent).toContain('Feb 20, 2031 close')
    expect(screen.getByTestId('terminal-ciq-thesis').textContent).toBe('A tight base above the 50-day.')
    expect(screen.getByTestId('terminal-ciq-watch').textContent).toContain('trigger $112.10 · stop $106.00 · 5.4% risk · 1.2 ATR away')
    const rows = within(screen.getByTestId('terminal-ciq-levels')).getAllByTestId('terminal-ciq-level')
    expect(rows.map((r) => r.querySelectorAll('td')[1].textContent)).toEqual(['$120.50', '$112.00', '$101.00'])
    expect(screen.getByTestId('terminal-ciq-trendlines').textContent).toContain('1 trendline is drawn')
    expect(screen.getByTestId('terminal-ciq-open-chart').getAttribute('href')).toContain('QQZA')
    expect(screen.getByTestId('terminal-ciq-card').textContent).toContain('Flat, 7 weeks')
    expect(screen.getByTestId('terminal-ciq-event').textContent).toContain('Inside day')
    expect(screen.getByTestId('terminal-ciq-footer').textContent).toContain('education only')
    expect(setFreshness).toHaveBeenLastCalledWith(expect.objectContaining({ source: CIQ_SOURCE }))
  })

  it('nothing setting up and no levels are said', async () => {
    serve({ ...BODY, clean: [], watches: [] })
    renderPanel()
    expect((await screen.findByTestId('terminal-ciq-no-watch')).textContent).toContain('Nothing is setting up')
    expect(screen.getByTestId('terminal-ciq-no-levels')).toBeTruthy()
  })
})

describe('CIQ follows the member\'s theme and is accessible', () => {
  it('no hard-coded color', () => {
    for (const f of ['ChartIqPanel.jsx', 'chartIqModel.js']) {
      const text = fs.readFileSync(path.join(HERE, f), 'utf8')
      expect(colourLiteralsIn(`pages/terminal/panels/${f}`, text).map((h) => h.lit), f).toEqual([])
    }
  })

  it('axe: drawn, switched off, failed', async () => {
    serve(BODY)
    const ok = renderPanel()
    await screen.findByTestId('terminal-ciq-thesis')
    await expectNoAxeViolations(ok.container)
    cleanup()
    const off = renderPanel(OFF)
    await expectNoAxeViolations(off.container)
    cleanup()
    serve(httpError(500))
    const failed = renderPanel()
    await screen.findByTestId('terminal-ciq-error')
    await expectNoAxeViolations(failed.container)
  })
})
