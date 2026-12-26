// The panel's two pages (2026-12-26): the form, and the member's own conversations. "Your reports" opens the list
// here, over the page the member is on; a conversation opens in place of the list; and there is always a way back.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetSheetHistory } from '../mobile/useSheetHistory'
import { setPlaceDetail } from '../../lib/places'
import { resetTrail } from '../../lib/reportTrail'
import ReportPanel from './ReportPanel'
import { keepReceipt, resetDrafts, unseenReceipt } from './reportDraft'
import { flip, narrow, restoreWindow, wide } from './testing/reportWindow'
import { supportServer } from './testing/supportServer'

const T1 = () => ({
  id: 't1', kind: 'problem', public_no: 1042, subject: 'Chart is blank', status: 'open', status_word: 'We replied',
  unread: 1, created_at: '2026-12-25 10:00:00', updated_at: '2026-12-25 11:00:00',
})
const THREAD1 = () => ({
  ticket: T1(),
  messages: [
    { id: 'm1', sender_role: 'member', message: 'It froze.', created_at: '2026-12-25 10:00:00' },
    { id: 'm2', sender_role: 'admin', message: 'Try it now.', created_at: '2026-12-25 11:00:00' },
  ],
})
const row = (id) => document.querySelector(`[data-ticket="${id}"]`)
const dialog = () => screen.getByRole('dialog')
const back = () => screen.queryByRole('button', { name: 'Back to your reports' })
const listShown = () => waitFor(() => expect(row('t1')).toBeTruthy())

beforeEach(() => {
  __resetSheetHistory()
  resetDrafts()
  resetTrail()
  setPlaceDetail(null)
  localStorage.clear()
  wide()
  window.history.pushState({}, '', '/charts')
})
afterEach(() => {
  cleanup()
  restoreWindow()
  window.history.pushState({}, '', '/')
  vi.restoreAllMocks()
})

describe('opened on the member’s reports', () => {
  it('shows the list in a card of a set height, named "Your reports", with no form and no way back', async () => {
    supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<ReportPanel view="reports" onClose={() => {}} />)
    await listShown()
    expect(dialog()).toHaveAccessibleName('Your reports')
    expect(dialog().hasAttribute('data-tall')).toBe(true)
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('radiogroup')).toBeNull()
    expect(back()).toBeNull()
    expect(within(row('t1')).getByText('New reply')).toBeTruthy()
  })

  it('focus is in the panel from the moment it opens, while the list’s code is still loading', () => {
    supportServer({ tickets: [T1()] })
    render(<ReportPanel view="reports" onClose={() => {}} />)
    expect(dialog().contains(document.activeElement)).toBe(true)
  })

  it('a conversation opens in place: the panel takes its name, and Back returns to the list', async () => {
    supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<ReportPanel view="reports" onClose={() => {}} />)
    await listShown()
    fireEvent.click(row('t1'))
    await screen.findByRole('list', { name: 'Messages' })
    expect(dialog()).toHaveAccessibleName('Report 1042')
    expect(dialog().hasAttribute('data-tall')).toBe(true)
    fireEvent.click(back())
    await listShown()
    expect(dialog()).toHaveAccessibleName('Your reports')
    expect(back()).toBeNull()
    expect(document.activeElement).toBe(row('t1'))
  })

  it('"Report a problem" at the foot is the form, with a way back to the list', async () => {
    supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<ReportPanel view="reports" onClose={() => {}} />)
    await listShown()
    fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }))
    expect(dialog()).toHaveAccessibleName('Report a problem')
    expect(dialog().hasAttribute('data-tall')).toBe(false)
    expect(screen.getByRole('textbox')).toBeTruthy()
    fireEvent.click(back())
    await listShown()
    expect(dialog()).toHaveAccessibleName('Your reports')
  })

  it('"Report a problem" from the list is an empty form, also while an earlier report’s receipt is kept for later', async () => {
    // a receipt is kept for the next panel when its picture was still uploading as the last one closed
    const kept = { kind: 'idea', no: 1050, words: 'A weekly line' }
    keepReceipt(kept)
    supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    const first = render(<ReportPanel view="reports" onClose={() => {}} />)
    await listShown()
    fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }))
    expect(dialog()).toHaveAccessibleName('Report a problem')
    expect(screen.getByRole('textbox').value).toBe('')
    expect(document.querySelector('[data-report-receipt]')).toBeNull()
    expect(unseenReceipt()).toBe(kept)                     // still kept: the next panel opened by itself shows it
    first.unmount()
    render(<ReportPanel onClose={() => {}} />)
    expect(document.querySelector('[data-report-receipt]')).toBeTruthy()
    expect(unseenReceipt()).toBeNull()
  })

  it('"Open the Support page" goes there through the app and closes the panel', async () => {
    supportServer({ tickets: [] })
    const onNavigate = vi.fn()
    const onClose = vi.fn()
    render(<ReportPanel view="reports" onNavigate={onNavigate} onClose={onClose} />)
    fireEvent.click(await screen.findByRole('link', { name: 'Open the Support page' }))
    expect(onNavigate).toHaveBeenCalledWith('/support')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('what is known to be wrong is said above the list', async () => {
    supportServer({ tickets: [] })
    render(<ReportPanel view="reports" status={{ notice: { text: 'Alerts are delayed. We are on it.' } }} onClose={() => {}} />)
    await waitFor(() => expect(document.querySelector('[data-report-known]')?.textContent).toBe('Alerts are delayed. We are on it.'))
  })

  it('the error screen has no list: it opens on the form whatever it was asked for', () => {
    supportServer({ tickets: [T1()] })
    render(<ReportPanel view="reports" standalone onClose={() => {}} />)
    expect(dialog()).toHaveAccessibleName('Report a problem')
    expect(screen.getByRole('textbox')).toBeTruthy()
  })
})

