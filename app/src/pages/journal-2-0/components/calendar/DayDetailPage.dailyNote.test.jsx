// A member writes about a day in two places: the boxes of the day's page, and the Notebook's note for that day. Until 2026-12-31 the page
// did not say that the other one was there. The hooks and the boxes are REAL here; only the network is not.
import { useEffect } from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'
import { SWRConfig } from 'swr'
vi.mock('../../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'a1', account: { balanceSource: 'manual' } }) }))
vi.mock('../../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {} }), parsePref: (raw, fallback) => raw ?? fallback }))
vi.mock('./MiniMonthNav', () => ({ default: () => null }))
vi.mock('../TradeDrawer', () => ({ default: () => null }))
vi.mock('../../hooks/useJ2OptionMarks', () => ({ default: () => ({ marks: null }) }))
import DayDetailPage from './DayDetailPage'

const DAY = {
  metrics: { basis: 'closed', netPnlDollar: 0, pnlPercent: 0, rSum: 0, tradeCount: 0, winners: 0, losers: 0, winRate: null },
  trades: [], strategies: { closed: [], expiring: [] }, notes: { notes: '', prepNotes: '', midDayNotes: '', recapNotes: '', attachments: [], rules: [] },
}
const line = (text, kind = 'text') => ({ text, kind })
let go
function Nav() { const n = useNavigate(); useEffect(() => { go = n }); return null }
/** @param notes - the Notebook's note by day; a number is the status of a read that failed */
function open(notes) {
  const asked = []
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    const day = String(url).match(/^\/api\/j2\/notes\/daily\?date=(.*)$/)?.[1]
    if (!day) return { ok: true, json: async () => (String(url).includes('/calendar/day/') ? DAY : {}) }
    asked.push(`${init?.method ?? 'GET'} ${day}`)
    const note = notes[day] ?? null
    return typeof note === 'number' ? { ok: false, status: note } : { ok: true, json: async () => ({ note }) }
  }))
  render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><MemoryRouter initialEntries={['/journal-2-0/calendar/2026-12-21']}><Nav />
    <Routes><Route path="/journal-2-0/calendar/:date" element={<DayDetailPage />} /></Routes></MemoryRouter></SWRConfig>)
  return asked
}
const row = () => screen.queryByRole('link', { name: /^Your note for this day/ })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('the Notebook\'s note for the day', () => {
  it('is one line over the boxes that opens it, read without making one; another day has its own', async () => {
    const asked = open({ '2026-12-21': { id: 'n 1', title: '2026-12-21 · Monday', lines: [line('Today\'s plan', 'heading'), line('NVDA over 140', 'task')] } })
    await waitFor(() => expect(row()).toBeInTheDocument())
    expect(row()).toHaveAccessibleName('Your note for this day NVDA over 140')
    expect(row()).toHaveAttribute('href', '/journal?j2tab=notebook&note=n%201')
    expect(row().compareDocumentPosition(screen.getByRole('button', { name: 'Pre-market prep' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await act(async () => { go('/journal-2-0/calendar/2026-12-22') })
    await waitFor(() => expect(asked).toEqual(['GET 2026-12-21', 'GET 2026-12-22']))
    expect(await screen.findByRole('button', { name: 'Pre-market prep' })).toBeInTheDocument()
    expect(row()).toBeNull()
  })

  it.each([
    ['the name the member gave it', { title: 'CPI day', lines: [line('Wait for the number')] }, 'Your note for this day CPI day'],
    ['its only heading', { title: '2026-12-21 · Monday', lines: [line('Watchlist', 'heading')] }, 'Your note for this day Watchlist'],
    ['nothing more while it is empty', { title: '2026-12-21 · Monday', lines: [] }, 'Your note for this day'],
  ])('is said by %s', async (_what, note, name) => {
    open({ '2026-12-21': { id: 'n1', ...note } })
    await waitFor(() => expect(row()).toBeInTheDocument())
    expect(row()).toHaveAccessibleName(name)
  })

  it.each([['there is none', null], ['it could not be read', 500]])('no line when %s, and the boxes are there', async (_why, note) => {
    const asked = open({ '2026-12-21': note })
    expect(await screen.findByRole('button', { name: 'Pre-market prep' })).toBeInTheDocument()
    await waitFor(() => expect(asked).toHaveLength(1))
    expect(row()).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
