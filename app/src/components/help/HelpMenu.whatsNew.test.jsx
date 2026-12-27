// "What's new" inside the Help menu (Release 6 spec B6): the row, its dot, the list that takes the rows' place, the way
// back, and the window crossing 1024 with the list open. What the hook answers is set per test (useWhatsNew.test.jsx
// covers the real hook; HelpMenu.whatsNewSeen.test.jsx the real write).
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetSheetHistory } from '../mobile/useSheetHistory'
import { MQ } from '../../styles/breakpoints'

let mockPaid = true
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' }, isPaid: mockPaid }) }))
vi.mock('../../pages/journal-2-0/components/notebook/onboarding/gettingStartedPref', () => ({ checklistEnabled: () => true }))
let mockNews = null
vi.mock('./useWhatsNew', () => ({ default: () => mockNews }))

import HelpMenu from './HelpMenu'
import { HELP_MENU_EVENT, MENU_GUTTER, MENU_WIDTH, VIEW_WIDTH } from './helpMenuRows'

const Y = new Date().getFullYear()
const WEEKS = [
  {
    week: Y + '-12-21', label: 'Week of December 21',
    groups: [
      { key: 'new', label: 'New', items: [{ line: 'Send a report from Discord with /report.', credit: false }] },
      { key: 'improved', label: 'Improved', items: [{ line: 'Charts open faster on a phone.', credit: true }] },
      { key: 'fixed', label: 'Fixed', items: [{ line: 'The earnings date no longer shows a day early.', credit: true }] },
    ],
  },
  { week: Y + '-12-14', label: 'Week of December 14', groups: [{ key: 'fixed', label: 'Fixed', items: [{ line: 'The watchlist keeps its order.', credit: false }] }] },
]
const news = (o) => ({ weeks: WEEKS, latest: WEEKS[0].week, unread: false, state: 'ready', markSeen: vi.fn(() => true), retry: vi.fn(), ...o })

// A window whose width can change while the menu is open: the app's media queries hear it, as in a browser.
const realMatchMedia = typeof window !== 'undefined' ? window.matchMedia : undefined
let touchNow = false
let phoneNow = false
const heard = new Map()
const answer = (q) => {
  if (q === MQ.touchDown) return touchNow
  if (q === MQ.desktop) return !touchNow
  if (q === '(pointer: coarse) and (max-width: 640px)') return phoneNow
  return false
}
function installWindow() {
  heard.clear()
  window.matchMedia = (q) => ({
    get matches() { return answer(q) },
    media: q,
    addEventListener(type, fn) { if (type === 'change') { if (!heard.has(q)) heard.set(q, new Set()); heard.get(q).add(fn) } },
    removeEventListener(type, fn) { heard.get(q)?.delete(fn) },
    addListener() {}, removeListener() {},
  })
}
/** The window becomes narrow (1024 or less) or wide, and every listener is told. */
function resize({ touch, phone = false }) {
  touchNow = touch
  phoneNow = phone
  act(() => { for (const [q, fns] of heard) for (const fn of [...fns]) fn({ matches: answer(q), media: q }) })
}

beforeEach(() => {
  mockPaid = true
  mockNews = news()
  touchNow = false
  phoneNow = false
  __resetSheetHistory()
  installWindow()
})
afterEach(() => {
  cleanup()
  window.matchMedia = realMatchMedia
  document.body.style.overflow = ''
})

