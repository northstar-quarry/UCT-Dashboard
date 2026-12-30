// The Help menu for a keyboard and a screen reader (Release 2 spec B6).
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetSheetHistory } from '../mobile/useSheetHistory'
import { registerShortcutsHost } from '../feedbackDoor'
import { MQ } from '../../styles/breakpoints'

let mockPaid = true
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' }, isPaid: mockPaid }) }))
vi.mock('../../pages/journal-2-0/components/notebook/onboarding/gettingStartedPref', () => ({ checklistEnabled: () => true }))
// "What's new" (Release 6): what its hook answers is set here, so this file reads nothing over the network.
let mockNews = null
vi.mock('./useWhatsNew', () => ({ default: () => mockNews }))
const quietNews = (o) => ({ weeks: [], latest: null, unread: false, state: 'ready', markSeen: () => false, retry: () => {}, ...o })

import HelpMenu from './HelpMenu'
import styles from './HelpMenu.module.css'

/** A file beside this test, as a path (jsdom's URL is not the one node:fs takes). */
const beside = (name) => fileURLToPath(new URL(name, import.meta.url).href)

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
beforeEach(() => { mockPaid = true; mockNews = quietNews(); __resetSheetHistory(); wide(); dropShortcuts = registerShortcutsHost(() => {}) })
afterEach(() => { cleanup(); dropShortcuts?.(); dropShortcuts = null; restoreWindow(); document.body.style.overflow = '' })

function Page({ unread = 0, onCloseSpy, onReport = () => {} }) {
  const [open, setOpen] = useState(false)
  const [opener, setOpener] = useState(null)
  return (
    <MemoryRouter initialEntries={['/charts']}>
      <button ref={setOpener} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>Help</button>
      <input aria-label="Page field" />
      {open && (
        <HelpMenu returnTo={opener} anchored unread={unread}
          onReport={(kind) => { onReport(kind); setOpen(false) }}
          onClose={() => { onCloseSpy?.(); setOpen(false) }} />
      )}
    </MemoryRouter>
  )
}
function openMenu(props) {
  render(<Page {...props} />)
  const opener = screen.getByRole('button', { name: 'Help' })
  opener.focus()
  fireEvent.click(opener)
  return opener
}
const menu = () => screen.getByRole('menu', { name: 'Help' })
const items = () => within(menu()).getAllByRole('menuitem')
const names = () => items().map((el) => el.getAttribute('aria-label') || el.textContent)
const focused = () => document.activeElement?.getAttribute('data-help-item')
const press = (key, opts) => fireEvent.keyDown(document.activeElement, { key, ...opts })

describe('what it is', () => {
  it('a menu named "Help", upright, whose rows are real buttons with role menuitem', () => {
    openMenu()
    expect(menu().getAttribute('aria-orientation')).toBe('vertical')
    expect(items().length).toBe(8)
    for (const el of items()) {
      expect(el.tagName).toBe('BUTTON')
      expect(el.getAttribute('type')).toBe('button')
    }
  })

  it('two groups, each named by the label a sighted member reads', () => {
    openMenu()
    const groups = within(menu()).getAllByRole('group')
    expect(groups.map((g) => g.getAttribute('data-help-group'))).toEqual(['tell', 'help'])
    for (const g of groups) {
      const label = document.getElementById(g.getAttribute('aria-labelledby'))
      expect(label, g.getAttribute('data-help-group')).toBeTruthy()
      expect(g.contains(label)).toBe(true)
      // the labels are not rows: the arrow keys never stop on one
      expect(label.closest('[role="menuitem"]')).toBeNull()
    }
    expect(screen.getByRole('group', { name: 'Tell us' })).toBe(groups[0])
    expect(screen.getByRole('group', { name: 'Help' })).toBe(groups[1])
  })

  it('⛔ "Your reports" is a row, not a group: a group named by its first row was read out twice', () => {
    openMenu()
    expect(screen.queryByRole('group', { name: /Your reports/ })).toBeNull()
    const wrap = menu().querySelector('[data-help-group="reports"]')
    expect(wrap).toBeTruthy()
    expect(wrap.hasAttribute('role')).toBe(false)
    expect(wrap.hasAttribute('aria-labelledby')).toBe(false)
    expect(wrap.hasAttribute('aria-label')).toBe(false)
    // the row is still there, still a menu item, and is the only thing that says the words
    const row = wrap.querySelector('[data-help-item="reports"]')
    expect(row.getAttribute('role')).toBe('menuitem')
    expect(row).toHaveAccessibleName('Your reports')
    // "What's new" (Release 6) sits under the same hairline, after it: two rows, and still no label of the wrapper's
    expect([...wrap.querySelectorAll('[role="menuitem"]')].map((el) => el.getAttribute('data-help-item'))).toEqual(['reports', 'whats-new'])
    expect(wrap.querySelectorAll('[id]')).toHaveLength(0)
    // and every row of the menu is still reached: 8 of them, these two last
    expect(items().at(-2)).toBe(row)
    expect(items().at(-1)).toBe(wrap.querySelector('[data-help-item="whats-new"]'))
  })

  it('a member without a plan: one named group, and the reports row under it', () => {
    mockPaid = false
    openMenu()
    expect(within(menu()).getAllByRole('group').map((g) => g.getAttribute('data-help-group'))).toEqual(['tell'])
    expect(screen.getByRole('group', { name: 'Tell us' })).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Help' })).toBeNull()
    expect(screen.queryByRole('group', { name: /Your reports/ })).toBeNull()
    expect(screen.getByRole('menuitem', { name: 'Your reports' })).toBeTruthy()
  })
})

