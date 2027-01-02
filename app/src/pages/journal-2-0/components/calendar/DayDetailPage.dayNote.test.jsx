// The day's page with the switch on: one note for the day instead of four boxes (DayNote.jsx). With the switch off it is the page it was
// before 2027-01-02, which the other tests of this page hold. Everything of the page is REAL here; only the network is not.
import { useEffect } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { SWRConfig } from 'swr'
vi.mock('../../surfaces/NotebookSurface', () => ({ default: () => null, NoteInPlace: () => <div><button type="button">A button of the editor</button></div> }))
vi.mock('../../lib/offline/noteHasUnsentWork', async (real) => ({ ...(await real()), noteHasUnsentWork: async () => ({ unsent: false, why: null }) }))
vi.mock('../../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'a1', account: { balanceSource: 'manual' } }) }))
vi.mock('../../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {} }), parsePref: (raw, fallback) => raw ?? fallback }))
vi.mock('./MiniMonthNav', () => ({ default: () => null }))
vi.mock('../TradeDrawer', () => ({ default: () => null }))
vi.mock('../../hooks/useJ2OptionMarks', () => ({ default: () => ({ marks: null }) }))
import DayDetailPage from './DayDetailPage'
import { AuthContext } from '../../../../context/AuthContext'
import { setCurrentAccountId } from '../../lib/offline/currentAccount'

const D = '2026-12-21'
const METRICS = { basis: 'closed', netPnlDollar: 0, pnlPercent: 0, rSum: 0, tradeCount: 0, winners: 0, losers: 0, winRate: null }
const LINK = { kind: 'link', url: 'https://tradingview.com/x/1', label: 'My chart', addedAt: '2026-12-21T15:00:00Z' }
const NOTE = { id: 'n1', title: D, lines: [{ kind: 'text', text: 'NVDA over 140' }] }
let go, turn
function Nav() { const n = useNavigate(); useEffect(() => { go = n }); return <output data-testid="address">{useLocation().pathname}</output> }
/** @param server - the day's own record; `read`: the answer for the day, where it is not that */
function open(on, server = {}, read = null) {
  const asked = []
  const day = { notes: '', prepNotes: 'In a box', midDayNotes: '', recapNotes: '', attachments: [], rules: [], ...server }
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    asked.push(`${init?.method ?? 'GET'} ${String(url)}`)
    if (init?.method === 'PUT') { Object.assign(day, JSON.parse(init.body)); return { ok: true, json: async () => structuredClone(day) } }
    if (String(url).includes('/calendar/day/')) return read ? read() : { ok: true, json: async () => ({ metrics: METRICS, trades: [], strategies: { closed: [], expiring: [] }, notes: structuredClone(day) }) }
    if (String(url).includes('/notes/daily?')) return { ok: true, json: async () => ({ note: NOTE, old: [{ key: 'prepNotes', name: 'Pre-market prep', lines: ['In a box'] }] }) }
    return { ok: true, json: async () => ({}) }
  }))
  const page = (journalDayNoteEnabled) => (
    <AuthContext.Provider value={{ user: { id: 'm1' }, journalDayNoteEnabled }}>
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <MemoryRouter initialEntries={[`/journal-2-0/calendar/${D}`]}><Nav />
          <Routes><Route path="/journal-2-0/calendar/:date" element={<DayDetailPage />} /><Route path="*" element={null} /></Routes>
        </MemoryRouter>
      </SWRConfig>
    </AuthContext.Provider>
  )
  const { rerender } = render(page(on))
  turn = (next) => rerender(page(next))
  return asked
}
const boxes = () => screen.queryByRole('button', { name: /Pre-market prep/ })
const note = () => screen.queryByRole('region', { name: 'Note' })

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], shouldAdvanceTime: true }); vi.setSystemTime(new Date('2026-12-30T17:00:00Z')) })
afterAll(() => { vi.useRealTimers() })
afterEach(async () => {
  await act(async () => { go('/elsewhere') })
  await act(async () => { await vi.advanceTimersByTimeAsync(2100) })
  cleanup()
  vi.unstubAllGlobals()
})

