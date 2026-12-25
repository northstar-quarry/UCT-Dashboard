// A day that was not read (still loading, or the read failed) offers nothing to write in.
//
// ⛔⛔ Every box on this page saves ALL SIX day fields (useJ2DayNotesMutation). Drawn before the read, or after a failed
// one, they held blanks: one word typed in Notes sent `prepNotes: ''`, `attachments: []` and `rules: []`, and the server
// wrote those over what the member had saved. The hooks and the writing boxes are REAL here; only the network is not.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { SWRConfig } from 'swr'

vi.mock('../../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'a1', account: { balanceSource: 'manual' } }) }))
vi.mock('../../../../hooks/usePreferences', () => ({
  default: () => ({ prefs: {}, setPref: () => {} }), parsePref: (raw, fallback) => raw ?? fallback,
}))
vi.mock('./MiniMonthNav', () => ({ default: () => null }))
vi.mock('../TradeDrawer', () => ({ default: () => null }))
vi.mock('../../hooks/useJ2OptionMarks', () => ({ default: () => ({ marks: null }) }))

import DayDetailPage from './DayDetailPage'

const SAVED = {
  metrics: { basis: 'closed', netPnlDollar: 0, pnlPercent: 0, rSum: 0, tradeCount: 0, winners: 0, losers: 0, winRate: null },
  trades: [], strategies: { closed: [], expiring: [] },
  notes: { notes: 'kept', prepNotes: 'my plan', midDayNotes: '', recapNotes: 'my recap', attachments: [], rules: [{ id: 'r1', label: 'Wait', checked: true }] },
}
let answer
let writes
function open() {
  writes = []
  globalThis.fetch = vi.fn((url, init) => {
    if (init?.method && init.method !== 'GET') { writes.push(JSON.parse(init.body)); return Promise.resolve({ ok: true, json: async () => SAVED.notes }) }
    return String(url).includes('/calendar/day/') ? answer() : Promise.resolve({ ok: true, json: async () => ({}) })
  })
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <MemoryRouter initialEntries={['/journal-2-0/calendar/2026-12-21']}>
        <Routes><Route path="/journal-2-0/calendar/:date" element={<DayDetailPage />} /></Routes>
      </MemoryRouter>
    </SWRConfig>,
  )
}
const good = () => Promise.resolve({ ok: true, json: async () => SAVED })
const bad = () => Promise.resolve({ ok: false, status: 500, json: async () => ({}) })
const boxes = () => screen.queryAllByRole('textbox')
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('a day that was not read', () => {
  it('failed: says so in words, claims no empty day and offers no box; Try again brings the saved day back', async () => {
    answer = bad
    open()
    expect(await screen.findByText("Couldn't load this day.")).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/500/)
    expect(boxes()).toHaveLength(0)
    expect(document.body.textContent).not.toMatch(/no (closed )?trades/i)
    answer = good
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })) })
    expect(await screen.findByDisplayValue('my plan')).toBeInTheDocument()
    expect(screen.queryByText("Couldn't load this day.")).toBeNull()
    expect(writes).toEqual([])
  })

  it('still loading: no box yet, and it says it is loading', async () => {
    answer = () => new Promise(() => {})
    open()
    expect(await screen.findByRole('status', { name: "Loading this day's notes" })).toBeInTheDocument()
    expect(boxes()).toHaveLength(0)
  })

  it('CONTROL read: the boxes are there, and a save carries what was saved', async () => {
    answer = good
    open()
    const box = await screen.findByDisplayValue('kept')
    fireEvent.change(box, { target: { value: 'kept and more' } })
    await act(async () => { fireEvent.blur(box) })
    await waitFor(() => expect(writes).toHaveLength(1))
    expect(writes[0]).toMatchObject({ notes: 'kept and more', prepNotes: 'my plan', recapNotes: 'my recap' })
    expect(writes[0].rules).toHaveLength(1)
  })
})