describe('the unread count is in the row\'s name', () => {
  it.each([
    [0, 'Your reports'],
    [1, 'Your reports, 1 new reply'],
    [2, 'Your reports, 2 new replies'],
    [12, 'Your reports, 12 new replies'],
  ])('%i unread: "%s"', (unread, name) => {
    openMenu({ unread })
    const el = menu().querySelector('[data-help-item="reports"]')
    expect(el).toHaveAccessibleName(name)
    expect(screen.getByRole('menuitem', { name })).toBe(el)
  })

  it('the gold count beside it is for the eye only: it is not read a second time', () => {
    openMenu({ unread: 2 })
    const mark = menu().querySelector('[data-help-unread]')
    expect(mark.textContent).toBe('2 new replies')
    expect(mark.getAttribute('aria-hidden')).toBe('true')
  })

  it('the shortcut hint is not part of the row\'s name; the row declares the keys instead', () => {
    openMenu()
    const el = menu().querySelector('[data-help-item="problem"]')
    expect(el).toHaveAccessibleName('Report a problem')
    expect(el.getAttribute('aria-keyshortcuts')).toMatch(/^(Control|Meta)\+Shift\+U$/)
    expect(menu().querySelector('[data-help-item="idea"]').hasAttribute('aria-keyshortcuts')).toBe(false)
  })
})

describe('"What\'s new": the row\'s name, its dot and its icon', () => {
  it('with nothing new the row is named "What\'s new" and carries no dot', () => {
    openMenu()
    const el = menu().querySelector('[data-help-item="whats-new"]')
    expect(el).toHaveAccessibleName('What’s new')
    expect(screen.getByRole('menuitem', { name: 'What’s new' })).toBe(el)
    expect(el.querySelector('[data-help-new]')).toBeNull()
  })

  it('with a published week not opened yet the name says so, and the gold dot is for the eye only', () => {
    mockNews = quietNews({ latest: '2026-12-21', unread: true })
    openMenu()
    const el = menu().querySelector('[data-help-item="whats-new"]')
    expect(el).toHaveAccessibleName('What’s new, new since you last looked')
    const dot = el.querySelector('[data-help-new]')
    expect(dot).toBeTruthy()
    expect(dot.getAttribute('aria-hidden')).toBe('true')
    expect(dot.textContent).toBe('')
    // it is not the reports row's count
    expect(menu().querySelector('[data-help-unread]')).toBeNull()
  })

  it('no row draws an icon: the menu is words, and the gold dot is the one mark', () => {
    mockNews = quietNews({ latest: '2026-12-21', unread: true })
    openMenu()
    expect(menu().querySelectorAll('[role="menuitem"] svg')).toHaveLength(0)
    expect(menu().querySelector('[data-help-item="whats-new"] [data-help-new]')).toBeTruthy()
  })

  it('the row says it opens a dialog; so does "Search help", and no other row does', () => {
    openMenu()
    expect(items().filter((el) => el.hasAttribute('aria-haspopup')).map((el) => el.getAttribute('data-help-item'))).toEqual(['search', 'whats-new'])
    for (const key of ['search', 'whats-new']) {
      expect(menu().querySelector(`[data-help-item="${key}"]`).getAttribute('aria-haspopup')).toBe('dialog')
    }
  })
})

