// A trade's own page over the real store and a stand-in server: what the member writes is never lost, never lands on another trade, and
// Previous / Next walk the list the page was opened from.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
const WORDS = vi.hoisted(() => ({ setups: ['VCP', 'Flag'], mistakeTags: ['late', 'fomo', 'chased'], emotionTags: ['calm'] }))
vi.mock('../../hooks/useJ2Settings', () => ({ default: () => ({ settings: WORDS }) }))
vi.mock('./TradeScreenshots', () => ({ default: () => null }))
vi.mock('../notebook/LinkedNotesPanel', () => ({ default: () => null }))
vi.mock('../EntryContextCard', () => ({ default: () => null }))
vi.mock('./TradeMoreMenu', () => ({ default: () => null }))
vi.mock('../ResearchMenu', () => ({ default: () => null }))

import TradeDetailPage from './TradeDetailPage'
import { forgetTradeSaves, noteOnItsWay } from '../../lib/tradeSaves'
import { forgetOutliving } from '../../hooks/useOutliving'

const of = (id, symbol, exitDay, more = {}) => ({
  id, symbol, side: 'Long', shares: 10, entryPrice: 50, exitPrice: 51, originalStop: 48, rMultiple: 0.5, pnlDollar: 10, pnlDollarNet: 10, pnlPercent: 0.02, holdDays: 1,
  result: 'Win', setup: 'VCP', entryDate: `${exitDay}T15:00:00Z`, exitDate: `${exitDay}T18:00:00Z`, notes: '', source: null, mistakeTags: [], emotionTags: [], accountId: 'a7', ...more,
})

