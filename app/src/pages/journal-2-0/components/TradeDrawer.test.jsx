import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { optionClosedToRow } from '../lib/optionCalcs'
import TradeDrawer from './TradeDrawer'

const navigateMock = vi.fn()
const { sendCaptureMock, paid, swr } = vi.hoisted(() => ({
  sendCaptureMock: vi.fn(() => Promise.resolve('NVDA sent to “Tuesday”')), paid: { on: false }, swr: { moves: null },
}))
vi.mock('react-router-dom', () => ({ useNavigate: () => navigateMock }))
vi.mock('../lib/sendToJournal', () => ({ sendCaptureToJournal: (...a) => sendCaptureMock(...a) }))
// The ticker search has its own tests; this stand-in answers in LOWER case, so the upper case below is the window's own.
vi.mock('../../../components/chart/SymbolSearch', () => ({
  default: ({ sym, onSymbolChange, displayLabel }) => <button data-sym={sym == null ? '' : String(sym)} onClick={() => onSymbolChange('amd')}>{displayLabel || sym || 'search'}</button>,
}))
vi.mock('../../../hooks/useMobileSWR', () => ({ default: () => ({ data: swr.moves }) }))
vi.mock('../../../components/voice/CompassAssistButton', () => ({ default: ({ pageHint }) => <button data-hint={pageHint}>Talk about it</button> }))
vi.mock('../../../context/AuthContext', () => ({ useIsPaid: () => paid.on }))
vi.mock('../hooks/useJ2Settings', () => ({ default: () => ({ settings: { setups: ['VCP', 'Flag'] } }) }))

const leg = (legIndex, side, strike, entryPrice, exitPrice, qty = 2, contractType = 'call') => ({ id: `l${legIndex}`, legIndex, side, contractType, strike, expiration: '2026-06-18', qty, entryPrice, exitPrice })
const CALL = {
  id: 'strat_7', underlying: 'NVDA', strategyType: 'long_call', netEntry: 1000, netExit: 1600, fees: 1.5, exitFees: 1.5, status: 'closed',
  entryDate: '2026-05-01T00:00:00+00:00', closedAt: '2026-05-11T00:00:00+00:00', pnlDollar: 597, pnlPercent: 0.597, rMultiple: 0.6, result: 'Win', setup: 'VCP', notes: 'Held for the gap.',
  // Not what a saved chart is tied to: that is the row's own id. This one belongs to the broker import.
  tradeRef: 'id:some-stable-reference',
  legs: [leg(0, 'buy', 550, 5, 8)],
}
const SPREAD = { ...CALL, id: 'strat_8', strategyType: 'vertical_debit_call', legs: [leg(0, 'buy', 550, 8, 12), leg(1, 'sell', 560, 3, 4)] }
const open = (strategy = CALL, props) => render(<TradeDrawer trade={optionClosedToRow(strategy)} accountId="a1" onClose={() => {}} {...props} />)
const win = () => screen.getByRole('dialog')

beforeEach(() => {
  sendCaptureMock.mockClear(); navigateMock.mockClear(); paid.on = false; swr.moves = null
  global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({}) }))
})

