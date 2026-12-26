// The Help menu (Release 2 spec B6): which rows a member gets, what each row does, and where the popover goes.
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetSheetHistory } from '../mobile/useSheetHistory'
import { registerShortcutsHost } from '../feedbackDoor'
import { HELP_WALKTHROUGHS_HREF } from '../helpAnchors'
import { MQ } from '../../styles/breakpoints'

let mockPaid = true
let mockTours = true
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' }, isPaid: mockPaid }) }))
vi.mock('../../pages/journal-2-0/components/notebook/onboarding/gettingStartedPref', () => ({ checklistEnabled: () => mockTours }))
// "What's new" (Release 6): what its hook answers is set here, so this file reads nothing over the network.
// The row's dot, its list and the way back are HelpMenu.whatsNew.test.jsx's; the real hook is useWhatsNew.test.jsx's.
let mockNews = null
vi.mock('./useWhatsNew', () => ({ default: () => mockNews }))
const quietNews = () => ({ weeks: [], latest: null, unread: false, state: 'ready', markSeen: () => false, retry: () => {} })

import HelpMenu from './HelpMenu'
import {
  BESIDE_GAP, HELP_MENU_EVENT, MENU_GUTTER, MENU_WIDTH, UNDER_GAP, VIEW_WIDTH, helpMenuRows, placeMenu, reportsRowName, unreadWords,
} from './helpMenuRows'