describe('a day with one note', () => {
  it('has the note with the words of the boxes under it instead of the boxes, and its checklist', async () => {
    const asked = open(true)
    expect(await screen.findByText('NVDA over 140')).toBeInTheDocument()
    expect(screen.getByText('In a box')).toBeInTheDocument()
    expect(await screen.findByRole('region', { name: 'Checklist' })).toBeInTheDocument()
    expect(boxes()).toBeNull()
    expect(screen.queryByText('Your note for this day')).toBeNull()
    expect(asked.filter((a) => a.includes('/notes/daily'))).toEqual([`GET /api/j2/notes/daily?date=${D}&full=1`])
    expect(asked.every((a) => a.startsWith('GET '))).toBe(true)
  })

  it('shows the note although the trades are still on their way or could not be read', async () => {
    const waits = open(true, {}, () => new Promise(() => {}))
    expect(await screen.findByText('NVDA over 140')).toBeInTheDocument()
    expect(waits.some((a) => a.includes('/calendar/day/'))).toBe(true)
    await act(async () => { go('/elsewhere') })
    cleanup()
    open(true, {}, () => ({ ok: false, status: 500, json: async () => ({}) }))
    expect(await screen.findByText("Couldn't load this day.")).toBeInTheDocument()
    expect(await screen.findByText('NVDA over 140')).toBeInTheDocument()
  })

  it.each([[true], [false]])('a switch turned while the page is open does not change the page: on at the opening: %s', async (on) => {
    open(on)
    await waitFor(() => expect(on ? note() : boxes()).toBeInTheDocument())
    turn(!on)
    await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
    expect(note() !== null).toBe(on)
    expect(boxes() !== null).toBe(!on)
  })

  it('has the attachments only on a day that has some, and the last one that is taken off can be put back', async () => {
    open(true)
    await screen.findByRole('region', { name: 'Checklist' })
    expect(screen.queryByRole('region', { name: 'Attachments' })).toBeNull()
    await act(async () => { go('/elsewhere') })
    cleanup()
    open(true, { attachments: [LINK] })
    const link = await screen.findByRole('link', { name: 'My chart' })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove My chart' })) })
    await waitFor(() => expect(link).not.toBeInTheDocument())
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /undo/i })) })
    expect(await screen.findByRole('link', { name: 'My chart' })).toBeInTheDocument()
  })

  it('CONTROL: with the switch off an empty attachments card is there, as before', async () => {
    open(false)
    expect(await screen.findByRole('region', { name: 'Attachments' })).toBeInTheDocument()
  })

  it('with the switch off, letters that the card left on this device go to the boxes, and the day is read again', async () => {
    localStorage.setItem(`uct.j2.dayWords.m1.${D}`, 'Sold half')
    setCurrentAccountId('m1')
    const asked = open(false)
    const of = (method, end) => asked.filter((a) => a.startsWith(`${method} /api/j2/calendar/day/${D}${end}`)).length
    await waitFor(() => expect([of('POST', '/words'), of('GET', '')]).toEqual([1, 2]))
    expect(localStorage).toHaveLength(0)
    setCurrentAccountId(null)
  })

  it.each(['uctBlockHandle', 'uctBlockMoveMenu'])('the arrow keys do not turn it from the editor\'s own %s, which stands outside the page', async (name) => {
    open(true)
    await screen.findByText('NVDA over 140')
    const part = document.createElement('div')
    part.className = name
    part.append(document.createElement('button'))
    document.body.append(part)
    fireEvent.keyDown(part.firstChild, { key: 'ArrowRight' })
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    expect(screen.getByTestId('address')).toHaveTextContent(`/journal-2-0/calendar/${D}`)
    part.remove()
  })

  it('the arrow keys turn the day while the note is read, and not from inside its open editor', async () => {
    open(true)
    await screen.findByText('NVDA over 140')
    fireEvent.click(screen.getByRole('button', { name: 'Write' }))
    await screen.findByText('A button of the editor')
    await act(async () => { await vi.advanceTimersByTimeAsync(4100) })            // this stand-in never says it is ready: it is shown then
    fireEvent.keyDown(screen.getByRole('button', { name: 'A button of the editor' }), { key: 'ArrowLeft' })
    expect(screen.getByTestId('address')).toHaveTextContent(`/journal-2-0/calendar/${D}`)
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' })
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent('/journal-2-0/calendar/2026-12-20'))
    await screen.findByText('NVDA over 140')
    fireEvent.keyDown(screen.getByRole('button', { name: 'Write' }), { key: 'ArrowRight' })
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent(`/journal-2-0/calendar/${D}`))
  })
})
