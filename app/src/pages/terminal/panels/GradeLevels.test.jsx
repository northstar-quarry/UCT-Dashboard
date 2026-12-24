// GRADE's chart levels: drawn from the chart's own Chart IQ read, beside a verdict they never change.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'

vi.mock('../../../utils/jsonFetcher', () => ({ default: vi.fn() }))
import jsonFetcher from '../../../utils/jsonFetcher'
import FIX from '../../../components/chart/chartIq/__fixtures__/syntheticV6.json'
import { AuthContext } from '../../../context/AuthContext'
import { expectNoAxeViolations } from '../../journal-2-0/a11y/axeHarness'
import GradePanel, { NO_SETUP_TEXT } from './GradePanel'

const SKIP = { available: true, ok: true, symbol: 'QQZA', verdict: 'SKIP', regime: 'GREEN', regime_note: 'Healthy.', setup: null, grade: null,
  entry: null, stop: null, hard_flags: ['no_setup'], sources: ['regime classifier (GREEN)'], basis: 'No clean, tradable setup.', as_of: 1_790_000_000 }
const PLAN = { side: 'long', status: 'trigger', note: null, trigger: { price: 110, source: 'pivot', label: 'Flat base pivot', state: 'waiting' },
  fails_below: { price: 106.5 }, stops: [{ kind: 'tight', price: 107, pct: 2.7, atr: 0.9, over_atr: false, why: "the last bar's low" }],
  room: { price: 118, pct: 7.3, why: 'resistance 118.00', vs_stop: 2.7 } }
const BODY = { ...FIX, ticker: 'QQZA', plan: PLAN, context: { earnings: { sessions: 12 } } }

let ciq
function serve(fn) {
  ciq = vi.fn(fn)
  vi.stubGlobal('fetch', ciq)
  jsonFetcher.mockImplementation((u) => (String(u).startsWith('/api/terminal/grade/') ? Promise.resolve(SKIP) : ciq(u).then((r) => {
    if (!r.ok) throw Object.assign(new Error('x'), { status: r.status })
    return r.json()
  })))
}
const ok = (body) => () => Promise.resolve({ ok: true, status: 200, json: async () => body })
const show = (on = true) => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
    <AuthContext.Provider value={{ user: { id: 'u1' }, chartIqEnabled: on, loading: false }}><GradePanel sym="QQZA" /></AuthContext.Provider>
  </SWRConfig>,
)
beforeEach(() => { try { window.localStorage.clear() } catch { /* none */ } })
afterEach(() => { cleanup(); vi.unstubAllGlobals(); jsonFetcher.mockReset() })

describe('GRADE, the chart\'s own levels', () => {
  it('a SKIP for no setup is worded as "no grade", and the chart\'s trigger, stop and checks are listed under it', async () => {
    serve(ok(BODY))
    const { container } = show()
    const checks = await screen.findByTestId('terminal-grade-checks')
    expect(screen.getByTestId('terminal-grade-verdict').textContent).toContain(`SKIP: ${NO_SETUP_TEXT}`)
    expect(checks.querySelectorAll('li')).toHaveLength(5)
    expect(screen.getByTestId('terminal-grade-checks-count').textContent).toContain('5 of 5 checks pass')
    const plan = screen.getByTestId('terminal-grade-plan').textContent
    for (const s of ['Trigger', '110', 'Tight stop', '107', 'Fails below']) expect(plan).toContain(s)
    await expectNoAxeViolations(container)
  })
  it('Chart IQ switched off for the account: no section and no request', async () => {
    serve(ok(BODY))
    show(false)
    await screen.findByTestId('terminal-grade-verdict')
    expect(screen.queryByTestId('terminal-grade-levels')).toBeNull()
    expect(ciq).not.toHaveBeenCalled()
  })
  it('a failed chart read keeps the verdict and offers Retry', async () => {
    let n = 0
    serve(() => (n++ === 0 ? Promise.resolve({ ok: false, status: 503, json: async () => ({}) }) : ok(BODY)()))
    show()
    expect((await screen.findByTestId('terminal-grade-levels-error')).textContent).toContain('still reading this chart')
    expect(screen.getByTestId('terminal-grade-verdict')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.getByTestId('terminal-grade-plan')).toBeTruthy())
  })
})