// A window of a given kind, the way the app's media queries see it (wide: wider than 1024; narrow: 1024 or less).
const realMatchMedia = typeof window !== 'undefined' ? window.matchMedia : undefined
function setWindow({ touch = false, phone = false } = {}) {
  const on = (q) => {
    if (q === MQ.touchDown) return touch
    if (q === MQ.desktop) return !touch
    if (q === '(pointer: coarse) and (max-width: 640px)') return phone
    return false
  }
  window.matchMedia = (q) => ({
    matches: on(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  })
}
const wide = () => setWindow()
const narrow = (o) => setWindow({ touch: true, ...o })
const restoreWindow = () => { window.matchMedia = realMatchMedia }

let dropShortcuts = null
beforeEach(() => {
  mockPaid = true
  mockTours = true
  mockNews = quietNews()
  __resetSheetHistory()
  wide()
})
afterEach(() => {
  cleanup()
  dropShortcuts?.()
  dropShortcuts = null
  restoreWindow()
  document.body.style.overflow = ''
})

const keysOf = (groups) => groups.map((g) => [g.key, g.rows.map((r) => r.key)])
const labelsOf = (groups) => groups.map((g) => [g.label, g.rows.map((r) => r.label)])

// A page with an opener, something else to press, and the menu the way the host renders it.
function Where() {
  const l = useLocation()
  return <p data-testid="where">{l.pathname + l.search + l.hash}</p>
}
// `hostCloses`: the host closes the menu itself as it opens the panel (HelpHost showPanel); the page here does the same.
function Page({ unread = 0, anchored = true, onReport = () => {}, onCloseSpy, withOpener = true, rect, rail = false, hostCloses = true }) {
  const [open, setOpen] = useState(false)
  const [opener, setOpener] = useState(null)
  const keep = (el) => {
    if (el && rect) el.getBoundingClientRect = () => rect
    setOpener(el)
  }
  return (
    <MemoryRouter initialEntries={['/charts']}>
      <button ref={keep} data-help-row={rail ? '' : undefined} onClick={() => setOpen((o) => !o)}>Opener</button>
      <button>Something on the page</button>
      <Where />
      {open && (
        <HelpMenu returnTo={withOpener ? opener : null} anchored={anchored && withOpener} unread={unread}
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
const row = (name) => screen.getByRole('menuitem', { name })
const rowKeys = () => [...menu().querySelectorAll('[data-help-item]')].map((el) => el.getAttribute('data-help-item'))
const groupKeys = () => [...menu().querySelectorAll('[data-help-group]')].map((el) => el.getAttribute('data-help-group'))

describe('helpMenuRows: the groups and rows a member gets', () => {
  it('a paid member on a page with a shortcut sheet: three groups, in the spec\'s order and words', () => {
    const groups = helpMenuRows({ paid: true, hasShortcuts: true, toursOn: true })
    expect(labelsOf(groups)).toEqual([
      ['Tell us', ['Report a problem', 'Share an idea', 'Ask a question']],
      ['Help', ['Search help', 'Keyboard shortcuts', 'Tours']],
      ['Your reports', ['Your reports', 'What’s new']],
    ])
    expect(keysOf(groups)).toEqual([
      ['tell', ['problem', 'idea', 'question']],
      ['help', ['search', 'shortcuts', 'tours']],
      ['reports', ['reports', 'whats-new']],
    ])
  })

  it('each row says what it does: a report kind, a place on Support, a view inside the menu, or the shortcut sheet', () => {
    const rows = Object.fromEntries(helpMenuRows({ paid: true, hasShortcuts: true, toursOn: true }).flatMap((g) => g.rows).map((r) => [r.key, r]))
    expect([rows.problem.report, rows.idea.report, rows.question.report]).toEqual(['problem', 'idea', 'question'])
    // the search opens in the menu, in place of the rows: it goes nowhere
    expect([rows.search.view, rows.search.href]).toEqual(['search', undefined])
    expect(rows.tours.href).toBe(HELP_WALKTHROUGHS_HREF)
    // the member's conversations: the host opens them in the report panel; the place is where the row goes without one
    expect([rows.reports.href, rows.reports.reports]).toEqual(['/support', true])
    expect(rows.shortcuts.shortcuts).toBe(true)
    expect(rows.shortcuts.href).toBeUndefined()
  })

  it('"What\'s new" comes after "Your reports", opens a view inside the menu, and carries the sparkle (Release 6)', () => {
    for (const paid of [true, false]) {
      const last = helpMenuRows({ paid, hasShortcuts: true, toursOn: true }).at(-1)
      expect(last.rows.map((r) => r.key), `paid ${paid}`).toEqual(['reports', 'whats-new'])
      const row = last.rows[1]
      expect(row).toEqual({ key: 'whats-new', label: 'What’s new', view: 'whats-new', icon: 'sparkle' })
      // it is not a report kind, a place or the shortcut sheet: the menu does not close for it
      expect([row.report, row.href, row.shortcuts]).toEqual([undefined, undefined, undefined])
    }
    // the search is the one other row with a view, and no other row has an icon
    const others = helpMenuRows({ paid: true, hasShortcuts: true, toursOn: true }).flatMap((g) => g.rows).filter((r) => r.key !== 'whats-new')
    expect(others.filter((r) => r.view).map((r) => r.key)).toEqual(['search'])
    expect(others.filter((r) => r.icon)).toEqual([])
  })

  it('"Keyboard shortcuts" only where the page has a shortcut sheet, and never on a phone', () => {
    const help = (o) => helpMenuRows({ paid: true, toursOn: true, ...o }).find((g) => g.key === 'help').rows.map((r) => r.key)
    expect(help({ hasShortcuts: true })).toEqual(['search', 'shortcuts', 'tours'])
    expect(help({ hasShortcuts: false })).toEqual(['search', 'tours'])
    expect(help({ hasShortcuts: true, phoneTouch: true })).toEqual(['search', 'tours'])
  })

  it('"Tours" only where Help > Walkthroughs is on', () => {
    const help = (o) => helpMenuRows({ paid: true, hasShortcuts: true, ...o }).find((g) => g.key === 'help').rows.map((r) => r.key)
    expect(help({ toursOn: true })).toEqual(['search', 'shortcuts', 'tours'])
    expect(help({ toursOn: false })).toEqual(['search', 'shortcuts'])
  })

  it('a member without a plan gets "Tell us", "Your reports" and "What\'s new" only, whatever the page offers', () => {
    const groups = helpMenuRows({ paid: false, hasShortcuts: true, toursOn: true })
    expect(keysOf(groups)).toEqual([
      ['tell', ['problem', 'idea', 'question']],
      ['reports', ['reports', 'whats-new']],
    ])
    // CONTROL: the same page, with a plan, has the Help group
    expect(helpMenuRows({ paid: true, hasShortcuts: true, toursOn: true }).map((g) => g.key)).toContain('help')
  })

  it('with nothing said, it is the paid menu with no optional rows', () => {
    expect(keysOf(helpMenuRows())).toEqual([
      ['tell', ['problem', 'idea', 'question']],
      ['help', ['search']],
      ['reports', ['reports', 'whats-new']],
    ])
  })
})

describe('the unread count, in words', () => {
  it('"1 new reply", "2 new replies", nothing for none', () => {
    expect(unreadWords(0)).toBe('')
    expect(unreadWords(1)).toBe('1 new reply')
    expect(unreadWords(2)).toBe('2 new replies')
    expect(unreadWords(14)).toBe('14 new replies')
    expect(unreadWords(undefined)).toBe('')
    expect(unreadWords(-3)).toBe('')
  })

  it('is part of the "Your reports" row\'s name', () => {
    expect(reportsRowName(0)).toBe('Your reports')
    expect(reportsRowName(1)).toBe('Your reports, 1 new reply')
    expect(reportsRowName(2)).toBe('Your reports, 2 new replies')
  })
})

describe('placeMenu: where the popover goes', () => {
  const view = { w: 1440, h: 900 }
  // the rail's Help row, rail open: 8..192 across, 44 tall, 96 px above the foot of the window
  const railRow = { top: 760, bottom: 804, left: 8, right: 192, width: 184, height: 44 }

  it('beside the rail\'s Help row: to its right, clear of the rail, bottom edges aligned', () => {
    const at = placeMenu(railRow, view, { beside: true })
    expect(at.left).toBe(192 + BESIDE_GAP)
    expect(at.bottom).toBe(900 - 804)
    expect(at.top).toBeUndefined()
    expect(at.right).toBeUndefined()
    // it does not cover the row: its left edge is past the row's right edge
    expect(at.left).toBeGreaterThan(railRow.right)
    // and what does not fit above scrolls inside
    expect(at.maxHeight).toBe(900 - 96 - MENU_GUTTER)
  })

  it('beside the collapsed rail (a keyboard press before the rail has widened): still right of the row', () => {
    const at = placeMenu({ ...railRow, right: 52, width: 44 }, view, { beside: true })
    expect(at.left).toBe(52 + BESIDE_GAP)
    expect(at.bottom).toBe(96)
  })

  it('under a page\'s own "?": 6 px below it, right edges aligned', () => {
    const at = placeMenu({ top: 20, bottom: 52, left: 900, right: 940, width: 40, height: 32 }, { w: 1200, h: 800 })
    expect(at.top).toBe(52 + UNDER_GAP)
    expect(at.right).toBe(1200 - 940)
    expect(at.left).toBeUndefined()
    expect(at.bottom).toBeUndefined()
    expect(at.maxHeight).toBe(800 - 58 - MENU_GUTTER)
  })

  it('never leaves the window: 8 px from an edge at the least', () => {
    // a "?" hard against the right edge
    expect(placeMenu({ top: 10, bottom: 40, left: 1170, right: 1198, width: 28, height: 30 }, { w: 1200, h: 800 }).right).toBe(MENU_GUTTER)
    // a "?" near the left edge: the menu's left edge would pass the window's, so it is pulled in
    const far = placeMenu({ top: 10, bottom: 40, left: 20, right: 60, width: 40, height: 30 }, { w: 1200, h: 800 })
    expect(far.right).toBe(1200 - MENU_WIDTH - MENU_GUTTER)
    // a rail row at the very foot: the menu keeps its 8 px
    expect(placeMenu({ ...railRow, top: 852, bottom: 898 }, view, { beside: true }).bottom).toBe(MENU_GUTTER)
    // a short window: it keeps room to scroll in
    const short = placeMenu({ top: 300, bottom: 330, left: 900, right: 940, width: 40, height: 30 }, { w: 1200, h: 360 })
    expect(short.top + short.maxHeight).toBeLessThanOrEqual(360 - MENU_GUTTER)
    expect(short.maxHeight).toBeGreaterThanOrEqual(120)
  })

  it('with no opener on screen it sits at the foot of the left edge', () => {
    for (const none of [null, undefined, { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }]) {
      expect(placeMenu(none, view)).toEqual({ left: MENU_GUTTER, bottom: MENU_GUTTER, maxHeight: 900 - 2 * MENU_GUTTER })
    }
  })

  it('a wider box (the "What\'s new" list) keeps the same corner and is held inside the window by its own width', () => {
    expect(VIEW_WIDTH).toBeGreaterThan(MENU_WIDTH)
    // beside the rail and under a "?" with room to spare: the same place as the rows
    expect(placeMenu(railRow, view, { beside: true, width: VIEW_WIDTH })).toEqual(placeMenu(railRow, view, { beside: true }))
    const mark = { top: 20, bottom: 52, left: 900, right: 940, width: 40, height: 32 }
    expect(placeMenu(mark, { w: 1200, h: 800 }, { width: VIEW_WIDTH })).toEqual(placeMenu(mark, { w: 1200, h: 800 }))
    // a "?" near the left edge: the wider box is pulled in further than the rows are
    const near = { top: 10, bottom: 40, left: 20, right: 60, width: 40, height: 30 }
    expect(placeMenu(near, { w: 1200, h: 800 }, { width: VIEW_WIDTH }).right).toBe(1200 - VIEW_WIDTH - MENU_GUTTER)
    expect(placeMenu(near, { w: 1200, h: 800 }).right).toBe(1200 - MENU_WIDTH - MENU_GUTTER)
    // a rail row in a window too narrow for the wider box beside it: its left edge still keeps 8 px of room on the right
    const tight = placeMenu(railRow, { w: 500, h: 900 }, { beside: true, width: VIEW_WIDTH })
    expect(tight.left).toBe(500 - VIEW_WIDTH - MENU_GUTTER)
    // a width that is not one falls back to the rows' width
    expect(placeMenu(near, { w: 1200, h: 800 }, { width: 0 })).toEqual(placeMenu(near, { w: 1200, h: 800 }))
  })
})

describe('wider than 1024: the popover', () => {
  it('draws the three groups with their labels and rows, and one icon: the "What\'s new" row\'s', () => {
    dropShortcuts = registerShortcutsHost(() => {})
    openMenu()
    expect(groupKeys()).toEqual(['tell', 'help', 'reports'])
    expect(rowKeys()).toEqual(['problem', 'idea', 'question', 'search', 'shortcuts', 'tours', 'reports', 'whats-new'])
    expect(within(menu()).getByText('Tell us')).toBeTruthy()
    expect(within(menu()).getByText('Help')).toBeTruthy()
    const icons = [...menu().querySelectorAll('svg, img')]
    expect(icons).toHaveLength(1)
    expect(icons[0].closest('[data-help-item]').getAttribute('data-help-item')).toBe('whats-new')
    // "Your reports" is its own label: the words are there once
    expect(within(menu()).getAllByText('Your reports')).toHaveLength(1)
    // not a sheet
    expect(document.querySelector('[data-sheet-panel]')).toBeNull()
  })

  it('is left out of a picture of the page (Release 3): the menu itself carries the mark the capture looks for', () => {
    openMenu()
    expect(menu().hasAttribute('data-report-skip')).toBe(true)
  })

  it('"Report a problem" carries the shortcut hint', () => {
    openMenu()
    expect(row('Report a problem').textContent).toMatch(/^Report a problem(Ctrl|Cmd) Shift U$/)
    expect(row('Share an idea').textContent).toBe('Share an idea')
  })

  it.each([
    ['Report a problem', 'problem'],
    ['Share an idea', 'idea'],
    ['Ask a question', 'question'],
  ])('"%s" asks for the panel as %s, and the host closes the menu', (name, kind) => {
    const onReport = vi.fn()
    openMenu({ onReport })
    fireEvent.click(row(name))
    expect(onReport).toHaveBeenCalledTimes(1)
    expect(onReport).toHaveBeenCalledWith(kind)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.getByTestId('where').textContent).toBe('/charts')     // it does not leave the page
  })

  it('a report row leaves the closing to the host (which reads the page under the menu while it is still open), and takes one press', () => {
    const onReport = vi.fn()
    const onCloseSpy = vi.fn()
    openMenu({ onReport, onCloseSpy, hostCloses: false })
    const problem = row('Report a problem')
    fireEvent.click(problem)
    fireEvent.click(problem)                              // a double press before the host has answered
    fireEvent.click(row('Share an idea'))
    expect(onReport).toHaveBeenCalledTimes(1)
    expect(onReport).toHaveBeenCalledWith('problem')
    expect(onCloseSpy).not.toHaveBeenCalled()
    expect(menu()).toBeTruthy()
  })

  it.each([
    ['Tours', HELP_WALKTHROUGHS_HREF],
    ['Your reports', '/support'],
  ])('"%s" goes to %s and closes the menu', (name, href) => {
    const onReport = vi.fn()
    openMenu({ onReport })
    fireEvent.click(row(name))
    expect(screen.getByTestId('where').textContent).toBe(href)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(onReport).not.toHaveBeenCalled()
  })

  it('"Keyboard shortcuts" is there only with a shortcut sheet on the page, and opens it after the menu has closed', () => {
    const { unmount } = openMenu()
    expect(screen.queryByRole('menuitem', { name: 'Keyboard shortcuts' })).toBeNull()
    unmount()

    let focusAtOpen = null
    const onCloseSpy = vi.fn()
    const openSheet = vi.fn(() => { focusAtOpen = document.activeElement })
    dropShortcuts = registerShortcutsHost(openSheet)
    const { opener } = openMenu({ onCloseSpy })
    fireEvent.click(row('Keyboard shortcuts'))
    expect(openSheet).toHaveBeenCalledTimes(1)
    expect(onCloseSpy).toHaveBeenCalledTimes(1)
    expect(onCloseSpy.mock.invocationCallOrder[0]).toBeLessThan(openSheet.mock.invocationCallOrder[0])
    expect(focusAtOpen).toBe(opener)                     // the sheet records the opener as the place to return to
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.getByTestId('where').textContent).toBe('/charts')
  })

  it('a shortcut sheet that registers while the menu is open adds the row; one that leaves takes it away', () => {
    openMenu()
    expect(rowKeys()).not.toContain('shortcuts')
    act(() => { dropShortcuts = registerShortcutsHost(() => {}) })
    expect(rowKeys()).toContain('shortcuts')
    act(() => { dropShortcuts(); dropShortcuts = null })
    expect(rowKeys()).not.toContain('shortcuts')
  })

  it('"Tours" goes when Help > Walkthroughs is off', () => {
    mockTours = false
    openMenu()
    expect(rowKeys()).toEqual(['problem', 'idea', 'question', 'search', 'reports', 'whats-new'])
  })

  it('a member without a plan sees "Tell us", "Your reports" and "What\'s new" only', () => {
    mockPaid = false
    dropShortcuts = registerShortcutsHost(() => {})
    openMenu()
    expect(groupKeys()).toEqual(['tell', 'reports'])
    expect(rowKeys()).toEqual(['problem', 'idea', 'question', 'reports', 'whats-new'])
    expect(within(menu()).queryByText('Help')).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Search help' })).toBeNull()
  })

  it('the unread count shows on "Your reports", and not when there is none', () => {
    const { unmount } = openMenu({ unread: 2 })
    expect(menu().querySelector('[data-help-unread]').textContent).toBe('2 new replies')
    unmount()
    openMenu({ unread: 0 })
    expect(menu().querySelector('[data-help-unread]')).toBeNull()
  })
})

describe('wider than 1024: where it is drawn', () => {
  const sized = (w, h) => {
    const was = [window.innerWidth, window.innerHeight]
    Object.defineProperty(window, 'innerWidth', { value: w, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: h, configurable: true })
    return () => {
      Object.defineProperty(window, 'innerWidth', { value: was[0], configurable: true })
      Object.defineProperty(window, 'innerHeight', { value: was[1], configurable: true })
    }
  }

  it('from the rail\'s Help row: right of the row, bottoms aligned', () => {
    const back = sized(1440, 900)
    try {
      openMenu({ rail: true, rect: { top: 760, bottom: 804, left: 8, right: 192, width: 184, height: 44 } })
      expect(menu().style.left).toBe(`${192 + BESIDE_GAP}px`)
      expect(menu().style.bottom).toBe('96px')
      expect(menu().style.top).toBe('')
      expect(menu().hasAttribute('data-help-anchored')).toBe(true)
    } finally { back() }
  })

  it('from a page\'s own "?": under it, right edges aligned', () => {
    const back = sized(1200, 800)
    try {
      openMenu({ rect: { top: 20, bottom: 52, left: 900, right: 940, width: 40, height: 32 } })
      expect(menu().style.top).toBe('58px')
      expect(menu().style.right).toBe('260px')
      expect(menu().style.left).toBe('')
    } finally { back() }
  })

  it('opened with no opener (a command, another sheet\'s row): beside the rail\'s Help row when it is on screen', () => {
    const back = sized(1440, 900)
    try {
      openMenu({ rail: true, withOpener: false, rect: { top: 760, bottom: 804, left: 8, right: 52, width: 44, height: 44 } })
      expect(menu().style.left).toBe(`${52 + BESIDE_GAP}px`)
      expect(menu().style.bottom).toBe('96px')
      expect(menu().hasAttribute('data-help-anchored')).toBe(false)
    } finally { back() }
  })

  it('moves with its opener when the window changes size', async () => {
    const back = sized(1200, 800)
    let rect = { top: 20, bottom: 52, left: 900, right: 940, width: 40, height: 32 }
    try {
      const { opener } = openMenu({ rect })
      expect(menu().style.right).toBe('260px')
      rect = { ...rect, left: 700, right: 740 }
      opener.getBoundingClientRect = () => rect
      await act(async () => {
        window.dispatchEvent(new Event('resize'))
        await new Promise((r) => requestAnimationFrame(() => r()))
      })
      expect(menu().style.right).toBe('460px')
    } finally { back() }
  })
})

describe('a press outside', () => {
  it('closes the menu and still reaches what was pressed (nothing invisible over the page)', () => {
    const onPage = vi.fn()
    openMenu()
    const other = screen.getByRole('button', { name: 'Something on the page' })
    other.addEventListener('click', onPage)
    const down = fireEvent.pointerDown(other)
    fireEvent.click(other)
    expect(down).toBe(true)                               // the press was not cancelled
    expect(screen.queryByRole('menu')).toBeNull()
    expect(onPage).toHaveBeenCalledTimes(1)
    const overlays = [...document.body.querySelectorAll('*')].filter((el) => el.style.position === 'fixed' && (el.style.inset === '0' || el.style.inset === '0px'))
    expect(overlays).toEqual([])
  })

  it('a press inside the menu does not close it', () => {
    openMenu()
    fireEvent.pointerDown(row('Share an idea'))
    expect(menu()).toBeTruthy()
  })

  it('a press on the opener is the opener\'s own to handle: one close, not a close and a reopen', () => {
    const onCloseSpy = vi.fn()
    const { opener } = openMenu({ onCloseSpy })
    fireEvent.pointerDown(opener)
    expect(onCloseSpy).not.toHaveBeenCalled()
    expect(menu()).toBeTruthy()
    fireEvent.click(opener)                               // the opener toggles it shut itself
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('the menu says when it opens and closes', () => {
  it('fires the window event with its opener: open, then closed', () => {
    const heard = []
    const on = (e) => heard.push([e.detail.open, e.detail.returnTo])
    window.addEventListener(HELP_MENU_EVENT, on)
    try {
      const { opener } = openMenu()
      expect(heard).toEqual([[true, opener]])
      fireEvent.click(row('Your reports'))
      expect(heard).toEqual([[true, opener], [false, opener]])
    } finally {
      window.removeEventListener(HELP_MENU_EVENT, on)
    }
  })

  it('the event\'s name is the one the rail listens for', () => {
    expect(HELP_MENU_EVENT).toBe('uct:help-menu')
  })
})

describe('1024 and narrower: the same rows in the bottom sheet', () => {
  beforeEach(() => narrow())

  it('is the house sheet titled "Help", with the groups and rows and no shortcut hint', () => {
    dropShortcuts = registerShortcutsHost(() => {})
    openMenu()
    const sheet = screen.getByRole('dialog', { name: 'Help' })
    expect(sheet.hasAttribute('data-sheet-panel')).toBe(true)
    expect(within(sheet).getByRole('menu', { name: 'Help' })).toBeTruthy()
    expect(groupKeys()).toEqual(['tell', 'help', 'reports'])
    expect(rowKeys()).toEqual(['problem', 'idea', 'question', 'search', 'shortcuts', 'tours', 'reports', 'whats-new'])
    expect(row('Report a problem').textContent).toBe('Report a problem')
    // no popover coordinates on a sheet
    expect(menu().style.left + menu().style.top + menu().style.right + menu().style.bottom).toBe('')
  })

  it('is left out of a picture of the page (Release 3): the mark is on the menu inside the sheet too', () => {
    openMenu()
    expect(menu().hasAttribute('data-report-skip')).toBe(true)
    expect(screen.getByRole('dialog', { name: 'Help' }).contains(document.querySelector('[data-report-skip]'))).toBe(true)
  })

  it('on a phone there is no "Keyboard shortcuts" row', () => {
    narrow({ phone: true })
    dropShortcuts = registerShortcutsHost(() => {})
    openMenu()
    expect(rowKeys()).toEqual(['problem', 'idea', 'question', 'search', 'tours', 'reports', 'whats-new'])
  })

  it('a member without a plan: "Tell us", "Your reports" and "What\'s new" only', () => {
    mockPaid = false
    openMenu()
    expect(groupKeys()).toEqual(['tell', 'reports'])
    expect(rowKeys()).toEqual(['problem', 'idea', 'question', 'reports', 'whats-new'])
  })

  it('a row works the same: the report kind, then closed', () => {
    const onReport = vi.fn()
    openMenu({ onReport })
    fireEvent.click(row('Ask a question'))
    expect(onReport).toHaveBeenCalledWith('question')
    expect(screen.queryByRole('dialog', { name: 'Help' })).toBeNull()
  })

  it('"Your reports" goes to /support, with the unread count beside it', () => {
    openMenu({ unread: 1 })
    expect(menu().querySelector('[data-help-unread]').textContent).toBe('1 new reply')
    fireEvent.click(row('Your reports, 1 new reply'))
    expect(screen.getByTestId('where').textContent).toBe('/support')
  })
})