function Where() {
  const l = useLocation()
  return <p data-testid="where">{l.pathname + l.search + l.hash}</p>
}
function Page({ onReport = () => {}, onCloseSpy, rect, hostCloses = true, unread = 0 }) {
  const [open, setOpen] = useState(false)
  const [opener, setOpener] = useState(null)
  const keep = (el) => {
    if (el && rect) el.getBoundingClientRect = () => rect
    setOpener(el)
  }
  return (
    <MemoryRouter initialEntries={['/charts']}>
      <button ref={keep} onClick={() => setOpen((o) => !o)}>Opener</button>
      <button>Something on the page</button>
      <Where />
      {open && (
        <HelpMenu returnTo={opener} anchored unread={unread}
          onReport={(kind) => { onReport(kind); if (hostCloses) setOpen(false) }}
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
const newsRow = () => document.querySelector('[data-help-item="whats-new"]')
const title = () => screen.findByRole('heading', { level: 2, name: 'What’s new' })
const box = () => document.querySelector('[data-help-view="whats-new"]')
const press = (key, opts) => fireEvent.keyDown(document.activeElement, { key, ...opts })
/** Press the row and wait for the list (its code arrives on the first press). */
async function openList(props) {
  const opened = openMenu(props)
  fireEvent.click(newsRow())
  const heading = await title()
  return { ...opened, heading }
}

describe('the row', () => {
  it.each([['with a plan', true], ['without a plan', false]])('is the last row for a member %s, wider than 1024 and in the sheet', (_words, paid) => {
    mockPaid = paid
    for (const touch of [false, true]) {
      touchNow = touch
      openMenu()
      const rows = [...menu().querySelectorAll('[data-help-item]')]
      expect(rows.at(-1)).toBe(newsRow())
      expect(rows.at(-2).getAttribute('data-help-item')).toBe('reports')
      expect(newsRow().getAttribute('role')).toBe('menuitem')
      expect(newsRow().textContent).toBe('What’s new')
      expect(newsRow().querySelector('svg')).toBeNull()              // words only: no icon in an action menu
      cleanup()
    }
  })

  it('carries a gold dot and says "new since you last looked" while a published week has not been opened', () => {
    mockNews = news({ unread: true })
    openMenu()
    expect(newsRow()).toHaveAccessibleName('What’s new, new since you last looked')
    const dot = newsRow().querySelector('[data-help-new]')
    expect(dot).toBeTruthy()
    expect(dot.getAttribute('aria-hidden')).toBe('true')
    expect(newsRow().textContent).toBe('What’s new')                  // the dot adds no words
  })

  it('carries no dot when there is nothing new', () => {
    openMenu()
    expect(newsRow()).toHaveAccessibleName('What’s new')
    expect(newsRow().querySelector('[data-help-new]')).toBeNull()
  })

  it('opening the menu stores nothing as opened: the dot waits for the list', () => {
    mockNews = news({ unread: true })
    openMenu()
    expect(mockNews.markSeen).not.toHaveBeenCalled()
  })
})

describe('wider than 1024: the list takes the rows\' place in the popover', () => {
  it('pressing the row keeps the menu open and shows the list, with focus on its title', async () => {
    const onCloseSpy = vi.fn()
    const onReport = vi.fn()
    const said = []
    const on = (e) => said.push(e.detail.open)
    window.addEventListener(HELP_MENU_EVENT, on)
    try {
      const { heading } = await openList({ onCloseSpy, onReport })
      expect(onCloseSpy).not.toHaveBeenCalled()
      expect(onReport).not.toHaveBeenCalled()
      expect(screen.getByTestId('where').textContent).toBe('/charts')     // it does not leave the page
      expect(screen.queryByRole('menu')).toBeNull()                        // the rows have given way
      const dialog = screen.getByRole('dialog', { name: 'What’s new' })
      expect(dialog).toBe(box())
      expect(dialog.contains(heading)).toBe(true)
      expect(document.activeElement).toBe(heading)
      // still the menu to the page around it: left out of a picture, and not a sheet
      expect(dialog.hasAttribute('data-help-menu')).toBe(true)
      expect(dialog.hasAttribute('data-report-skip')).toBe(true)
      expect(document.querySelector('[data-sheet-panel]')).toBeNull()
      // the menu did not say it closed and opened again
      expect(said).toEqual([true])
    } finally { window.removeEventListener(HELP_MENU_EVENT, on) }
  })

  it('lists the published weeks, newest first, with New, Improved, Fixed and the credit tag', async () => {
    await openList()
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Week of December 21', 'Week of December 14'])
    const first = document.querySelector('[data-whats-new-week]')
    expect(within(first).getAllByRole('heading', { level: 4 }).map((h) => h.textContent)).toEqual(['New', 'Improved', 'Fixed'])
    expect(within(first).getByText('Charts open faster on a phone.').closest('li').textContent).toMatch(/from a member’s report$/)
    expect(screen.getByText('Something missing or broken?')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()     // the popover has no close of its own
  })

  it('while the weeks load the list is busy; a failure offers "Try again"', async () => {
    mockNews = news({ state: 'loading', weeks: [], latest: null })
    const { rerender } = await openList()
    expect(screen.getByRole('region', { name: 'What’s new' }).getAttribute('aria-busy')).toBe('true')
    mockNews = news({ state: 'failed', weeks: [], latest: null })
    rerender(<Page />)
    expect(screen.getByText('We couldn’t load what’s new.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(mockNews.retry).toHaveBeenCalledTimes(1)
  })

  it('the popover is wider for the list and returns to the rows\' width on the way back', async () => {
    const was = [window.innerWidth, window.innerHeight]
    Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
    try {
      // a "?" near the left edge: the box is held inside the window by its own width
      await openList({ rect: { top: 10, bottom: 40, left: 20, right: 60, width: 40, height: 30 } })
      expect(box().style.right).toBe((1200 - VIEW_WIDTH - MENU_GUTTER) + 'px')
      expect(box().style.top).toBe('46px')
      fireEvent.click(screen.getByRole('button', { name: 'Back to Help' }))
      expect(menu().style.right).toBe((1200 - MENU_WIDTH - MENU_GUTTER) + 'px')
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: was[0], configurable: true })
      Object.defineProperty(window, 'innerHeight', { value: was[1], configurable: true })
    }
  })
})

describe('the dot goes when the list has been shown', () => {
  it('the newest week is stored as opened once the list is on screen, and only once', async () => {
    mockNews = news({ unread: true })
    const { rerender } = await openList()
    expect(mockNews.markSeen).toHaveBeenCalledTimes(1)
    rerender(<Page />)
    rerender(<Page />)
    expect(mockNews.markSeen).toHaveBeenCalledTimes(1)
  })

  it('nothing is stored when nothing is unread', async () => {
    await openList()
    expect(mockNews.markSeen).not.toHaveBeenCalled()
  })

  it('nothing is stored while the weeks are still loading: the list has not been shown', async () => {
    const markSeen = vi.fn(() => true)
    mockNews = news({ unread: true, state: 'loading', weeks: [], markSeen })
    const { rerender } = await openList()
    expect(markSeen).not.toHaveBeenCalled()
    mockNews = news({ unread: true, markSeen })
    rerender(<Page />)
    expect(markSeen).toHaveBeenCalledTimes(1)
  })

  it('back in the rows the dot is gone once the hook says it is read', async () => {
    mockNews = news({ unread: true })
    await openList()
    mockNews = news({ unread: false })
    fireEvent.click(screen.getByRole('button', { name: 'Back to Help' }))
    expect(newsRow().querySelector('[data-help-new]')).toBeNull()
    expect(newsRow()).toHaveAccessibleName('What’s new')
  })
})

describe('the way back, wider than 1024', () => {
  it('the back button returns to the rows with focus on the "What\'s new" row, and the menu stays open', async () => {
    const onCloseSpy = vi.fn()
    await openList({ onCloseSpy })
    fireEvent.click(screen.getByRole('button', { name: 'Back to Help' }))
    expect(box()).toBeNull()
    expect(menu()).toBeTruthy()
    expect(document.activeElement).toBe(newsRow())
    expect(onCloseSpy).not.toHaveBeenCalled()
  })

  it('Escape in the list goes back to the rows with focus on the row; a second Escape closes the menu', async () => {
    const onCloseSpy = vi.fn()
    const { opener } = await openList({ onCloseSpy })
    press('Escape')
    expect(box()).toBeNull()
    expect(menu()).toBeTruthy()
    expect(document.activeElement).toBe(newsRow())
    expect(onCloseSpy).not.toHaveBeenCalled()
    press('Escape')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(onCloseSpy).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(opener)
  })

  it('Escape in the list is the menu\'s own: it does not reach a listener on the page behind', async () => {
    const behind = vi.fn()
    document.addEventListener('keydown', behind)
    try {
      await openList()
      press('Escape')
      expect(behind).not.toHaveBeenCalled()
    } finally { document.removeEventListener('keydown', behind) }
  })

  it('the list can be opened again after going back, and its title takes focus again', async () => {
    await openList()
    press('Escape')
    fireEvent.click(newsRow())
    const heading = await title()
    expect(document.activeElement).toBe(heading)
  })

  it('Tab walks the list\'s controls and stays inside it (the list is not a menu: Tab does not close it)', async () => {
    const onCloseSpy = vi.fn()
    await openList({ onCloseSpy })
    const back = screen.getByRole('button', { name: 'Back to Help' })
    const report = screen.getByRole('button', { name: 'Report a problem' })
    report.focus()
    expect(press('Tab')).toBe(false)                       // wrapped by the trap, not by the browser
    expect(document.activeElement).toBe(back)
    expect(press('Tab', { shiftKey: true })).toBe(false)
    expect(document.activeElement).toBe(report)
    // between the ends the browser moves focus itself
    back.focus()
    expect(press('Tab')).toBe(true)
    expect(box()).toBeTruthy()
    expect(onCloseSpy).not.toHaveBeenCalled()
  })

  it('a press outside closes the menu with the list open, and still reaches what was pressed', async () => {
    const onPage = vi.fn()
    await openList()
    const other = screen.getByRole('button', { name: 'Something on the page' })
    other.addEventListener('click', onPage)
    expect(fireEvent.pointerDown(other)).toBe(true)
    fireEvent.click(other)
    expect(box()).toBeNull()
    expect(screen.queryByRole('menu')).toBeNull()
    expect(onPage).toHaveBeenCalledTimes(1)
  })

  it('a press inside the list does not close it', async () => {
    await openList()
    fireEvent.pointerDown(screen.getByText('Charts open faster on a phone.'))
    expect(box()).toBeTruthy()
  })
})

describe('the foot\'s "Report a problem"', () => {
  it('asks for the report panel as a problem, once, and leaves the closing to the host', async () => {
    const onReport = vi.fn()
    const onCloseSpy = vi.fn()
    await openList({ onReport, onCloseSpy, hostCloses: false })
    const button = screen.getByRole('button', { name: 'Report a problem' })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(onReport).toHaveBeenCalledTimes(1)
    expect(onReport).toHaveBeenCalledWith('problem')
    expect(onCloseSpy).not.toHaveBeenCalled()
  })

  it('with the host closing the menu, focus is back on the opener', async () => {
    const { opener } = await openList()
    fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }))
    expect(box()).toBeNull()
    expect(document.activeElement).toBe(opener)
  })
})

describe('1024 and narrower: the list in the same bottom sheet', () => {
  beforeEach(() => { touchNow = true })

  it('the sheet stays open and is now named "What\'s new"; the list brings its own head, with a close button', async () => {
    const onCloseSpy = vi.fn()
    openMenu({ onCloseSpy })
    const sheet = screen.getByRole('dialog', { name: 'Help' })
    fireEvent.click(newsRow())
    const heading = await title()
    expect(screen.getByRole('dialog', { name: 'What’s new' })).toBe(sheet)        // the same sheet, not a second one
    expect(document.querySelectorAll('[data-sheet-panel]')).toHaveLength(1)
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.queryByRole('heading', { name: 'Help' })).toBeNull()
    expect(sheet.contains(heading)).toBe(true)
    expect(document.activeElement).toBe(heading)
    expect(onCloseSpy).not.toHaveBeenCalled()
    // the box inside is not a second dialog and has no popover coordinates
    expect(box().hasAttribute('role')).toBe(false)
    expect(box().style.left + box().style.top + box().style.right + box().style.bottom).toBe('')
    expect(box().hasAttribute('data-report-skip')).toBe(true)
    expect(within(sheet).getByRole('button', { name: 'Close' })).toBeTruthy()
  })

  it('the list is in the sheet\'s body, which no longer pads or scrolls for it', async () => {
    openMenu()
    const body = () => document.querySelector('[data-sheet-body]')
    const rowsClass = body().className
    fireEvent.click(newsRow())
    await title()
    expect(body().contains(box())).toBe(true)
    expect(body().className).not.toBe(rowsClass)
    expect(body().className).toMatch(/sheetBodyView/)
  })

  it('Escape goes back to the rows in the same sheet, focus on the row; a second Escape closes it', async () => {
    const onCloseSpy = vi.fn()
    const { opener } = openMenu({ onCloseSpy })
    const sheet = screen.getByRole('dialog', { name: 'Help' })
    fireEvent.click(newsRow())
    await title()
    press('Escape')
    expect(box()).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Help' })).toBe(sheet)
    expect(onCloseSpy).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(newsRow())
    press('Escape')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onCloseSpy).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(opener)
  })

  it('the back button goes back to the rows with focus on the row', async () => {
    const onCloseSpy = vi.fn()
    openMenu({ onCloseSpy })
    fireEvent.click(newsRow())
    await title()
    fireEvent.click(screen.getByRole('button', { name: 'Back to Help' }))
    expect(screen.getByRole('dialog', { name: 'Help' })).toBeTruthy()
    expect(document.activeElement).toBe(newsRow())
    expect(onCloseSpy).not.toHaveBeenCalled()
  })

  it('the close button closes the whole menu, not just the list', async () => {
    const onCloseSpy = vi.fn()
    const { opener } = openMenu({ onCloseSpy })
    fireEvent.click(newsRow())
    await title()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onCloseSpy).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(opener)
  })

  it('a press on the backdrop closes the whole menu with the list open (only Escape goes back a step)', async () => {
    const onCloseSpy = vi.fn()
    openMenu({ onCloseSpy })
    fireEvent.click(newsRow())
    await title()
    const backdrop = document.querySelector('[data-sheet-panel]').parentElement
    fireEvent.mouseDown(backdrop)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onCloseSpy).toHaveBeenCalledTimes(1)
  })

  it('a key that is not Escape, pressed in the list, closes nothing and goes nowhere', async () => {
    const onCloseSpy = vi.fn()
    openMenu({ onCloseSpy })
    fireEvent.click(newsRow())
    await title()
    for (const key of ['Enter', 'ArrowDown', 'a']) press(key)
    expect(box()).toBeTruthy()
    expect(onCloseSpy).not.toHaveBeenCalled()
  })

  it('the foot\'s "Report a problem" asks for the panel as a problem', async () => {
    const onReport = vi.fn()
    openMenu({ onReport })
    fireEvent.click(newsRow())
    await title()
    fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }))
    expect(onReport).toHaveBeenCalledWith('problem')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('the dot goes there too: the newest week is stored as opened once the list is on screen', async () => {
    mockNews = news({ unread: true })
    openMenu()
    expect(mockNews.markSeen).not.toHaveBeenCalled()
    fireEvent.click(newsRow())
    await title()
    expect(mockNews.markSeen).toHaveBeenCalledTimes(1)
  })
})