describe('a closed option trade in its window', () => {
  it('says what it made, what happened and at what prices, in words', () => {
    open()
    expect(win()).toHaveAccessibleName(/^NVDA Jun\s18 \$550C/)
    expect(win()).toHaveTextContent('Long call · Win')
    expect(screen.getByText('+$597.00')).toHaveAttribute('data-private')
    expect(screen.getByText('+59.70%')).toBeInTheDocument()
    expect(screen.getByTestId('option-story')).toHaveTextContent(/^Paid \$1,000\.00 on May 1(, 2026)?, sold for \$1,600\.00 on May 11(, 2026)?\. Fees \$3\.00\.$/)
    expect(within(screen.getAllByRole('row')[1]).getAllByRole('cell').map((c) => c.textContent)).toEqual([expect.stringMatching(/^Long 550 call ×2 Jun 18/), '$5.00', '$8.00'])
    expect(win()).toHaveTextContent('VCP'); expect(win()).toHaveTextContent('Held for the gap.')
    expect(win()).not.toHaveTextContent(/shares/i)
  })
  it('says nothing of an opening day that nobody knows', () => {
    open({ ...CALL, entryEstimated: true, source: 'broker' })
    expect(screen.getByTestId('option-story')).toHaveTextContent(/^Paid \$1,000\.00, sold for \$1,600\.00 on May 11(, 2026)?\. Fees \$3\.00\.$/)
    expect(screen.getByRole('button', { name: 'Talk about it' }).dataset.hint).toContain(' · entered at $5.00 · exited May 11')
  })

  it('a spread has its own name and net prices, not its first leg\'s, and shows every leg', () => {
    const row = optionClosedToRow(SPREAD)
    expect(row).toMatchObject({ symbol: 'NVDA 550/560 call debit spread Jun 18', side: 'Long', shares: 2, entryPrice: 5, exitPrice: 8 })
    open(SPREAD)
    expect(screen.getAllByRole('row').slice(1).map((r) => r.textContent)).toEqual([expect.stringContaining('Long 550 call'), expect.stringContaining('Short 560 call')])
  })

  it('one that brought money in, and one that expired', () => {
    open({ ...SPREAD, strategyType: 'vertical_credit_call', netEntry: -300, netExit: -100 })
    expect(screen.getByTestId('option-story')).toHaveTextContent(/^Received \$300\.00 on May 1(, 2026)?, bought back for \$100\.00 on May 11/)
  })
  it('one that expired', () => {
    open({ ...CALL, status: 'expired', netExit: 0, fees: 0, exitFees: 0 })
    expect(screen.getByTestId('option-story')).toHaveTextContent(/^Paid \$1,000\.00 on May 1(, 2026)?, expired on May 11(, 2026)?\.$/)
  })

  it('its setup is picked here, the only place on a phone; one that was not saved goes back, and says so', async () => {
    open({ ...CALL, setup: null })
    const pick = async (name) => {
      fireEvent.click(screen.getByRole('button', { name: /^Setup/ }))
      fireEvent.click(screen.getByRole('option', { name }))
      await waitFor(() => expect(screen.queryByRole('option')).toBeNull())
    }
    expect(screen.getByRole('button', { name: /^Setup/ })).toHaveTextContent('No setup')
    await pick('Flag')
    expect(screen.getByRole('button', { name: /^Setup/ })).toHaveTextContent('Flag')
    const put = globalThis.fetch.mock.calls.filter(([, o]) => o?.method === 'PUT')
    expect(put.map(([u, o]) => [u, JSON.parse(o.body)])).toEqual([['/api/j2/options/strat_7', { setup: 'Flag' }]])
    // Compass is told the setup that stands here, not the one from when the window was opened
    const told = () => screen.getByRole('button', { name: 'Talk about it' }).dataset.hint
    expect(told()).toMatch(/ · setup: Flag$/)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    globalThis.fetch = vi.fn(async () => ({ ok: false, status: 500, json: async () => ({ detail: 'boom' }) }))
    await pick('VCP')
    expect(await screen.findByRole('alert')).toHaveTextContent('That was not saved. Nothing is lost: try again.')
    expect(screen.getByRole('button', { name: /^Setup/ })).toHaveTextContent('Flag')
    expect(told()).toMatch(/ · setup: Flag$/)
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({}) }))
    await pick('No setup')
    expect(told()).not.toMatch(/setup/)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('one that was typed in can be deleted here, and the window closes with it; a broker\'s cannot', async () => {
    const onClose = vi.fn()
    const { unmount } = open({ ...CALL, source: 'manual' }, { onClose })
    fireEvent.click(screen.getByRole('button', { name: 'More for this trade' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete trade' }))
    expect(await screen.findByRole('dialog', { name: /^Delete this NVDA Jun 18 \$550C.* trade\?$/ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Delete trade' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(globalThis.fetch.mock.calls.filter(([, o]) => o?.method === 'DELETE').map(([u]) => u)).toEqual(['/api/j2/options/strat_7'])
    unmount()
    open({ ...CALL, source: 'broker' })
    expect(screen.queryByRole('button', { name: 'More for this trade' })).toBeNull()
  })

  it('a figure that is not known is a dash that says why; the option\'s own figures only when its prices are known', () => {
    const { rerender } = open({ ...CALL, rMultiple: null })
    expect(screen.getByText('An option trade has an R when you closed it in the Journal and its loss was limited.')).toHaveClass('sr-only')
    expect(screen.queryByText('Exit efficiency')).toBeNull()
    swr.moves = { dataQuality: 'underlying', exitEfficiency: 0.5, trueR: 2 }
    rerender(<TradeDrawer trade={optionClosedToRow({ ...CALL, id: 'b' })} accountId="a1" onClose={() => {}} />)
    expect(screen.queryByText('Exit efficiency')).toBeNull()
    swr.moves = { dataQuality: 'option_daily', exitEfficiency: 0.5, trueR: null }
    rerender(<TradeDrawer trade={optionClosedToRow({ ...CALL, id: 'c' })} accountId="a1" onClose={() => {}} />)
    expect(screen.getByText('50%')).toBeInTheDocument()
    expect(screen.getByText(/never traded below your entry/)).toHaveClass('sr-only')
    // of the whole time it was held, and nobody knows when that began
    rerender(<TradeDrawer trade={optionClosedToRow({ ...CALL, id: 'd', entryEstimated: true, source: 'broker' })} accountId="a1" onClose={() => {}} />)
    expect(screen.queryByText('Exit efficiency')).toBeNull()
  })

  it('nothing is drawn when no trade is picked, and Escape closes it', () => {
    const onClose = vi.fn()
    const { container, rerender } = render(<TradeDrawer trade={null} accountId="a1" onClose={onClose} />)
    expect(container).toBeEmptyDOMElement()
    rerender(<TradeDrawer trade={optionClosedToRow(CALL)} accountId="a1" onClose={onClose} />)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('Save to Notebook', () => {
  it('saves the STOCK\'s chart over the days it was held, tied to this strategy', async () => {
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Save to Notebook' }))
    fireEvent.click(await screen.findByText('Notebook inbox'))
    await waitFor(() => expect(sendCaptureMock).toHaveBeenCalledTimes(1))
    const [widgetId, capture, opts] = sendCaptureMock.mock.calls[0]
    expect(widgetId).toBe('chart')
    // ⚰️ it asked for a chart of "NVDA Jun 18 $550C", which is no ticker
    expect(capture).toMatchObject({ symbol: 'NVDA', tf: 'D' })
    expect(capture.from).toBeLessThan(Date.parse('2026-05-01') / 1000)
    expect(capture.to).toBeGreaterThan(Date.parse('2026-05-11') / 1000)
    // The row's own id and its kind: never `tradeRef`, which is the broker import's name for it.
    expect(opts).toMatchObject({ target: 'inbox', tradeRef: 'strat_7', tradeRefType: 'option_strategy' })
  })
  // Until 2026-12-31 the answer was drawn on the page behind the window, where nobody saw it, and was gone after two seconds.
  it('the answer is said over the window', async () => {
    const { container } = open()
    fireEvent.click(screen.getByRole('button', { name: 'Save to Notebook' }))
    fireEvent.click(await screen.findByText('Notebook inbox'))
    const said = await screen.findByText('NVDA sent to “Tuesday”')
    expect(container).not.toContainElement(said)
    expect(said.closest('[role="status"]').parentElement).toBe(document.body)      // fixed and over every window: Toast.module.css
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText('NVDA sent to “Tuesday”')).toBeNull()
    expect(win()).toBeInTheDocument()
  })
})

describe('Research', () => {
  const menu = () => fireEvent.click(screen.getByRole('button', { name: 'Research' }))
  it('opens the stock\'s page, or the agent on it, and the page knows the way back', () => {
    open(); menu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Full research' }))
    expect(navigateMock).toHaveBeenLastCalledWith('/research/NVDA?from=option%3Astrat_7')
    menu(); fireEvent.click(screen.getByRole('menuitem', { name: 'Ask the UCT Agent about NVDA' }))
    expect(navigateMock).toHaveBeenLastCalledWith('/research/NVDA?section=ai&from=option%3Astrat_7')
  })
  it('compares the stock with another', async () => {
    open(); menu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Compare NVDA with…' }))
    const search = await waitFor(() => { const el = document.querySelector('[data-sym="NVDA"]'); expect(el).toBeTruthy(); return el })
    fireEvent.click(search)
    expect(navigateMock).toHaveBeenLastCalledWith('/research/NVDA/compare/AMD?from=option%3Astrat_7')
  })
})

describe('Compass review', () => {
  const answer = (body, ok = true) => { global.fetch = vi.fn(async (url) => ({ ok: String(url).includes('trade-reviews') ? ok : true, status: ok ? 200 : 500, json: async () => (String(url).includes('trade-reviews') ? body : {}) })) }
  it('is for paid members, asks for this strategy and shows what came back', async () => {
    open(); expect(screen.queryByText('Compass review')).toBeNull()
  })
  // once the server has said that there is none yet
  const ask = async () => { const b = screen.getByRole('button', { name: 'Review this trade' }); await waitFor(() => expect(b).toBeEnabled()); fireEvent.click(b) }
  it('asks once for this strategy', async () => {
    paid.on = true; answer({ id: 'r1', body: 'The spread did its job.' }); open()
    await ask()
    expect(await screen.findByText('The spread did its job.')).toBeInTheDocument()
    const [url, sent] = global.fetch.mock.calls.find(([u, o]) => String(u).includes('trade-reviews') && o?.method === 'POST')
    expect(url).toBe('/api/j2/accounts/a1/coach/trade-reviews/generate')
    expect(JSON.parse(sent.body)).toEqual({ trade_id: 'strat_7' })
  })
  it('an answer that is an error is said, not drawn as an empty review', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    paid.on = true; answer({ error: 'trade strat_7 not found' }); open()
    await ask()
    expect(await screen.findByRole('alert')).toHaveTextContent("Compass couldn't review this trade. Try again.")
    expect(screen.getByRole('button', { name: 'Review this trade' })).toBeEnabled()
  })
})
