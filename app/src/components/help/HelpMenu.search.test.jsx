// The Help menu's newer rows (2026-12-26): "Search help" opens a search in place of the rows, "Your reports" asks
// the host for the member's list in the report panel, and a line at the top says what is known to be wrong.
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetSheetHistory } from '../mobile/useSheetHistory'
import { MQ } from '../../styles/breakpoints'

let mockPaid = true
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' }, isPaid: mockPaid }) }))
vi.mock('../../pages/journal-2-0/components/notebook/onboarding/gettingStartedPref', () => ({ checklistEnabled: () => true }))
vi.mock('./useWhatsNew', () => ({
  default: () => ({ weeks: [], latest: null, unread: false, state: 'ready', markSeen: () => false, retry: () => {} }),
}))
const FAQS = [
  { id: 'chart-blank', topic: 'charts', q: 'My chart is blank or not loading', keywords: 'chart empty frozen', a: 'Reload the page.' },
  { id: 'billing', topic: 'billing', q: 'How do I change my card?', keywords: 'billing payment card', a: 'Open Settings, then Billing.' },
]
vi.mock('./helpAnswers', () => ({
  loadAnswers: () => Promise.resolve(FAQS),
  answersForPath: () => [],
  voteHelpful: () => {},
}))

import HelpMenu from './HelpMenu'