describe('the window crosses 1024 while the menu is open', () => {
  it('wide to narrow with the list open: the list is still open, now in the sheet, with focus on its title', async () => {
    mockNews = news({ unread: true })
    const onCloseSpy = vi.fn()
    await openList({ onCloseSpy })
    expect(document.querySelector('[data-sheet-panel]')).toBeNull()
    resize({ touch: true })
    const heading = await title()
    const sheet = screen.getByRole('dialog', { name: 'What’s new' })
    expect(sheet.hasAttribute('data-sheet-panel')).toBe(true)
    expect(sheet.contains(box())).toBe(true)
    expect(box().hasAttribute('role')).toBe(false)
    expect(box().style.left + box().style.top + box().style.right + box().style.bottom).toBe('')
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Week of December 21', 'Week of December 14'])
    expect(document.activeElement).toBe(heading)
    expect(onCloseSpy).not.toHaveBeenCalled()
    expect(mockNews.markSeen).toHaveBeenCalledTimes(1)                 // not stored a second time for the same list
  })

  it('narrow to wide with the list open: the list is still open, now in the popover, and the page is free again', async () => {
    touchNow = true
    const onCloseSpy = vi.fn()
    openMenu({ onCloseSpy })
    fireEvent.click(newsRow())
    await title()
    expect(document.body.style.overflow).toBe('hidden')                // the sheet holds the page still
    resize({ touch: false })
    const heading = await title()
    expect(document.querySelector('[data-sheet-panel]')).toBeNull()
    const dialog = screen.getByRole('dialog', { name: 'What’s new' })
    expect(dialog).toBe(box())
    expect(dialog.contains(heading)).toBe(true)
    expect(document.activeElement).toBe(heading)
    expect(document.body.style.overflow).toBe('')
    expect(onCloseSpy).not.toHaveBeenCalled()
  })

  it('there and back again: 1440, 1000, 1440 with the list open, and the way back still works at each width', async () => {
    const onCloseSpy = vi.fn()
    const { opener } = await openList({ onCloseSpy })
    resize({ touch: true })
    await title()
    resize({ touch: false })
    const heading = await title()
    expect(screen.getByRole('dialog', { name: 'What’s new' })).toBe(box())
    expect(document.activeElement).toBe(heading)
    // Escape: back to the rows, in the popover
    press('Escape')
    expect(menu()).toBeTruthy()
    expect(document.querySelector('[data-sheet-panel]')).toBeNull()
    expect(document.activeElement).toBe(newsRow())
    // narrow again with the rows open, open the list in the sheet, and Escape back
    resize({ touch: true })
    expect(screen.getByRole('dialog', { name: 'Help' })).toBeTruthy()
    fireEvent.click(newsRow())
    await title()
    press('Escape')
    expect(screen.getByRole('dialog', { name: 'Help' })).toBeTruthy()
    expect(document.activeElement).toBe(newsRow())
    expect(onCloseSpy).not.toHaveBeenCalled()
    press('Escape')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onCloseSpy).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(opener)
  })

  it('with the rows open the rows stay open across the crossing, both ways', () => {
    const onCloseSpy = vi.fn()
    openMenu({ onCloseSpy })
    expect(document.querySelector('[data-sheet-panel]')).toBeNull()
    resize({ touch: true })
    expect(within(screen.getByRole('dialog', { name: 'Help' })).getByRole('menu', { name: 'Help' })).toBeTruthy()
    expect(newsRow()).toBeTruthy()
    resize({ touch: false })
    expect(document.querySelector('[data-sheet-panel]')).toBeNull()
    expect(menu()).toBeTruthy()
    expect(document.activeElement?.getAttribute('data-help-item')).toBe('problem')   // the popover's first row
    expect(onCloseSpy).not.toHaveBeenCalled()
  })
})