let server, held, refuse, sent, reviews
const answer = (body, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body })
beforeEach(() => {
  forgetTradeSaves(); said.toast.mockClear(); account.id = 'a1'
  server = Object.fromEntries([
    of('t1', 'NVDA', '2026-12-04'), of('t2', 'AMD', '2026-12-03', { notes: 'about AMD' }), of('t3', 'AAPL', '2026-12-02', { setup: 'Flag' }), of('t4', 'NVDA', '2026-11-20', { side: 'Short' }),
  ].map((t) => [t.id, t]))
  held = null; refuse = false; sent = []; reviews = {}; forgetOutliving()
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const path = String(url).split('?')[0]
    const id = /^\/api\/j2\/trades\/([^/]+)$/.exec(path)?.[1]
    if (path === '/api/j2/trades') return answer({ trades: Object.values(server) })
    if (path === '/api/j2/accounts/a7/settings') return answer(WORDS)      // these trades are of another account than the one chosen
    if (id && init.method === 'PATCH') {
      const change = JSON.parse(init.body)
      sent.push([id, change])
      if (held) await held.until
      if (refuse) return answer({}, false)
      server[id] = { ...server[id], ...change }
      if (change.originalStop) { const t = server[id]; t.rMultiple = (t.exitPrice - t.entryPrice) / (t.entryPrice - t.originalStop) }      // as trades.py works it out
      return answer({ ...server[id] })
    }
    if (id) return answer({ trade: { ...server[id] }, brokerActivities: [] })
    if (path.endsWith('/trade-reviews') && !init.method) return answer({ reviews: reviews[new URLSearchParams(String(url).split('?')[1]).get('trade_id')] || [] })
    if (path.endsWith('/trade-reviews/generate')) { const of = JSON.parse(init.body).trade_id; sent.push(['review', path, of]); await held?.until; reviews[of] = [{ id: 'r1', body: 'Good exit.' }]; return answer(reviews[of][0]) }
    return answer({})
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
// Words still in the box are saved as the page is left, and the answer is written into SWR's cache: let that happen while there is one.
afterEach(async () => {
  if (screen.queryByLabelText('Notes')) fireEvent.blur(box())
  await waitFor(() => expect(Object.keys(server).some(noteOnItsWay)).toBe(false))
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
  it('put back to what it was while the first save is still on its way: the words taken out do not return', async () => {
    const release = hold()
    open(); await heading('NVDA')
    type('Wrong trade'); fireEvent.blur(box())
    type('')
    expect(box()).toHaveValue('')
    fireEvent.blur(box())
    await release()
    await waitFor(() => expect(sent.map((x) => x[1])).toEqual([{ notes: 'Wrong trade' }, { notes: '' }]))
    await waitFor(() => expect(server.t1.notes).toBe(''))
    expect(box()).toHaveValue('')
  })
  it('cleared while the first save is on its way, and not left yet: its answer does not refill the box', async () => {
    const release = hold()
    open(); await heading('NVDA')
    type('Wrong trade'); fireEvent.blur(box()); type('')
    await release()
    await waitFor(() => expect(server.t1.notes).toBe('Wrong trade'))
    await act(async () => {})
    expect(box()).toHaveValue('')
  })
  it('that could not be saved and was put back to what it was: not brought back the next time', async () => {
    refuse = true
    open(); await heading('NVDA')
    type('Wrong trade'); fireEvent.blur(box())
    await screen.findByText(/That was not saved/)
    refuse = false
    type(''); next(); await heading('AMD'); back(); await heading('NVDA')
    await waitFor(() => expect(noteOnItsWay('t1')).toBe(false))
    expect(box()).toHaveValue('')
    expect(server.t1.notes).toBe('')
  })
  it('that failed, and was written on another device since: opening the trade again keeps both, and says so', async () => {
    refuse = true
    open(); await heading('NVDA')
    type('From the desk'); next(); await heading('AMD')
    await waitFor(() => expect(said.toast).toHaveBeenCalled())
    refuse = false; server.t1.notes = 'From the phone'
    back(); await heading('NVDA')
    await waitFor(() => expect(server.t1.notes).toBe('From the phone\n\nFrom the desk'))
    await waitFor(() => expect(box()).toHaveValue('From the phone\n\nFrom the desk'))
    expect(screen.getByText('This note was also changed on another device. It now holds both.')).toBeInTheDocument()
  })
  it('typed on while the two are put together: the box, and what is saved from it, hold the others\' words too', async () => {
    refuse = true
    open(); await heading('NVDA')
    type('mine'); fireEvent.blur(box())
    await screen.findByText(/That was not saved/)
    refuse = false
    server.t1.notes = 'from the phone'
    const release = hold()
    fireEvent.blur(box())                          // sent again: it looks first what is there by now
    type('mine and more')
    await waitFor(() => expect(sent.at(-1)).toEqual(['t1', { notes: 'from the phone\n\nmine' }]))
    await release()
    expect(await screen.findByText('This note was also changed on another device. It now holds both.')).toBeInTheDocument()
    expect(box()).toHaveValue('from the phone\n\nmine and more')
    fireEvent.blur(box())
    await waitFor(() => expect(server.t1.notes).toBe('from the phone\n\nmine and more'))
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
  it('a tag stays while it is being saved, whatever is read meanwhile, and the next one is added to it', async () => {
    open(); await heading('NVDA')
    let release
    const patch = globalThis.fetch
    globalThis.fetch = vi.fn((url, init) => { if (init?.method === 'PATCH' && sent.length === 1) release ||= hold(); return patch(url, init) })
    fireEvent.click(await screen.findByRole('button', { name: 'Late' })); fireEvent.click(screen.getByRole('button', { name: 'FOMO' }))
    await waitFor(() => expect(sent).toHaveLength(2))                 // the first is saved and the trade is read again; the second is on its way
    await act(async () => { await new Promise((r) => { setTimeout(r, 20) }) })
    expect(screen.getByRole('button', { name: 'FOMO' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Chased' }))
    await release()
    await waitFor(() => expect(server.t1.mistakeTags).toEqual(['late', 'fomo', 'chased']))
  })
  it('a review that Compass is still writing does not appear under the next trade', async () => {
    const release = hold()
    open(); await heading('NVDA')
    fireEvent.click(screen.getByRole('button', { name: 'Review this trade' }))
    expect(screen.queryByRole('button', { name: 'Review this trade' })).toBeNull()
    next(); await heading('AMD')
    expect(screen.getByRole('button', { name: 'Review this trade' })).toBeInTheDocument()
    back(); await heading('NVDA')
    expect(screen.queryByRole('button', { name: 'Review this trade' })).toBeNull()      // still being written: not offered a second time
    next(); await heading('AMD')
    await release()
    expect(screen.queryByText('Good exit.')).toBeNull()
    back(); await heading('NVDA')
    expect(await screen.findByText('Good exit.')).toBeInTheDocument()
    expect(sent.filter(([what]) => what === 'review')).toHaveLength(1)
  })
  it('a review that was written before stands there when the trade is opened, without asking for it again', async () => {
    reviews.t1 = [{ id: 'r9', body: 'You held it well.' }]
    open(); await heading('NVDA')
    expect(await screen.findByText('You held it well.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Review this trade' })).toBeNull()
    next(); await heading('AMD')
    expect(screen.queryByText('You held it well.')).toBeNull()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review this trade' })).toBeEnabled())
  })
  it('with All accounts chosen the review is asked for in the account the trade is in', async () => {
    account.id = null
    open(); await heading('NVDA')
    fireEvent.click(screen.getByRole('button', { name: 'Review this trade' }))
    expect(await screen.findByText('Good exit.')).toBeInTheDocument()
    expect(sent).toEqual([['review', '/api/j2/accounts/a7/coach/trade-reviews/generate', 't1']])
  })
})

// Until 2026-12-31 a stop could be added once and never put right: a wrong one kept a wrong R for good. And the form closed as soon as Save was
// pressed: one that could not be saved was gone, under "Nothing is lost".
describe('the stop', () => {
  const field = () => screen.getByLabelText('Your stop when you entered')
  const press = (name) => fireEvent.click(screen.getByRole('button', { name }))
  const r = () => screen.getByText('R-multiple').nextElementSibling.textContent
  const change = (value) => { press('Change stop'); fireEvent.change(field(), { target: { value } }); press('Save') }

  it('that is wrong can be changed: the form starts from it, stays with what was typed until it is saved, and R follows', async () => {
    const release = hold()
    open(); await heading('NVDA')
    expect(r()).toBe('+0.5R Change stop')
    press('Change stop')
    expect(field()).toHaveValue(48)
    expect(screen.queryByRole('button', { name: 'Change stop' })).toBeNull()      // its form is open
    fireEvent.change(field(), { target: { value: '49' } }); press('Save')
    expect(await screen.findByRole('button', { name: 'Saving…' })).toBeDisabled()
    expect(field()).toHaveValue(49)
    fireEvent.keyDown(field(), { key: 'Escape' })
    expect(field()).toHaveValue(49)                                              // on its way: nothing to call off
    await release()
    await waitFor(() => expect(screen.queryByLabelText('Your stop when you entered')).toBeNull())
    expect(sent).toEqual([['t1', { originalStop: 49 }]])
    expect(r()).toBe('+1.0R Change stop')
  })
  it('that could not be saved is still in its field, and goes the next time', async () => {
    refuse = true
    open(); await heading('NVDA')
    change('49')
    expect(await screen.findByText('That was not saved. Nothing is lost: try again.')).toBeVisible()
    expect(field()).toHaveValue(49)
    refuse = false
    press('Save')
    await waitFor(() => expect(r()).toBe('+1.0R Change stop'))
    expect(screen.queryByText(/That was not saved/)).toBeNull()
  })
  it('that could not be saved and is given up: Cancel takes the words away too, and the old one stands', async () => {
    refuse = true
    open(); await heading('NVDA')
    change('49')
    await screen.findByText(/That was not saved/)
    press('Cancel')
    expect(screen.queryByText(/That was not saved/)).toBeNull()
    expect(r()).toBe('+0.5R Change stop')
  })
  it('saved after the member has moved on: the form of the next trade is left alone', async () => {
    const release = hold()
    open(); await heading('NVDA')
    change('49'); next(); await heading('AMD')
    press('Change stop')
    await release()
    await waitFor(() => expect(server.t1.originalStop).toBe(49))
    expect(field()).toHaveValue(48)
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
