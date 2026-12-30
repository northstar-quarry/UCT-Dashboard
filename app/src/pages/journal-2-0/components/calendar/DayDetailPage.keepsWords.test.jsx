// The words a member types on a day are never lost and never land anywhere else. All of these were seen to happen
// (2026-12-25): a failed save emptied the box, a page left open put its old copy over another device's newer words,
// leaving inside the autosave wait dropped the last words, and words typed for one day showed on the next.
// The hooks and the boxes are REAL here; only the network is not.
import { useEffect } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'
import { SWRConfig } from 'swr'
vi.mock('../../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'a1', account: { balanceSource: 'manual' } }) }))
vi.mock('../../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {} }), parsePref: (raw, fallback) => raw ?? fallback }))
vi.mock('./MiniMonthNav', () => ({ default: () => null }))
vi.mock('../TradeDrawer', () => ({ default: () => null }))
vi.mock('../../hooks/useJ2OptionMarks', () => ({ default: () => ({ marks: null }) }))
import DayDetailPage from './DayDetailPage'
const EMPTY = { notes: '', prepNotes: '', midDayNotes: '', recapNotes: '', attachments: [], rules: [] }
const METRICS = { basis: 'closed', netPnlDollar: 0, pnlPercent: 0, rSum: 0, tradeCount: 0, winners: 0, losers: 0, winRate: null }
let server, putOk, writes, go, gate
function Nav() { const n = useNavigate(); useEffect(() => { go = n }); return null }
function open(days) {
  server = days; putOk = true; writes = []; gate = null
  globalThis.fetch = vi.fn(async (url, init) => {
    const day = String(url).match(/calendar\/day\/(\d{4}-\d\d-\d\d)/)?.[1]
    if (init?.method === 'PUT') {
      const body = JSON.parse(init.body); writes.push({ day, body })
      if (gate) await gate
      if (!putOk) return { ok: false, status: 500, json: async () => ({}) }
      server[day] = { ...server[day], ...body }
      return { ok: true, json: async () => server[day] }
    }
    return { ok: true, json: async () => (day ? { metrics: METRICS, trades: [], strategies: { closed: [], expiring: [] }, notes: server[day] } : {}) }
  })
  return render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><MemoryRouter initialEntries={['/journal-2-0/calendar/2026-12-21']}><Nav />
    <Routes><Route path="/journal-2-0/calendar/:date" element={<DayDetailPage />} /><Route path="/away" element={<p>away</p>} /></Routes></MemoryRouter></SWRConfig>)
}
const box = async (name) => { const h = await screen.findByRole('button', { name: new RegExp(name) }); if (h.getAttribute('aria-expanded') !== 'true') fireEvent.click(h); return screen.findByRole('textbox', { name }) }
afterEach(() => { cleanup(); vi.restoreAllMocks() })
describe('the words a member typed on a day', () => {
  it('A: a save that fails leaves them in the box', async () => {
    open({ '2026-12-21': { ...EMPTY } }); const b = await box('Pre-market prep'); putOk = false
    fireEvent.change(b, { target: { value: 'my plan' } }); await act(async () => { fireEvent.blur(b) })
    await waitFor(() => expect(writes).toHaveLength(1)); await act(async () => { await new Promise((r) => setTimeout(r, 60)) })
    const after = await box('Pre-market prep')
    expect(after.value).toBe('my plan')
    expect(document.body.textContent.match(/Couldn’t save this note/g)).toHaveLength(1)      // said on that box alone
    putOk = true                                                                 // and the next blur saves them
    await act(async () => { fireEvent.blur(after) })
    await waitFor(() => expect(server['2026-12-21'].prepNotes).toBe('my plan'))
    expect(document.body.textContent).not.toMatch(/Couldn’t save/)
  })
  it('A2: Try again under the box saves them too', async () => {
    open({ '2026-12-21': { ...EMPTY } }); const b = await box('Pre-market prep'); putOk = false
    fireEvent.change(b, { target: { value: 'my plan' } }); await act(async () => { fireEvent.blur(b) })
    const again = await screen.findByRole('button', { name: 'Try again' }); putOk = true
    await act(async () => { fireEvent.click(again) })
    await waitFor(() => expect(server['2026-12-21'].prepNotes).toBe('my plan'))
  })
  it('A3: a closed fold still says its words are not saved', async () => {
    open({ '2026-12-21': { ...EMPTY } }); const b = await box('Pre-market prep'); putOk = false
    fireEvent.change(b, { target: { value: 'my plan' } }); await act(async () => { fireEvent.blur(b) })
    await screen.findByRole('button', { name: 'Try again' })
    const head = screen.getByRole('button', { name: /Pre-market prep/ })
    expect(head.textContent).toBe('Pre-market prep')
    fireEvent.click(head)
    expect(head.textContent).toBe('Pre-market prepmy planNot saved')
  })
  it('B: another device wrote the prep since; a recap typed here does not put the old prep back', async () => {
    open({ '2026-12-21': { ...EMPTY, prepNotes: 'old' } }); const b = await box('Post-market recap')
    server['2026-12-21'].prepNotes = 'newer, from the phone'
    fireEvent.change(b, { target: { value: 'went well' } }); await act(async () => { fireEvent.blur(b) })
    await waitFor(() => expect(server['2026-12-21'].recapNotes).toBe('went well'))
    expect(server['2026-12-21'].prepNotes).toBe('newer, from the phone')
    expect(writes.map((w) => w.body)).toEqual([{ recapNotes: 'went well' }])
  })
  it('C: leaving within the autosave wait, with no blur, still saves them to that day', async () => {
    open({ '2026-12-21': { ...EMPTY } }); const b = await box('Pre-market prep')
    fireEvent.change(b, { target: { value: 'quick words' } }); await act(async () => { go('/away') })
    await act(async () => { await new Promise((r) => setTimeout(r, 60)) })
    expect(server['2026-12-21'].prepNotes).toBe('quick words')
    expect(writes).toHaveLength(1)
  })
  it('C2: the app going to the background saves them too; CONTROL nothing typed, nothing sent', async () => {
    open({ '2026-12-21': { ...EMPTY } }); const b = await box('Pre-market prep')
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(writes).toEqual([])
    fireEvent.change(b, { target: { value: 'on the phone' } })
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await new Promise((r) => setTimeout(r, 60)) })
    expect(server['2026-12-21'].prepNotes).toBe('on the phone')      // at once: waiting longer would meet the autosave
  })
  it('D: moving between two read blank days carries nothing across', async () => {
    open({ '2026-12-21': { ...EMPTY }, '2026-12-22': { ...EMPTY } }); await box('Pre-market prep')
    await act(async () => { go('/journal-2-0/calendar/2026-12-22') }); await box('Pre-market prep')
    await act(async () => { go('/journal-2-0/calendar/2026-12-21') }); const b = await box('Pre-market prep')
    fireEvent.change(b, { target: { value: 'for the 21st' } }); await act(async () => { go('/journal-2-0/calendar/2026-12-22') })
    expect((await box('Pre-market prep')).value).toBe('')
    await act(async () => { await new Promise((r) => setTimeout(r, 1700)) })
    expect(server['2026-12-22'].prepNotes).toBe(''); expect(server['2026-12-21'].prepNotes).toBe('for the 21st')
  })
  it('E: words typed while a save is on its way stay, and are saved after it', async () => {
    open({ '2026-12-21': { ...EMPTY } }); const b = await box('Pre-market prep')
    let release; gate = new Promise((r) => { release = r })
    fireEvent.change(b, { target: { value: 'one' } }); await act(async () => { fireEvent.blur(b) })
    await waitFor(() => expect(writes).toHaveLength(1))
    fireEvent.change(b, { target: { value: 'one two' } }); await act(async () => { fireEvent.blur(b) })
    expect(writes).toHaveLength(1)                                               // the second waits for the first
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 60)) })
    expect(b.value).toBe('one two'); expect(server['2026-12-21'].prepNotes).toBe('one two')
    expect(writes.map((w) => w.body.prepNotes)).toEqual(['one', 'one two'])
  })
  it('F: a save that lands while the member types on says "unsaved", never "saved"; leaving mid-save sends nothing twice', async () => {
    open({ '2026-12-21': { ...EMPTY } }); const b = await box('Pre-market prep')
    let release; gate = new Promise((r) => { release = r })
    fireEvent.change(b, { target: { value: 'one' } }); await act(async () => { fireEvent.blur(b) })
    fireEvent.change(b, { target: { value: 'one two' } })
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 60)) })
    expect(screen.getByText('Unsaved')).toBeInTheDocument()
    expect(screen.queryByText('Saved')).toBeNull()
    await act(async () => { fireEvent.blur(b); go('/away') })
    await act(async () => { await new Promise((r) => setTimeout(r, 60)) })
    expect(writes.map((w) => w.body.prepNotes)).toEqual(['one', 'one two'])
  })
})