const realMatchMedia = typeof window !== 'undefined' ? window.matchMedia : undefined
function setWindow({ touch = false } = {}) {
  const on = (q) => (q === MQ.touchDown ? touch : q === MQ.desktop ? !touch : false)
  window.matchMedia = (q) => ({
    matches: on(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  })
}

function Where() {
  const l = useLocation()
  return <p data-testid="where">{l.pathname + l.search + l.hash}</p>
}
function Page({ at = '/charts', status = null, onReport = () => {}, onReports, onCloseSpy, hostCloses = true }) {
  const [open, setOpen] = useState(false)
  const [opener, setOpener] = useState(null)
  return (
    <MemoryRouter initialEntries={[at]}>
      <button ref={setOpener} onClick={() => setOpen((o) => !o)}>Opener</button>
      <Where />
      {open && (
        <HelpMenu returnTo={opener} anchored status={status}
          onReport={(kind, words) => { onReport(kind, words); if (hostCloses) setOpen(false) }}
          onReports={onReports ? () => { onReports(); if (hostCloses) setOpen(false) } : undefined}
          onClose={() => { onCloseSpy?.(); setOpen(false) }} />
      )}
    </MemoryRouter>
  )
}
function openMenu(props) {
  const view = render(<Page {...props} />)
  const opener = screen.getByRole('button', { name: 'Opener' })
  opener.focus()
  fireEvent.click(opener)
  return { ...view, opener }
}
const menu = () => screen.getByRole('menu', { name: 'Help' })
const row = (name) => screen.getByRole('menuitem', { name })
const where = () => screen.getByTestId('where').textContent
const focused = () => document.activeElement?.getAttribute('data-help-item')
const search = () => screen.findByRole('searchbox', { name: 'Search the help answers' })

beforeEach(() => { mockPaid = true; __resetSheetHistory(); setWindow() })
afterEach(() => { cleanup(); window.matchMedia = realMatchMedia; document.body.style.overflow = '' })

describe('"Search help"', () => {
  it('opens the search in place of the rows: the menu stays open and the page does not change', async () => {
    const onCloseSpy = vi.fn()
    openMenu({ onCloseSpy })
    fireEvent.click(row('Search help'))
    const box = await search()
    expect(screen.getByRole('dialog', { name: 'Search help' })).toBeTruthy()
    expect(screen.queryByRole('menu')).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(box))
    expect(where()).toBe('/charts')
    expect(onCloseSpy).not.toHaveBeenCalled()
  })

  it('finds the Support page’s answers as the member types', async () => {
    openMenu()
    fireEvent.click(row('Search help'))
    fireEvent.change(await search(), { target: { value: 'billing' } })
    expect(await screen.findByRole('button', { name: 'How do I change my card?' })).toBeTruthy()
  })

  it('Escape goes back to the rows, with focus on the row that opened it; a second Escape closes the menu', async () => {
    const { opener } = openMenu()
    fireEvent.click(row('Search help'))
    const box = await search()
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(menu()).toBeTruthy()
    expect(focused()).toBe('search')
    fireEvent.keyDown(row('Search help'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('the back button does the same', async () => {
    openMenu()
    fireEvent.click(row('Search help'))
    await search()
    fireEvent.click(screen.getByRole('button', { name: 'Back to Help' }))
    expect(focused()).toBe('search')
  })

  it('"Ask a question" hands the host a question holding what was typed, once', async () => {
    const onReport = vi.fn()
    openMenu({ onReport, hostCloses: false })
    fireEvent.click(row('Search help'))
    fireEvent.change(await search(), { target: { value: 'how do I export trades' } })
    const ask = screen.getByRole('button', { name: 'Ask a question' })
    fireEvent.click(ask)
    fireEvent.click(ask)
    expect(onReport).toHaveBeenCalledTimes(1)
    expect(onReport).toHaveBeenCalledWith('question', 'how do I export trades')
  })

  it('"See every answer on the Support page" goes there and closes the menu', async () => {
    openMenu()
    fireEvent.click(row('Search help'))
    await search()
    fireEvent.click(await screen.findByRole('link', { name: 'See every answer on the Support page' }))
    expect(where()).toBe('/support#help-search')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('1024 and narrower: the search is in the same bottom sheet, named for it', async () => {
    setWindow({ touch: true })
    openMenu()
    fireEvent.click(row('Search help'))
    await search()
    expect(screen.getByRole('dialog', { name: 'Search help' }).hasAttribute('data-sheet-panel')).toBe(true)
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy()
  })

  it('a member without a plan has no "Search help" row', () => {
    mockPaid = false
    openMenu()
    expect(screen.queryByRole('menuitem', { name: 'Search help' })).toBeNull()
  })
})

describe('"Your reports"', () => {
  it('asks the host for the member’s list in the report panel: the menu neither closes itself nor leaves the page', () => {
    const onReports = vi.fn()
    const onCloseSpy = vi.fn()
    openMenu({ onReports, onCloseSpy, hostCloses: false })
    fireEvent.click(row('Your reports'))
    expect(onReports).toHaveBeenCalledTimes(1)
    expect(onCloseSpy).not.toHaveBeenCalled()
    expect(where()).toBe('/charts')
    // one press is one ask
    fireEvent.click(row('Your reports'))
    expect(onReports).toHaveBeenCalledTimes(1)
  })

  it('on the Support page itself the list is already the page: the row goes there', () => {
    const onReports = vi.fn()
    openMenu({ at: '/support', onReports })
    fireEvent.click(row('Your reports'))
    expect(onReports).not.toHaveBeenCalled()
    expect(where()).toBe('/support')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('with a host that cannot show the list, the row goes to the Support page', () => {
    openMenu()
    fireEvent.click(row('Your reports'))
    expect(where()).toBe('/support')
  })
})

describe('what is known to be wrong', () => {
  const status = { notice: { text: 'Charts are slow right now. We are on it.' } }

  it('is the first line of the menu, and says what it is to a screen reader', () => {
    openMenu({ status })
    const first = menu().querySelector('[role="menuitem"]')
    expect(first.hasAttribute('data-help-known')).toBe(true)
    expect(first).toHaveAccessibleName('Known problem: Charts are slow right now. We are on it.')
  })

  it('opening the menu still puts focus on the first thing to do, not on that line', () => {
    openMenu({ status })
    expect(focused()).toBe('problem')
  })

  it('the arrow keys reach it, and pressing it goes to the Support page’s status', () => {
    openMenu({ status })
    fireEvent.keyDown(row('Report a problem'), { key: 'ArrowUp' })
    expect(focused()).toBe('known')
    fireEvent.click(document.activeElement)
    expect(where()).toBe('/support')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('a part of the service that is not working is said the same way', () => {
    openMenu({ status: { components: [{ name: 'Alerts', status: 'down', detail: 'Not sending' }] } })
    expect(menu().querySelector('[data-help-known]')).toHaveAccessibleName('Known problem: Alerts: Not sending')
  })

  it('with nothing known there is no such line', () => {
    openMenu({ status: { components: [{ name: 'Charts', status: 'operational' }] } })
    expect(menu().querySelector('[data-help-known]')).toBeNull()
    expect(menu().querySelector('[role="menuitem"]').getAttribute('data-help-item')).toBe('problem')
  })
})
