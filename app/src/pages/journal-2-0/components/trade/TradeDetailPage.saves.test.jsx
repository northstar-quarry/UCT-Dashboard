// A trade's own page over the real store and a stand-in server: what the member writes is never lost, never lands on another trade, and
// Previous / Next walk the list the page was opened from.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { SWRConfig } from 'swr'

const said = vi.hoisted(() => ({ toast: vi.fn() }))
vi.mock('../../featureFlags', () => ({ useFeatureFlag: () => false }))
vi.mock('../../../../lib/appToast', async (real) => ({ ...(await real()), showAppToast: said.toast }))
vi.mock('../../../../components/chart/pane/ChartPane', () => ({ default: ({ sym }) => <div data-testid="chart">{sym}</div> }))
vi.mock('../../../../context/AuthContext', async () => {
  const { createContext } = await import('react')
  return { useIsPaid: () => true, useAuth: () => ({ user: null }), AuthContext: createContext({ user: null }) }
})
const account = vi.hoisted(() => ({ id: 'a1' }))
vi.mock('../../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: account.id, account: null, accounts: [], isAllAccounts: account.id == null }) }))
vi.mock('../../hooks/useJ2Settings', () => ({ default: () => ({ settings: { setups: ['VCP', 'Flag'], mistakeTags: ['late', 'fomo'], emotionTags: ['calm'] } }) }))
vi.mock('./TradeScreenshots', () => ({ default: () => null }))
vi.mock('../notebook/LinkedNotesPanel', () => ({ default: () => null }))
vi.mock('../EntryContextCard', () => ({ default: () => null }))
vi.mock('./TradeMoreMenu', () => ({ default: () => null }))
vi.mock('../ResearchMenu', () => ({ default: () => null }))

import TradeDetailPage from './TradeDetailPage'
import { forgetTradeSaves } from '../../lib/tradeSaves'

const of = (id, symbol, exitDay, more = {}) => ({
  id, symbol, side: 'Long', shares: 10, entryPrice: 50, exitPrice: 51, originalStop: 48, rMultiple: 0.5, pnlDollar: 10, pnlDollarNet: 10, pnlPercent: 0.02, holdDays: 1,
  result: 'Win', setup: 'VCP', entryDate: `${exitDay}T15:00:00Z`, exitDate: `${exitDay}T18:00:00Z`, notes: '', source: null, mistakeTags: [], emotionTags: [], accountId: 'a7', ...more,
})

let server, held, refuse, sent
const answer = (body, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body })
beforeEach(() => {
  forgetTradeSaves(); said.toast.mockClear(); account.id = 'a1'
  server = Object.fromEntries([
    of('t1', 'NVDA', '2026-12-04'), of('t2', 'AMD', '2026-12-03', { notes: 'about AMD' }), of('t3', 'AAPL', '2026-12-02', { setup: 'Flag' }), of('t4', 'NVDA', '2026-11-20', { side: 'Short' }),
  ].map((t) => [t.id, t]))
  held = null; refuse = false; sent = []
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const path = String(url).split('?')[0]
    const id = /^\/api\/j2\/trades\/([^/]+)$/.exec(path)?.[1]
    if (path === '/api/j2/trades') return answer({ trades: Object.values(server) })
    if (id && init.method === 'PATCH') {
      const change = JSON.parse(init.body)
      sent.push([id, change])
      if (held) await held.until
      if (refuse) return answer({}, false)
      server[id] = { ...server[id], ...change }
      return answer({ ...server[id] })
    }
    if (id) return answer({ trade: { ...server[id] }, brokerActivities: [] })
    if (path.endsWith('/trade-reviews/generate')) { sent.push(['review', path, JSON.parse(init.body).trade_id]); await held?.until; return answer({ id: 'r1', body: 'Good exit.' }) }
    return answer({})
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
/** Saves are held back until it is called. */
const hold = () => { let go; held = { until: new Promise((r) => { go = r }) }; return async () => { held = null; await act(async () => { go() }) } }

const At = () => { const at = useLocation(); return <output data-testid="at">{at.pathname + at.search}</output> }
const open = (entry = '/journal-2-0/trade/t1') => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <MemoryRouter initialEntries={[entry]}>
      <At /><Link to="/journal/trades">the log</Link><Link to="/journal-2-0/trade/t1">the first trade</Link>
      <Routes><Route path="/journal-2-0/trade/:id" element={<TradeDetailPage />} /><Route path="*" element={<p>elsewhere</p>} /></Routes>
    </MemoryRouter>
  </SWRConfig>,
)
const heading = (name) => screen.findByRole('heading', { level: 1, name })
const box = () => screen.getByLabelText('Notes')
const type = (value) => fireEvent.change(box(), { target: { value } })
const next = () => fireEvent.click(screen.getByRole('button', { name: 'Next trade' }))
const back = () => fireEvent.click(screen.getByRole('button', { name: 'Previous trade' }))
const go = (name) => fireEvent.click(screen.getByText(name))
const setupIs = (name) => screen.getByRole('button', { name: `Setup: ${name}` })

describe('the note', () => {
  it('written and left without leaving the box: coming back shows it, and leaving again sends nothing older over it', async () => {
    open(); await heading('NVDA')
    type('Bought the breakout')
    go('the log')
    await waitFor(() => expect(server.t1.notes).toBe('Bought the breakout'))
    go('the first trade'); await heading('NVDA')
    await waitFor(() => expect(box()).toHaveValue('Bought the breakout'))
    go('the log')
    await act(async () => {})
    expect(sent).toEqual([['t1', { notes: 'Bought the breakout' }]])
    expect(server.t1.notes).toBe('Bought the breakout')
  })
  it('is there at once when the member comes back before the save has ended', async () => {
    const release = hold()
    open(); await heading('NVDA')
    type('Slow line'); go('the log'); go('the first trade'); await heading('NVDA')
    expect(box()).toHaveValue('Slow line')
    await release()
    await waitFor(() => expect(server.t1.notes).toBe('Slow line'))
    expect(box()).toHaveValue('Slow line')
  })
  it('changed on another device: the box follows while nothing is being written, and never while something is', async () => {
    server.t1.notes = 'from the phone'
    open(); await heading('NVDA')
    expect(box()).toHaveValue('from the phone')
    go('the log'); server.t1.notes = 'from the tablet'
    go('the first trade'); await heading('NVDA')
    await waitFor(() => expect(box()).toHaveValue('from the tablet'))
    go('the log')
    await act(async () => {})
    expect(sent).toEqual([])                       // looked at, not written: nothing goes over it
  })
  it('that could not be saved on the way out is said, waits for the trade to be opened, and goes then', async () => {
    refuse = true
    open(); await heading('NVDA')
    type('Too late'); next(); await heading('AMD')
    expect(box()).toHaveValue('about AMD')
    await waitFor(() => expect(said.toast).toHaveBeenCalledWith('Your note on NVDA was not saved. Open the trade to try again.'))
    expect(screen.queryByText(/That was not saved/)).toBeNull()      // it is not this trade's
    refuse = false
    back(); await heading('NVDA')
    expect(box()).toHaveValue('Too late')
    await waitFor(() => expect(server.t1.notes).toBe('Too late'))
  })
  it('that could not be saved while the page is open keeps its words and says so at the box, until it is saved', async () => {
    refuse = true
    open(); await heading('NVDA')
    type('Words'); fireEvent.blur(box())
    expect(await screen.findByText('That was not saved. Nothing is lost: try again.')).toBeVisible()
    expect(box()).toHaveValue('Words')
    refuse = false
    fireEvent.blur(box())
    await waitFor(() => expect(screen.queryByText(/That was not saved/)).toBeNull())
    expect(server.t1.notes).toBe('Words')
    expect(said.toast).not.toHaveBeenCalled()
  })
  it('is saved when the window goes into the background: a phone may close it there', async () => {
    open(); await heading('NVDA')
    type('Before the call')
    const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await waitFor(() => expect(server.t1.notes).toBe('Before the call'))
    state.mockRestore()
  })
})

describe('moving on while something is still being saved', () => {
  it('a slow save stays with its trade', async () => {
    const release = hold()
    open(); await heading('NVDA')
    fireEvent.click(setupIs('VCP')); fireEvent.click(await screen.findByRole('option', { name: 'Flag' }))
    next(); await heading('AMD')
    await release()
    await waitFor(() => expect(server.t1.setup).toBe('Flag'))
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('AMD')
    expect(setupIs('VCP')).toBeInTheDocument()
    expect(box()).toHaveValue('about AMD')
    back(); await heading('NVDA')
    expect(setupIs('Flag')).toBeInTheDocument()
  })
  it('one that fails then is not said on the next trade', async () => {
    const release = hold(); refuse = true
    open(); await heading('NVDA')
    fireEvent.click(setupIs('VCP')); fireEvent.click(await screen.findByRole('option', { name: 'Flag' }))
    next(); await heading('AMD')
    await release()
    expect(screen.queryByText(/That was not saved/)).toBeNull()
    refuse = false
    back(); await heading('NVDA')
    await waitFor(() => expect(setupIs('VCP')).toBeInTheDocument())
  })
  it('a review that Compass is still writing does not appear under the next trade', async () => {
    const release = hold()
    open(); await heading('NVDA')
    fireEvent.click(screen.getByRole('button', { name: 'Review this trade' }))
    expect(screen.queryByRole('button', { name: 'Review this trade' })).toBeNull()
    next(); await heading('AMD')
    expect(screen.getByRole('button', { name: 'Review this trade' })).toBeInTheDocument()
    await release()
    expect(screen.queryByText('Good exit.')).toBeNull()
  })
  it('with All accounts chosen the review is asked for in the account the trade is in', async () => {
    account.id = null
    open(); await heading('NVDA')
    fireEvent.click(screen.getByRole('button', { name: 'Review this trade' }))
    expect(await screen.findByText('Good exit.')).toBeInTheDocument()
    expect(sent).toEqual([['review', '/api/j2/accounts/a7/coach/trade-reviews/generate', 't1']])
  })
})

describe('Previous and Next', () => {
  const at = () => screen.getByTestId('at').textContent
  const steps = async (name) => { next(); await heading(name); return at() }
  it('walk the trades the filter in the address shows, by the day they were closed on', async () => {
    open('/journal-2-0/trade/t1?sc_sym=nv&sc_v=1'); await heading('NVDA')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Next trade' })).toBeEnabled())
    next()
    await waitFor(() => expect(at()).toBe('/journal-2-0/trade/t4?sc_sym=nv&sc_v=1'))
    expect(screen.getByRole('button', { name: 'Next trade' })).toBeDisabled()
  })
  it.each([
    ['sc_side=Short', 't4', null], ['sc_setup=Flag', 't3', null], ['sc_from=2026-12-02&sc_to=2026-12-03', 't2', 't3'], ['', 't1', 't2'],
  ])('%s', async (query, first, then) => {
    open(`/journal-2-0/trade/${first}?${query}`); await heading(server[first].symbol)
    expect(screen.getByRole('button', { name: 'Previous trade' })).toBeDisabled()
    const button = screen.getByRole('button', { name: 'Next trade' })
    if (!then) { await act(async () => {}); expect(button).toBeDisabled() }
    else { await waitFor(() => expect(button).toBeEnabled()); expect(await steps(server[then].symbol)).toContain(`/trade/${then}`) }
  })
  it('walk the list it was opened from as it stood there, whatever its order was', async () => {
    open({ pathname: '/journal-2-0/trade/t3', state: { walk: ['t2', 't3', 't1'] } }); await heading('AAPL')
    expect(await steps('NVDA')).toBe('/journal-2-0/trade/t1')
    expect(screen.getByRole('button', { name: 'Next trade' })).toBeDisabled()
    back(); await heading('AAPL'); back(); await heading('AMD')
    expect(screen.getByRole('button', { name: 'Previous trade' })).toBeDisabled()
  })
})