describe('from the form', () => {
  it('a form opened by itself has no way back: there is no list behind it', () => {
    supportServer({ tickets: [] })
    render(<ReportPanel onClose={() => {}} />)
    expect(back()).toBeNull()
  })

  it('what is known to be wrong is said above the box, in the card and in the sheet', () => {
    supportServer({ tickets: [] })
    const status = { components: [{ name: 'Charts', status: 'degraded', detail: 'Prices are delayed' }] }
    const first = render(<ReportPanel status={status} onClose={() => {}} />)
    expect(document.querySelector('[data-report-known]').textContent).toBe('Charts: Prices are delayed')
    // it is there before the box takes focus, so it is read as the box's description (a line that arrives with its
    // words is not announced by itself)
    expect(screen.getByRole('textbox')).toHaveAccessibleDescription('Charts: Prices are delayed')
    first.unmount()
    narrow()
    render(<ReportPanel status={status} onClose={() => {}} />)
    expect(document.querySelector('[data-report-known]').textContent).toBe('Charts: Prices are delayed')
  })

  it('with nothing known, no line', () => {
    supportServer({ tickets: [] })
    render(<ReportPanel status={{ components: [{ name: 'Charts', status: 'operational' }] }} onClose={() => {}} />)
    expect(document.querySelector('[data-report-known]')).toBeNull()
    expect(screen.getByRole('textbox').hasAttribute('aria-describedby')).toBe(false)
  })
})

describe('in the sheet, and across 1024 px', () => {
  it('1024 and narrower: the same list in the bottom sheet, named the same, with the same way back', async () => {
    narrow()
    supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<ReportPanel view="reports" onClose={() => {}} />)
    await listShown()
    expect(dialog().hasAttribute('data-sheet-panel')).toBe(true)
    expect(dialog()).toHaveAccessibleName('Your reports')
    fireEvent.click(row('t1'))
    await screen.findByRole('list', { name: 'Messages' })
    expect(dialog()).toHaveAccessibleName('Report 1042')
    fireEvent.click(back())
    await listShown()
  })

  it('a conversation that is open stays open, with the reply being written, when the window crosses 1024 px', async () => {
    const s = supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<ReportPanel view="reports" onClose={() => {}} />)
    await listShown()
    fireEvent.click(row('t1'))
    await screen.findByRole('list', { name: 'Messages' })
    const box = screen.getByRole('textbox', { name: 'Your reply' })
    fireEvent.change(box, { target: { value: 'Half a reply' } })
    const reads = () => s.calls.filter((c) => c.method === 'GET' && c.url === '/api/auth/tickets/t1').length
    const before = reads()

    flip({ touch: true })
    expect(dialog().hasAttribute('data-sheet-panel')).toBe(true)
    expect(dialog()).toHaveAccessibleName('Report 1042')
    expect(screen.getByRole('textbox', { name: 'Your reply' })).toBe(box)
    expect(box.value).toBe('Half a reply')
    flip({ touch: false })
    expect(dialog().hasAttribute('data-report-card')).toBe(true)
    expect(screen.getByRole('textbox', { name: 'Your reply' })).toBe(box)
    expect(reads()).toBe(before)                          // nothing was mounted again, so nothing was read again
  })
})
