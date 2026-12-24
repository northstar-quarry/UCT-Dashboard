// IMOV — rendered text and real behaviour against a fake `/api/theme-performance`. Only the market
// clock is stood in for (a 60 s interval no test should wait on).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, within, cleanup } from '@testing-library/react'
import { SWRConfig } from 'swr'

const clock = vi.hoisted(() => ({ state: { isOpen: true, isPremarket: false, isExtended: false, isHalfDay: false } }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => clock.state }))

import ImovPanel, { resetImovMemory } from './ImovPanel'
import { formatPts } from './imovFormat'
import { THEMES_URL } from './imovModel'
import { PAYLOAD } from './__fixtures__/imovThemes'

const realFetch = globalThis.fetch
function serve(body, status = 200) {
  globalThis.fetch = vi.fn(async (url) => {
    if (String(url) !== THEMES_URL) return new Response('{}', { status: 404 })
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  })
}

/** The theme payload, one fund's `[sym, weight]` holdings, and today's changes (null: prices are down). */
function serveFund(fund, holdings, changes) {
  const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } })
  globalThis.fetch = vi.fn(async (u) => {
    const url = String(u)
    if (url === THEMES_URL) return json(PAYLOAD)
    if (url === `/api/etf/holdings/${fund}`) return json({ holdings: holdings.map(([sym, weight]) => ({ sym, weight })) })
    if (url.startsWith('/api/live-prices')) {
      if (!changes) return json({ detail: 'x' }, 500)
      return json(Object.fromEntries(Object.entries(changes).map(([s, c]) => [s, { change_pct: c }])))
    }
    return json({}, 404)
  })
}

function renderPanel(props = {}) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <ImovPanel {...props} />
    </SWRConfig>,
  )
}
const symsIn = (id) => within(screen.getByTestId(id)).getAllByRole('row').slice(1)
  .map((r) => r.getAttribute('data-testid')?.replace('terminal-imov-row-', '')).filter(Boolean)
const text = (id) => screen.getByTestId(id).textContent.replace(/\s+/g, ' ')

beforeEach(() => { resetImovMemory(); clock.state = { isOpen: true, isPremarket: false, isExtended: false, isHalfDay: false } })
afterEach(() => { cleanup(); globalThis.fetch = realFetch })

