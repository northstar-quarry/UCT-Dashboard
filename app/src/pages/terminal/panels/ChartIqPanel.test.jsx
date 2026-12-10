// CIQ (v6.11): switched off (the sign-in payload) is said plainly and nothing is fetched; loading; a failed read with Retry
// (never "no read"); the engine's own "no read" (404) and the plan (402); ONE request on the chart's own key (the chart and
// the panel share it); the one-line read, the now chip, the context strip, the Focus marks and the plan card; an admin's
// v4/v5 compare said plainly; the education-only line; no hard-coded color; axe.
// The payload is SYNTHETIC (components/chart/chartIq/__fixtures__/syntheticV6.json, made-up sessions, ticker TEST).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import FIX from '../../../components/chart/chartIq/__fixtures__/syntheticV6.json'
import { AuthContext } from '../../../context/AuthContext'
import { PanelFreshnessContext } from '../../../components/terminal'
import { chartIqKey } from '../../../hooks/useChartIq'
import ChartIqPanel from './ChartIqPanel'
import { CIQ_SOURCE } from './chartIqModel'
import { colourLiteralsIn } from '../__tests__/themeScope'
import { expectNoAxeViolations } from '../../journal-2-0/a11y/axeHarness'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ON = { user: { id: 'u1' }, chartIqEnabled: true, loading: false }
const OFF = { user: { id: 'u1' }, chartIqEnabled: false, loading: false }
const PLAN = {
  side: 'long', status: 'trigger', note: null,
  trigger: { price: 110, source: 'pivot', label: 'Flat base pivot', state: 'waiting', d: '2026-11-20', mark_id: 'pattern:2026-11-02:pivot' },
  fails_below: { price: 106.5 },
  stops: [{ kind: 'structure', price: 104, pct: 5.5, atr: 1.8, why: 'under support 104.00', mark_id: 'sr:104.00' }],
  room: { pct: 2.3, why: 'resistance 112.50', vs_stop: null },
}
const BODY = { ...FIX, ticker: 'QQZA', plan: PLAN, context: { items: [{ key: 'rs', text: 'RS 94' }, { key: 'group', text: 'Group 12/197' }] } }

let fetchMock
function serve(hit) {
  fetchMock.mockImplementation(() => {
    if (hit === 'pending') return new Promise(() => {})
    if (typeof hit === 'number') return Promise.resolve({ ok: false, status: hit, json: async () => ({ detail: `http ${hit}` }) })
    return Promise.resolve({ ok: true, status: 200, json: async () => hit })
  })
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

beforeEach(() => {
  try { window.localStorage.removeItem('uct.chartIq.engine') } catch { /* none */ }
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('CIQ states', () => {
  it('switched off for this account: said plainly, nothing fetched', () => {
    serve(BODY)
    renderPanel(OFF)
    expect(screen.getByTestId('terminal-ciq-off').textContent).toContain('not switched on for your account yet')
    expect(fetchMock).not.toHaveBeenCalled()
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
    serve(500)
    renderPanel()
    const err = await screen.findByTestId('terminal-ciq-error')
    expect(err.textContent).toContain('could not read this chart just now')
    serve(BODY)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByTestId('terminal-ciq-read')).toBeTruthy()
  })

  it('the engine\'s own "no read" (404) and the plan (402) are answers, without Retry', async () => {
    serve(404)
    renderPanel()
    expect((await screen.findByTestId('terminal-ciq-error')).textContent).toContain('no read for this symbol')
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    cleanup()
    serve(402)
    renderPanel()
    expect((await screen.findByTestId('terminal-ciq-error')).textContent).toContain('needs a paid plan')
  })

  it('an admin\'s v4/v5 compare is said plainly, not drawn as a v6 read', async () => {
    serve({ ...BODY, engine: 'v5' })
    renderPanel()
    expect((await screen.findByTestId('terminal-ciq-error')).textContent).toContain('v5 engine')
    expect(screen.getByTestId('terminal-ciq').getAttribute('data-state')).toBe('other_engine')
  })
})

describe('CIQ lists the v6 read', () => {
  it('ONE request, on the chart\'s own daily v6 key', async () => {
    serve(BODY)
    renderPanel()
    await screen.findByTestId('terminal-ciq-read')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe(chartIqKey('QQZA', 'D', true))
    expect(fetchMock.mock.calls[0][0]).toContain('engine=v6')
  })

  it('the close it reads, the one-line read, the now chip, the context strip, Focus marks and the plan card', async () => {
    serve(BODY)
    const { setFreshness } = renderPanel()
    expect((await screen.findByTestId('terminal-ciq-asof')).textContent).toContain('close')
    expect(screen.getByTestId('terminal-ciq-read').textContent).toBe(FIX.read_line)
    expect(screen.getByTestId('terminal-ciq-now').textContent).toContain('Kell: Testing the EMAs')
    expect(screen.getByTestId('terminal-ciq-context').textContent).toBe('RS 94 · Group 12/197')
    const marks = within(screen.getByTestId('terminal-ciq-focus')).getAllByTestId('terminal-ciq-mark')
    expect(marks[0].textContent).toContain('Flat base 3w')
    expect(marks.find((m) => m.textContent.includes('Pivot 110.00')).textContent).toContain('(trigger)')
    expect(marks.find((m) => m.textContent.includes('Support 104.00')).textContent).toContain('(structure stop)')
    expect(screen.getByTestId('terminal-ciq-open-chart').getAttribute('href')).toContain('QQZA')
    const plan = screen.getByTestId('terminal-ciq-plan')
    expect(plan.textContent).toContain("The chart's levels")
    expect(plan.querySelector('[data-plan-row="Trigger"]').textContent).toContain('110.00')
    expect(plan.querySelector('[data-plan-row="Fails below"]').textContent).toContain('106.50')
    expect(plan.textContent).toContain('Education only')
    expect(plan.textContent).not.toMatch(/win rate|odds|\bEP\b/i)
    expect(screen.getByTestId('terminal-ciq-footer').textContent).toContain('education only')
    expect(setFreshness).toHaveBeenLastCalledWith(expect.objectContaining({ source: CIQ_SOURCE }))
  })

  it('no plan and no context: neither is drawn; no trigger is said', async () => {
    serve({ ...FIX })
    renderPanel()
    await screen.findByTestId('terminal-ciq-read')
    expect(screen.queryByTestId('terminal-ciq-plan')).toBeNull()
    expect(screen.queryByTestId('terminal-ciq-context')).toBeNull()
    cleanup()
    serve({ ...BODY, plan: { status: 'no trigger', note: 'no trigger' } })
    renderPanel()
    expect((await screen.findByTestId('terminal-ciq-plan-none')).textContent).toBe('no trigger')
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
    await screen.findByTestId('terminal-ciq-read')
    await expectNoAxeViolations(ok.container)
    cleanup()
    const off = renderPanel(OFF)
    await expectNoAxeViolations(off.container)
    cleanup()
    serve(500)
    const failed = renderPanel()
    await screen.findByTestId('terminal-ciq-error')
    await expectNoAxeViolations(failed.container)
  })
})