describe('by keyboard', () => {
  it('opening it puts focus on the first row', () => {
    openMenu()
    expect(focused()).toBe('problem')
  })

  it('ArrowDown and ArrowUp walk the rows across the groups, and wrap at both ends', () => {
    openMenu()
    const order = ['problem', 'idea', 'question', 'search', 'shortcuts', 'tours', 'reports', 'whats-new']
    for (const next of order.slice(1)) { press('ArrowDown'); expect(focused()).toBe(next) }
    press('ArrowDown')
    expect(focused()).toBe('problem')                    // wrapped to the top
    press('ArrowUp')
    expect(focused()).toBe('whats-new')                  // wrapped to the foot
    press('ArrowUp')
    expect(focused()).toBe('reports')
  })

  it('Home and End jump to the first and the last row', () => {
    openMenu()
    press('End')
    expect(focused()).toBe('whats-new')
    press('Home')
    expect(focused()).toBe('problem')
  })

  it('the arrow keys do not scroll the page behind', () => {
    openMenu()
    for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End']) {
      expect(fireEvent.keyDown(document.activeElement, { key }), key).toBe(false)     // default prevented
    }
  })

  it('Escape closes it once and puts focus back on the opener', () => {
    const onCloseSpy = vi.fn()
    const opener = openMenu({ onCloseSpy })
    press('ArrowDown')
    press('Escape')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(onCloseSpy).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(opener)
    expect(opener.getAttribute('aria-expanded')).toBe('false')
  })

  it('Escape is the menu\'s own: it does not reach a listener on the page behind (a dialog under it stays open)', () => {
    const behind = vi.fn()
    document.addEventListener('keydown', behind)
    try {
      openMenu()
      press('Escape')
      expect(behind).not.toHaveBeenCalled()
    } finally {
      document.removeEventListener('keydown', behind)
    }
  })

  it('Tab closes it and leaves focus on the opener, in either direction', () => {
    for (const shiftKey of [false, true]) {
      const opener = openMenu()
      press('Tab', { shiftKey })
      expect(screen.queryByRole('menu')).toBeNull()
      expect(document.activeElement).toBe(opener)
      cleanup()
    }
  })

  it('Enter on a row is a press of it (a real button): the report kind goes out and focus is back on the opener', () => {
    const onReport = vi.fn()
    const opener = openMenu({ onReport })
    press('ArrowDown')
    fireEvent.click(document.activeElement)               // what Enter or Space does on a button
    expect(onReport).toHaveBeenCalledWith('idea')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('a member who pressed something else keeps that focus when the menu closes', () => {
    openMenu()
    const field = screen.getByLabelText('Page field')
    fireEvent.pointerDown(field)
    field.focus()
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(field)
  })

  it('the menu listens on itself, never on the document, for keys', () => {
    const src = readFileSync(beside('./HelpMenu.jsx'), 'utf8')
    expect(src).not.toMatch(/addEventListener\(\s*['"]key(down|up|press)['"]/)
    expect(src).toMatch(/onKeyDown=\{onKeyDown\}/)
    // and so does the "What's new" list that takes the rows' place
    expect(src).toMatch(/onKeyDown=\{onViewKeyDown\}/)
  })
})

describe('1024 and narrower: the sheet', () => {
  beforeEach(() => narrow())

  it('is a dialog named by its title "Help", holding the same named menu and groups', () => {
    openMenu({ unread: 2 })
    const sheet = screen.getByRole('dialog', { name: 'Help' })
    expect(within(sheet).getByRole('heading', { name: 'Help', level: 2 })).toBeTruthy()            // the title it shows
    expect(within(sheet).getByRole('menu', { name: 'Help' })).toBeTruthy()
    expect(within(sheet).getByRole('group', { name: 'Tell us' })).toBeTruthy()
    expect(names()).toEqual([
      'Report a problem', 'Share an idea', 'Ask a question', 'Search help', 'Keyboard shortcuts', 'Tours', 'Your reports, 2 new replies',
      'What’s new',
    ])
    // no key hint to read on a touch screen, and no keys declared
    expect(menu().querySelector('[data-help-item="problem"]').hasAttribute('aria-keyshortcuts')).toBe(false)
  })

  it('Escape closes the sheet and focus is back on the opener', () => {
    const onCloseSpy = vi.fn()
    const opener = openMenu({ onCloseSpy })
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Help' })).toBeNull()
    expect(onCloseSpy).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(opener)
  })

  // It stood on the app's own card there, a shade darker than the report sheet it opens (2026-12-28).
  it('opened from the Journal it is the same panel in the member\'s theme, and the plain graphite one everywhere else', () => {
    const marked = () => screen.getByRole('dialog', { name: 'Help' }).parentElement.getAttribute('data-menus')
    openMenu()
    expect(marked()).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Help' }).className).toContain(styles.sheet)
    cleanup()
    document.documentElement.setAttribute('data-journal-page', '')
    try {
      openMenu()
      expect(marked()).toBe('theme')
      expect(screen.getByRole('dialog', { name: 'Help' }).className).toContain(styles.sheet)
    } finally { document.documentElement.removeAttribute('data-journal-page') }
  })

  it('the arrow keys still walk the rows', () => {
    openMenu()
    menu().querySelector('[data-help-item="problem"]').focus()
    press('ArrowDown')
    expect(focused()).toBe('idea')
    press('End')
    expect(focused()).toBe('whats-new')
  })
})

describe('the stylesheet', () => {
  const css = readFileSync(beside('./HelpMenu.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

  it('the popover is 248 wide and never wider than the window', () => {
    expect(css).toMatch(/\.menu \{[^}]*width: 248px;[^}]*max-width: calc\(100vw - 16px\)/)
  })

  it('a row is a finger\'s height at 1024 and narrower, and on any coarse pointer', () => {
    expect(css).toMatch(/@media \(max-width: 1024px\) \{\s*\.item \{[^}]*min-height: var\(--tap-min\)/)
    expect(css).toMatch(/@media \(pointer: coarse\) \{\s*\.item \{ min-height: var\(--tap-min\); \}/)
  })

  it('a focused row has a ring a keyboard can follow, and it is an outline that works', () => {
    const rule = /\.item:focus-visible \{([^}]*)\}/.exec(css)?.[1] || ''
    expect(rule).toMatch(/outline: 2px solid var\(--signature-dim\)/)
    expect(rule).not.toMatch(/outline:[^;]*var\(--focus-ring/)
    expect(css).not.toMatch(/\.item[^{]*\{[^}]*outline: (none|0)\b/)
  })

  it('only the two canonical breakpoints, and nothing that animates in a loop', () => {
    const widths = [...css.matchAll(/(?:max|min)-width:\s*(\d+)px/g)].map((m) => Number(m[1]))
    expect(widths.filter((w) => w !== 640 && w !== 1024)).toEqual([])
    expect(css).not.toMatch(/infinite|@keyframes/)
    expect(css).toMatch(/prefers-reduced-motion: reduce/)
  })

  it('the sheet is the report panel\'s graphite, whatever the app theme (opened from the Journal it wears the member\'s)', () => {
    const rule = /\.sheet\.sheet \{([^}]*)\}/.exec(css)?.[1] || ''
    expect(rule).toMatch(/--bg-surface: var\(--signature-panel\)/)
    expect(rule).toMatch(/background: var\(--signature-panel\)/)
    expect(rule).toMatch(/color-scheme: var\(--pick-scheme, dark\)/)
  })

  it('gold is used once: the unread mark (a reply, or a week of "What\'s new" not opened yet)', () => {
    const gold = css.split('\n').filter((l) => /--ut-gold/.test(l))
    expect(gold).toHaveLength(1)
    expect(gold[0]).toMatch(/^\.unread::before/)
    // no row has an icon to colour (the sparkle went 2026-12-26), and nothing here is green
    expect(css).not.toMatch(/\.itemIcon/)
    expect(css).not.toMatch(/--set-good|--gain|green/)
  })

  it('with the list open the popover is wider, and neither it nor the sheet\'s body scrolls as a whole', () => {
    const pop = /\.viewMenu \{([^}]*)\}/.exec(css)?.[1] || ''
    expect(pop).toMatch(/width: 340px/)
    expect(pop).toMatch(/overflow: hidden/)
    expect(pop).toMatch(/display: flex; flex-direction: column/)
    const body = /\.sheetBodyView\.sheetBodyView \{([^}]*)\}/.exec(css)?.[1] || ''
    expect(body).toMatch(/overflow: hidden/)
    expect(body).toMatch(/display: flex; flex-direction: column/)
    // the popover rule comes after .menu, which it overrides
    expect(css.indexOf('.viewMenu {')).toBeGreaterThan(css.indexOf('.menu {'))
  })
})