describe('IMOV', () => {
  it('opens on the theme moving most, labelled equal-weighted, and switches theme from the picker', async () => {
    serve(PAYLOAD)
    renderPanel()
    await screen.findByTestId('terminal-imov-total')
    expect(text('terminal-imov-total')).toContain('Equal-weighted')
    expect(text('terminal-imov-total')).toContain('AI Software 1D: -1.00% across 2 names')
    fireEvent.change(screen.getByTestId('terminal-imov-theme'), { target: { value: 'semiconductors' } })
    expect(text('terminal-imov-total')).toContain('Semiconductors 1D: +0.50% across 4 names')
    expect(symsIn('terminal-imov-up')).toEqual(['NVDA', 'AMD'])
    expect(symsIn('terminal-imov-down')).toEqual(['MU', 'AVGO'])
    expect(text('terminal-imov-row-NVDA')).toContain('+4.00%')
    expect(text('terminal-imov-row-NVDA')).toContain('+1.00 pts')
    expect(text('terminal-imov-row-AVGO')).toContain('-0.25 pts')
  })

  it('the reconciliation line adds the parts up to the theme’s equal-weight return', async () => {
    serve(PAYLOAD)
    renderPanel()
    await screen.findByTestId('terminal-imov-total')
    fireEvent.change(screen.getByTestId('terminal-imov-theme'), { target: { value: 'semiconductors' } })
    expect(text('terminal-imov-reconcile')).toBe(
      '+1.50 pts from the top contributors, -1.00 pts from the top detractors = +0.50%, the theme\'s equal-weight return.')
  })

  it('names what it did not count, and says when the tracker’s own figure differs', async () => {
    serve(PAYLOAD)
    renderPanel()
    await screen.findByTestId('terminal-imov-total')
    expect(screen.queryByTestId('terminal-imov-tracker')).toBeNull()   // AI Software: the two agree
    fireEvent.change(screen.getByTestId('terminal-imov-theme'), { target: { value: 'semiconductors' } })
    expect(text('terminal-imov-unpriced')).toContain('INTC')
    expect(text('terminal-imov-engine')).toContain('1 suggested member is not counted')
    expect(text('terminal-imov-tracker')).toContain('The Theme Tracker shows +1.00%')
    expect(text('terminal-imov-method')).toContain('not index or ETF weights')
  })

  it('a window chip (and a typed window) re-reads the same theme over that period', async () => {
    serve(PAYLOAD)
    renderPanel({ win: '1W' })
    await screen.findByTestId('terminal-imov-total')
    expect(text('terminal-imov-total')).toContain('Semiconductors 1W: +3.00%')
    expect(screen.getByTestId('terminal-imov-win-1W').getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByTestId('terminal-imov-win-1D'))
    expect(text('terminal-imov-total')).toContain('Semiconductors 1D: +0.50%')
  })

  it('a window chip is written into the command, so a reload keeps it (wave 3)', async () => {
    serve(PAYLOAD)
    const onRun = vi.fn()
    renderPanel({ win: '1W', onRun })
    await screen.findByTestId('terminal-imov-total')
    fireEvent.click(screen.getByTestId('terminal-imov-win-1M'))
    expect(onRun).toHaveBeenLastCalledWith('IMOV THEME SEMICONDUCTORS 1M', { here: true })
    fireEvent.click(screen.getByTestId('terminal-imov-win-1D'))
    expect(onRun).toHaveBeenLastCalledWith('IMOV THEME SEMICONDUCTORS', { here: true })   // 1D is the default
  })

  it('a row click loads that name into the linked group and keeps every function; rows are numbered for <GO>', async () => {
    serve(PAYLOAD)
    const onRun = vi.fn()
    const onRows = vi.fn()
    renderPanel({ win: '1W', onRun, onRows })
    await screen.findByTestId('terminal-imov-total')
    expect(onRows).toHaveBeenLastCalledWith(['$NVDA', '$AVGO', '$MU', '$AMD'])
    fireEvent.click(within(screen.getByTestId('terminal-imov-row-AVGO')).getByRole('button'))
    expect(onRun).toHaveBeenCalledWith('$AVGO', { keepFunction: true })
  })

  it('NVDA IMOV: the theme(s) holding NVDA, and NVDA’s own share of the move', async () => {
    serve(PAYLOAD)
    renderPanel({ sym: 'NVDA' })
    await screen.findByTestId('terminal-imov-total')
    expect(text('terminal-imov-memberships')).toContain('NVDA is in 2 themes')
    expect(text('terminal-imov-mine')).toContain('NVDA: +4.00% → +2.00 pts of the move, #1 of 2')
    fireEvent.click(within(screen.getByTestId('terminal-imov-memberships')).getByText('Semiconductors'))
    expect(text('terminal-imov-mine')).toContain('+1.00 pts of the move, #1 of 4')
  })

  it('remembers the theme across a reload on a new name it holds (a row click re-keys the panel)', async () => {
    serve(PAYLOAD)
    const first = renderPanel({ sym: 'NVDA' })
    await screen.findByTestId('terminal-imov-total')
    fireEvent.click(within(screen.getByTestId('terminal-imov-memberships')).getByText('Semiconductors'))
    first.unmount()
    renderPanel({ sym: 'NVDA' })
    await screen.findByTestId('terminal-imov-total')
    expect(text('terminal-imov-total')).toContain('Semiconductors')
  })

  it('SPY IMOV shows the holdings that moved it, by weight, against the fund’s own move', async () => {
    serveFund('SPY', [['NVDA', 60], ['AAPL', 30], ['XYZ', 8], ['NOPX', 2]], { SPY: 1.5, NVDA: 4, AAPL: -2, XYZ: 0 })
    const onRows = vi.fn()
    renderPanel({ sym: 'SPY', win: '1W', onRows })
    await screen.findByTestId('terminal-imov-fund')
    expect(text('terminal-imov-total')).toBe('SPY today: +1.50%. 1 of its 3 priced holdings are up.')
    expect(symsIn('terminal-imov-up')).toEqual(['NVDA'])
    expect(symsIn('terminal-imov-down')).toEqual(['AAPL'])
    expect(text('terminal-imov-row-NVDA')).toContain('60.00%+4.00%+2.40 pts')
    // The total is the fund's own move; what the list does not explain is said, never hidden.
    expect(text('terminal-imov-reconcile')).toBe(
      '+2.40 pts from the top contributors, -0.60 pts from the top detractors, -0.30 pts from everything else = +1.50%, the fund\'s own move.')
    expect(text('terminal-imov-method')).toContain('98% of SPY')
    expect(screen.getByText(/today only/)).toBeTruthy()
    expect(onRows).toHaveBeenLastCalledWith(['$NVDA', '$AAPL'])
    expect(globalThis.fetch.mock.calls.map((c) => String(c[0]))).not.toContain(THEMES_URL)
  })

  it('a fund its stocks do not explain (a 3x fund), and one with no stocks (gold), say so and price nothing', async () => {
    serveFund('TQQQ', [['NVDA', 50], ['AAPL', 27.7]], {})
    const a = renderPanel({ sym: 'TQQQ' })
    await screen.findByTestId('terminal-imov-fund-partial')
    expect(text('terminal-imov-fund-partial')).toContain('78% of the fund')
    a.unmount()
    serveFund('SPY', [], {})
    renderPanel({ sym: 'SPY' })
    await screen.findByTestId('terminal-imov-refused')
    expect(text('terminal-imov-refused')).toContain('no list of stocks for SPY')
    expect(globalThis.fetch.mock.calls.some((c) => String(c[0]).startsWith('/api/live-prices'))).toBe(false)
  })

  it('a failed holdings or price read on a fund is an outage with Retry, never an empty fund', async () => {
    globalThis.fetch = vi.fn(async () => new Response('{}', { status: 500 }))
    const a = renderPanel({ sym: 'SPY' })
    const failed = await screen.findByTestId('terminal-imov-fund-error')
    expect(failed.getAttribute('data-kind')).toBe('error')
    expect(failed.textContent).toContain('Retry')
    a.unmount()
    serveFund('SPY', [['NVDA', 95]], null)
    renderPanel({ sym: 'SPY' })
    expect((await screen.findByTestId('terminal-imov-fund-error')).textContent).toContain('Prices')
  })

  it('an ETF a theme uses as its proxy is read as a fund too, and still offers that UCT theme', async () => {
    serveFund('SMH', [['NVDA', 100]], { SMH: 4, NVDA: 4 })
    renderPanel({ sym: 'SMH' })
    await screen.findByTestId('terminal-imov-fund')
    expect(symsIn('terminal-imov-up')).toEqual(['NVDA'])
    fireEvent.click(screen.getByTestId('terminal-imov-proxy-semiconductors'))
    expect(text('terminal-imov-total')).toContain('Semiconductors 1D: +0.50%')
  })

  it('a name no theme holds says so and offers the picker', async () => {
    serve(PAYLOAD)
    renderPanel({ sym: 'ZZZZ' })
    await screen.findByTestId('terminal-imov-unheld')
    expect(text('terminal-imov-unheld')).toContain('No UCT theme holds ZZZZ.')
    expect(screen.getByTestId('terminal-imov-theme')).toBeTruthy()
  })

  it('a still-computing payload, a paywall and an outage are three different sentences', async () => {
    serve({ themes: [], status: 'computing' })
    const a = renderPanel()
    await screen.findByTestId('terminal-imov-computing')
    a.unmount()
    serve({ detail: 'x' }, 402)
    const b = renderPanel()
    expect((await screen.findByTestId('terminal-imov-error')).getAttribute('data-kind')).toBe('locked')
    b.unmount()
    serve({ detail: 'x' }, 500)
    renderPanel()
    const err = await screen.findByTestId('terminal-imov-error')
    expect(err.getAttribute('data-kind')).toBe('error')
    expect(err.textContent).toContain('Retry')
  })

  it('formatPts: signed points, and a rounding zero is never "-0.00"', () => {
    expect(formatPts(1)).toBe('+1.00 pts')
    expect(formatPts(-0.25)).toBe('-0.25 pts')
    expect(formatPts(-0.001)).toBe('0.00 pts')
    expect(formatPts(null)).toBe('—')
  })
})

describe('IMOV with a theme NAMED on the command line', () => {
  const GPU = { name: 'AI / GPU Chips', ticker: 'GPUX', theme_id: 'ai_gpu_chips', group_return: {},
    holdings: [{ sym: 'NVDA', source: 'owner', returns: { '1d': 3 } }, { sym: 'AMD', source: 'owner', returns: { '1d': 1 } }] }
  const WITH_GPU = { ...PAYLOAD, themes: [...PAYLOAD.themes, GPU] }

  it('opens the named theme, not the biggest mover, and says nothing about a default', async () => {
    serve(PAYLOAD)
    renderPanel({ theme: 'SEMICONDUCTORS' })
    await screen.findByTestId('terminal-imov-total')
    expect(text('terminal-imov-total')).toContain('Semiconductors 1D: +0.50% across 4 names')
    expect(screen.queryByText(/Opened on the theme moving most/)).toBeNull()
  })

  it('a multi-word name is case and spacing insensitive', async () => {
    serve(WITH_GPU)
    renderPanel({ theme: 'ai gpu   CHIPS' })
    await screen.findByTestId('terminal-imov-total')
    expect(text('terminal-imov-total')).toContain('AI / GPU Chips 1D: +2.00% across 2 names')
  })

  it('an ambiguous name asks which, and picking one writes it into the panel command', async () => {
    serve(WITH_GPU)
    const onRun = vi.fn()
    renderPanel({ theme: 'AI', onRun })
    await screen.findByTestId('terminal-imov-theme-ambiguous')
    expect(text('terminal-imov-theme-ambiguous')).toContain('"AI" fits 2 UCT themes. Which one did you mean?')
    fireEvent.click(screen.getByTestId('terminal-imov-didyoumean-ai_software'))
    expect(onRun).toHaveBeenCalledWith('IMOV THEME AI_SOFTWARE', { here: true })
    expect(text('terminal-imov-total')).toContain('AI Software')
  })

  it('an unknown name says so out loud, offers the nearest theme, and never guesses', async () => {
    serve(PAYLOAD)
    renderPanel({ theme: 'SEMICONDUTORS' })
    await screen.findByTestId('terminal-imov-theme-unknown')
    expect(text('terminal-imov-theme-unknown')).toContain('No UCT theme is called "SEMICONDUTORS".')
    expect(text('terminal-imov-theme-unknown')).toContain('Did you mean one of these?')
    expect(screen.getByTestId('terminal-imov-didyoumean-semiconductors')).toHaveTextContent('Open the Semiconductors theme')
    expect(screen.queryByTestId('terminal-imov-total')).toBeNull()
  })

  it('picking from the picker writes the theme (and a non-default window, and the security) into the command', async () => {
    serve(PAYLOAD)
    const onRun = vi.fn()
    renderPanel({ sym: 'NVDA', onRun })
    await screen.findByTestId('terminal-imov-total')
    fireEvent.click(screen.getByTestId('terminal-imov-win-1W'))
    fireEvent.change(screen.getByTestId('terminal-imov-theme'), { target: { value: 'semiconductors' } })
    expect(onRun).toHaveBeenLastCalledWith('NVDA IMOV THEME SEMICONDUCTORS 1W', { here: true })
  })

  it('one ticker-shaped word no theme holds, but a theme is called, offers that theme', async () => {
    serve(PAYLOAD)
    const onRun = vi.fn()
    renderPanel({ sym: 'SEMI', onRun })
    await screen.findByTestId('terminal-imov-unheld')
    expect(text('terminal-imov-unheld')).toContain('No UCT theme holds SEMI.')
    expect(text('terminal-imov-unheld')).toContain('Did you mean the Semiconductors theme?')
    fireEvent.click(screen.getByTestId('terminal-imov-didyoumean-semiconductors'))
    expect(onRun).toHaveBeenCalledWith('SEMI IMOV THEME SEMICONDUCTORS', { here: true })
  })
})
