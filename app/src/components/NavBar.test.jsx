import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { vi, describe, test, expect, afterEach } from 'vitest'
import { SWRConfig } from 'swr'
import { renderWithProviders, screen, fireEvent, waitFor, cleanup } from '../test-utils'
import NavBar, { NAV_ITEMS } from './NavBar'
import { OPEN_FEEDBACK_EVENT } from './feedbackDoor'
import { HELP_MENU_EVENT } from './help/helpMenuRows'
import { uiconSvgString } from './ui/UIcon'

/** The shapes the icon set draws for `name` (the registry's own markup, stroked in currentColor). */
const glyphShapes = (name) => {
  const host = document.createElement('div')
  host.innerHTML = uiconSvgString(name)
  return host.querySelector('svg')?.innerHTML
}

test('no free tier: every nav entry, the Morning Wire included, is locked to upgrade', () => {
  // Owner ruling 2026-10-02 (TERM-081 / OI-12), "everything is paywall". Until
  // then the Wire was the one free page and linked to itself here. Paid tools
  // are still not hidden from a non-paid member — they render dimmed + locked
  // and route to /subscribe so the member can see what Pro unlocks.
  renderWithProviders(<NavBar />)
  expect(screen.getByTestId('nav-sidebar')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: /morning wire — unlock with pro/i })).toHaveAttribute('href', '/subscribe')
  // DERIVED, not a hand-picked sample: every declared item that renders.
  // (/community is dark-launched and renders nothing until enabled; /support has no row of its own since
  // 2026-12-23: the Help row opens the menu that leads to it, and that row is never locked. See "the Help row".)
  const rendered = NAV_ITEMS.filter((i) => i.to !== '/community' && i.to !== '/support')
  expect(rendered.length).toBeGreaterThan(5)
  for (const item of rendered) {
    const link = screen.getByRole('link', { name: `${item.label} — unlock with Pro` })
    expect(link, `${item.to} is reachable without a paid plan`).toHaveAttribute('href', '/subscribe')
  }
  expect(screen.queryByRole('link', { name: /^morning wire$/i })).toBeNull()
  // Settings is paid-only too (2026-07-19) — locked to upgrade for free users
  expect(screen.getByRole('link', { name: /settings — unlock with pro/i })).toHaveAttribute('href', '/subscribe')
})

test('active link has active class (paid member)', async () => {
  vi.stubGlobal('fetch', vi.fn((url) => Promise.resolve({
    ok: true, status: 200,
    json: () => Promise.resolve(String(url).startsWith('/api/auth/me')
      ? { user: { id: 1, email: 'p@local', role: 'admin', email_verified: true }, plan: 'lifetime' }
      : {}),
  })))
  try {
    renderWithProviders(<NavBar />, { route: '/morning-wire' })
    const wireLink = await screen.findByRole('link', { name: /^morning wire$/i })
    expect(wireLink).toHaveAttribute('href', '/morning-wire')
    expect(wireLink.className).toMatch(/active/)
  } finally {
    vi.unstubAllGlobals()
  }
})

test('Flow Scoreboard is reachable from the nav, not only from a dashboard tile', () => {
  // /flow-scoreboard has been a live, working route (restored 2026-08-09,
  // railed by lostDoors.route.test.jsx) with no nav entry — the dashboard
  // tile was its only discoverable path. readFileSync(new URL(...)) throws
  // on this Windows/vitest setup, so use the established fileURLToPath +
  // dirname/join pattern (see AlertBell.delivery.test.jsx).
  const here = dirname(fileURLToPath(import.meta.url))
  const src = readFileSync(join(here, 'NavBar.jsx'), 'utf8')
  expect(src).toContain("to: '/flow-scoreboard'")
})

test('a visible Search trigger (2026-09-03 discoverability slice) calls onOpenPalette on click', () => {
  const onOpenPalette = vi.fn()
  renderWithProviders(<NavBar onOpenPalette={onOpenPalette} />)
  const trigger = screen.getByLabelText('Search — Ctrl+K')
  expect(trigger).toBeInTheDocument()
  fireEvent.click(trigger)
  expect(onOpenPalette).toHaveBeenCalledTimes(1)
})

test('the Search trigger is a plain button, not a nav route — it never navigates', () => {
  // Regression guard: this must stay a button that opens the SAME global
  // palette, never grow its own href/route (that would be a second surface).
  renderWithProviders(<NavBar onOpenPalette={() => {}} />)
  const trigger = screen.getByLabelText('Search — Ctrl+K')
  expect(trigger.tagName).toBe('BUTTON')
  expect(trigger).not.toHaveAttribute('href')
})

// V19: "keep classic calendar" (Boards menu) must reach the menu's UCT Terminal entry, which
// graduated to `/terminal` and so went round the `/calendar` route that honoured the choice.
// Fresh SWR cache per render: the auth and preferences answers differ between these cases.
function stubMember({ cohorts, keepCalendar }) {
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    let body = {}
    if (u.startsWith('/api/auth/me')) {
      body = { user: { id: 1, email: 'p@local', role: 'member', email_verified: true }, plan: 'pro', cohorts }
    } else if (u.startsWith('/api/auth/preferences')) {
      body = keepCalendar === undefined ? {} : {
        terminal_boards: JSON.stringify({ v: 1, boards: [], presets: {}, favorites: [], keepCalendar }),
      }
    }
    return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, json: () => Promise.resolve(body) })
  }))
}

async function terminalEntryHref() {
  renderWithProviders(<SWRConfig value={{ provider: () => new Map() }}><NavBar /></SWRConfig>)
  const link = await screen.findByRole('link', { name: /^uct terminal$/i })
  return link
}

test('V19: a member who kept the classic calendar gets it from the UCT Terminal entry', async () => {
  stubMember({ cohorts: ['terminal-next'], keepCalendar: true })
  try {
    const link = await terminalEntryHref()
    await waitFor(() => expect(link).toHaveAttribute('href', '/calendar'))
  } finally {
    vi.unstubAllGlobals()
  }
})

test('V19: a member who did not tick it still opens the terminal from the entry', async () => {
  stubMember({ cohorts: ['terminal-next'], keepCalendar: false })
  try {
    const link = await terminalEntryHref()
    // Let the preferences answer land before asserting it changed nothing.
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/auth/preferences'))
    await new Promise((r) => setTimeout(r, 0))
    expect(link).toHaveAttribute('href', '/terminal')
  } finally {
    vi.unstubAllGlobals()
  }
})

test('V19: a kept-calendar member on /terminal still sees the entry lit', async () => {
  stubMember({ cohorts: ['terminal-next'], keepCalendar: true })
  window.history.pushState({}, '', '/terminal')
  try {
    const link = await terminalEntryHref()
    await waitFor(() => expect(link).toHaveAttribute('href', '/calendar'))
    expect(link.className).toMatch(/active/)
  } finally {
    window.history.pushState({}, '', '/')
    vi.unstubAllGlobals()
  }
})

// A trade's, a stock's and a day's own page stand at /journal-2-0/…: the menu named no place at all there (2026-12-29).
test.each(['/journal-2-0/trade/t1', '/journal-2-0/position/PLTR', '/journal-2-0/calendar/2026-12-23'])('on %s the Journal is lit, and nothing else', async (path) => {
  window.history.pushState({}, '', path)
  stubMember({ cohorts: [], keepCalendar: false })
  try {
    renderNav()
    await waitFor(() => expect(screen.getAllByRole('link').filter((a) => /active/.test(a.className)).map((a) => a.getAttribute('href'))).toEqual(['/journal']))
  } finally {
    window.history.pushState({}, '', '/')
    vi.unstubAllGlobals()
  }
})

// ── Trader Archive: lives in The Desk since 2026-10-28, so the sidebar has NO row for it ──────
// Not even with the archive switched on: the Desk's Archive tab is the one door.
function stubArchive({ plan, archiveOn }) {
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    const body = u.startsWith('/api/auth/me')
      ? { user: { id: 1, email: 'p@local', role: 'member', email_verified: true }, plan,
          ...(archiveOn === undefined ? {} : { wisdom_archive_enabled: archiveOn }) }
      : {}
    return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, json: () => Promise.resolve(body) })
  }))
}

function renderNav() {
  renderWithProviders(<SWRConfig value={{ provider: () => new Map() }}><NavBar /></SWRConfig>)
}

test('Trader Archive: the archive is not a sidebar route', () => {
  expect(NAV_ITEMS.some((i) => i.to === '/trader-archive')).toBe(false)
  expect(NAV_ITEMS.some((i) => i.to === '/desk')).toBe(true)              // control: its new home is
})

test.each([
  ['on', true],
  ['off', false],
  ['absent from the payload', undefined],
])('Trader Archive: no row at all while the archive flag is %s (paid member)', async (_l, archiveOn) => {
  stubArchive({ plan: 'pro', archiveOn })
  try {
    renderNav()
    // Control: the paid render has landed (a sibling paid row is an unlocked link) ...
    await screen.findByRole('link', { name: /^model book$/i })
    // ... and the archive row is absent, locked or not.
    expect(screen.queryByRole('link', { name: /trader archive/i })).toBeNull()
  } finally {
    vi.unstubAllGlobals()
  }
})

// Owner decision 2026-12-22 (App Store 3.1.1 / 3.1.3(b); top-tier audit round 2, R-1), superseding QA pass 2's
// "Not included in your current plan" row: the iPad app shows this rail in landscape, and there a locked row is LEFT
// OUT. No row, no lock badge, no plan name, no link to buy. The website keeps every locked row (the test above).
test('in the phone apps a locked rail row is not drawn at all, and no plan is named', () => {
  window.uctNative = { platform: 'ios', bridgeVersion: 3, capabilities: [], billingMode: 'none' }
  try {
    const { container } = renderWithProviders(<NavBar />)
    expect(screen.getByTestId('nav-sidebar')).toBeInTheDocument()
    for (const item of NAV_ITEMS) {
      expect(screen.queryByRole('link', { name: new RegExp(`^${item.label}`) }), item.to).toBeNull()
    }
    expect(screen.queryByRole('link', { name: /^settings/i })).toBeNull()
    expect(container.querySelector('a[href="/subscribe"]')).toBeNull()
    expect(container.querySelector('[aria-disabled="true"]')).toBeNull()
    expect(container.textContent).not.toMatch(/unlock with pro|not included|\bfree\b|\bpro\b/i)
    // the account card still opens Settings, without a plan name
    expect(screen.getByRole('link', { name: /^Account: / }).getAttribute('aria-label')).not.toMatch(/free|pro/i)
  } finally {
    delete window.uctNative
  }
})

// Lane AL (top-tier audit round 3, #3): the bell is not in this rail, so the rail carries its own door to /alerts.
test('the rail links a paid member to the alert center, outside the measured NAV_ITEMS', async () => {
  vi.stubGlobal('fetch', vi.fn((url) => Promise.resolve({
    ok: true, status: 200,
    json: () => Promise.resolve(String(url).startsWith('/api/auth/me')
      ? { user: { id: 1, email: 'p@local', role: 'admin', email_verified: true }, plan: 'lifetime' }
      : {}),
  })))
  try {
    renderWithProviders(<NavBar />, { route: '/charts' })
    const link = await screen.findByRole('link', { name: /^my alerts$/i })
    expect(link).toHaveAttribute('href', '/alerts')
    expect(NAV_ITEMS.some((i) => i.to === '/alerts'), 'a NAV_ITEMS route needs a viewport measurement').toBe(false)
  } finally {
    vi.unstubAllGlobals()
  }
})

// ── Release 2 (2026-12-23), spec B7a: the rail's Help row ─────────────────────────────────────────────────────────
// Support's link is gone from the footer. In its place: a button "Help" that opens the Help menu beside it, carries
// the unread-reply count, and is NEVER locked (a member without a plan reports a problem from here too).
describe('the Help row', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const src = readFileSync(join(here, 'NavBar.jsx'), 'utf8')
  const css = readFileSync(join(here, 'NavBar.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

  // who is signed in, and how many replies they have not opened
  function stub({ plan, role = 'member', unread = 0, signedIn = true } = {}) {
    vi.stubGlobal('fetch', vi.fn((url) => {
      const u = String(url)
      let body = {}
      if (u.startsWith('/api/auth/me')) body = signedIn ? { user: { id: 7, email: 'm@local.dev', role, email_verified: true }, plan } : {}
      else if (u.startsWith('/api/auth/tickets/unread-count')) body = { count: unread }
      return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, json: () => Promise.resolve(body) })
    }))
  }
  const show = (route = '/charts') => renderWithProviders(
    <SWRConfig value={{ provider: () => new Map() }}><NavBar /></SWRConfig>, { route },
  )
  const helpRow = () => document.querySelector('[data-help-row]')
  afterEach(() => { vi.unstubAllGlobals(); delete window.uctNative })

  const paidLanded = () => screen.findByRole('link', { name: /^model book$/i })
  const lockedLanded = () => screen.findByRole('link', { name: 'Model Book — unlock with Pro' })

  test('is a button named "Help" that opens a menu: not a link, no route of its own', async () => {
    stub({ plan: 'pro' })
    show()
    await paidLanded()
    const row = screen.getByRole('button', { name: 'Help' })
    expect(row).toBe(helpRow())
    expect(row.tagName).toBe('BUTTON')
    expect(row.getAttribute('type')).toBe('button')
    expect(row).not.toHaveAttribute('href')
    expect(row.getAttribute('aria-haspopup')).toBe('menu')
    expect(row.getAttribute('aria-expanded')).toBe('false')
    expect(row.textContent).toBe('Help')
    expect(row.querySelector('svg')).not.toBeNull()                     // it has an icon, like its neighbours
    // the icon is the Help glyph (a question mark in a ring), not the "i" of `info` it borrowed before the set had one
    expect(row.querySelector('svg').innerHTML).toBe(glyphShapes('help'))
    expect(glyphShapes('help')).not.toBe(glyphShapes('info'))           // CONTROL: the two glyphs are different drawings
  })

  test('takes the row class its neighbours have, so it is the same height and has the same hover and pill', async () => {
    stub({ plan: 'pro' })
    show()
    const alerts = await screen.findByRole('link', { name: /^my alerts$/i })
    const rowClasses = helpRow().className.split(/\s+/)
    const itemClass = alerts.className.split(/\s+/)[0]
    expect(itemClass).toMatch(/item/)
    expect(rowClasses).toContain(itemClass)
    // it sits in the footer cluster, right after Alerts
    expect(alerts.nextElementSibling).toBe(helpRow())
    // a button does not take the page's type by itself: the row says so
    expect(css).toMatch(/\.helpRow \{[^}]*font-family: inherit;[^}]*line-height: inherit;/)
    expect(css).toMatch(/\.helpRow \{[^}]*border: none;[^}]*background: none;/)
  })

  test.each([
    ['a member without a plan', { plan: 'free' }, lockedLanded],
    ['a member whose plan lapsed', { plan: null }, lockedLanded],
    ['a paid member', { plan: 'pro' }, paidLanded],
    ['an admin', { plan: null, role: 'admin' }, paidLanded],
  ])('is never locked: %s', async (_who, who, landed) => {
    stub(who)
    const { container } = show()
    await landed()                                                      // CONTROL: this member's rail has landed
    const row = helpRow()
    expect(row).not.toBeNull()
    expect(row.tagName).toBe('BUTTON')
    expect(row.className).not.toMatch(/locked/)
    expect(row.querySelector('[class*="lock"]')).toBeNull()
    expect(row).toHaveAccessibleName('Help')
    expect(row).not.toBeDisabled()
    // nothing named Help or Support sends anyone to the upgrade page
    expect(screen.queryByRole('link', { name: /^(help|support)\b/i })).toBeNull()
    expect([...container.querySelectorAll('a[href="/subscribe"]')].map((a) => a.getAttribute('aria-label')).filter((n) => /help|support/i.test(n || ''))).toEqual([])
  })

  test('is never locked: signed out, and in the phone apps (where locked rows are left out, Help stays)', () => {
    show()
    expect(helpRow().className).not.toMatch(/locked/)
    cleanup()
    window.uctNative = { platform: 'ios', bridgeVersion: 3, capabilities: [], billingMode: 'none' }
    show()
    expect(screen.queryByRole('link', { name: /^model book/i })).toBeNull()     // CONTROL: locked rows are left out here
    expect(screen.getByRole('button', { name: 'Help' })).toBe(helpRow())
  })

  test.each([
    ['a paid member', { plan: 'pro' }, paidLanded],
    ['a member without a plan', { plan: 'free' }, lockedLanded],
  ])('the footer has no Support link: %s', async (_who, who, landed) => {
    stub(who)
    const { container } = show()
    await landed()
    expect(screen.queryByRole('link', { name: /support/i })).toBeNull()
    expect(container.querySelector('a[href="/support"]')).toBeNull()
    expect(container.querySelector('a[href^="/support"]')).toBeNull()
    // NAV_ITEMS keeps the entry: page titles and the nav manifest read it
    expect(NAV_ITEMS.some((i) => i.to === '/support')).toBe(true)
  })

  test('a press asks the Help door for the menu, anchored to this row, as a toggle', async () => {
    stub({ plan: 'pro' })
    show()
    await paidLanded()
    const heard = []
    const on = (e) => heard.push(e.detail)
    window.addEventListener(OPEN_FEEDBACK_EVENT, on)
    try {
      fireEvent.click(helpRow())
      await waitFor(() => expect(heard).toHaveLength(1))
      expect(heard[0]).toEqual({ mode: 'menu', returnTo: helpRow(), toggle: true })
    } finally {
      window.removeEventListener(OPEN_FEEDBACK_EVENT, on)
    }
  })

  test.each([
    [1, '1', 'Help, 1 new reply'],
    [2, '2', 'Help, 2 new replies'],
    [9, '9', 'Help, 9 new replies'],
    [12, '9+', 'Help, 12 new replies'],
  ])('%i unread: the badge reads "%s" and the row is named "%s"', async (unread, badge, name) => {
    stub({ plan: 'pro', unread })
    show()
    const mark = await waitFor(() => {
      const el = document.querySelector('[data-support-unread]')
      expect(el).not.toBeNull()
      return el
    })
    expect(helpRow().contains(mark)).toBe(true)
    expect(mark.textContent).toBe(badge)
    expect(mark.getAttribute('aria-hidden')).toBe('true')               // the count is in the row's name, read once
    expect(helpRow()).toHaveAccessibleName(name)
    expect(screen.getByRole('button', { name })).toBe(helpRow())
    // the badge is the same pill, in the same place, as the Journal's and the Community's
    expect(mark.className).toMatch(/compassBadge/)
    expect(helpRow().lastElementChild).toBe(mark)
  })

  test('nothing unread: no badge, and the name is just "Help"', async () => {
    stub({ plan: 'pro', unread: 0 })
    show()
    await paidLanded()
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/auth/tickets/unread-count'))
    await new Promise((r) => setTimeout(r, 0))
    expect(document.querySelector('[data-support-unread]')).toBeNull()
    expect(helpRow()).toHaveAccessibleName('Help')
  })

  test('a member without a plan sees their unread replies too', async () => {
    stub({ plan: 'free', unread: 3 })
    show()
    await waitFor(() => expect(helpRow()).toHaveAccessibleName('Help, 3 new replies'))
  })

  test('aria-expanded and the held-open rail follow the menu this row opened, by the menu\'s own event', async () => {
    stub({ plan: 'pro' })
    show()
    await paidLanded()
    const nav = screen.getByTestId('nav-sidebar')
    const say = (open, returnTo) => fireEvent(window, new CustomEvent(HELP_MENU_EVENT, { detail: { open, returnTo } }))
    expect(nav.className).not.toMatch(/navHeld/)

    say(true, helpRow())
    expect(helpRow().getAttribute('aria-expanded')).toBe('true')
    expect(nav.className).toMatch(/navHeld/)                             // the rail stays as wide as it was pressed
    expect(helpRow().className).toMatch(/active/)                        // and the row is lit while its menu is open

    say(false, helpRow())
    expect(helpRow().getAttribute('aria-expanded')).toBe('false')
    expect(nav.className).not.toMatch(/navHeld/)
    expect(helpRow().className).not.toMatch(/active/)

    // a menu some other control opened (a page's own "?") is not this row's
    say(true, document.createElement('button'))
    expect(helpRow().getAttribute('aria-expanded')).toBe('false')
    expect(nav.className).not.toMatch(/navHeld/)
    say(true, null)
    expect(helpRow().getAttribute('aria-expanded')).toBe('false')
  })

  test('the event name written out in NavBar.jsx is the one the menu fires', () => {
    expect(src).toContain(`const HELP_MENU_EVENT = '${HELP_MENU_EVENT}'`)
    // and the rail imports nothing from the lazy help chunk (Release 2 spec E6): only the door
    expect(src).not.toMatch(/from '\.\/help\//)
    expect(src).toMatch(/import \{ openFeedback \} from '\.\/feedbackDoor'/)
  })

  test('on the Support page the Help row is lit, as a page\'s own row is; elsewhere it is not', async () => {
    stub({ plan: 'pro' })
    show('/support')
    await paidLanded()
    expect(helpRow().className).toMatch(/active/)
    expect(helpRow().getAttribute('aria-expanded')).toBe('false')
    cleanup()
    show('/charts')
    await paidLanded()
    expect(helpRow().className).not.toMatch(/active/)
  })

  // The rail folds to 60px when the pointer leaves it. While the Help menu is open beside it, it must not: each
  // rule that opens the rail on hover has a twin for the held state.
  test('every rule that opens the rail on hover has a held-open twin', () => {
    const rules = [...css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)].map((m) => ({ parts: m[1].split(',').map((s) => s.trim()).filter(Boolean), body: m[2] }))
    const hoverRules = rules.filter((r) => r.parts.some((p) => p.startsWith('.nav:hover')))
    expect(hoverRules.length).toBeGreaterThanOrEqual(5)                  // NON-VACUITY: the walk found them
    const missing = []
    for (const r of hoverRules) {
      if (/^\s*display:\s*none;?\s*$/.test(r.body)) continue             // a rule that only hides needs no twin
      for (const p of r.parts.filter((x) => x.startsWith('.nav:hover'))) {
        const twin = p.replace('.nav:hover', '.navHeld')
        if (p === '.nav:hover' && !r.parts.includes(twin)) {
          // the rail's own hover block carries the hover-intent delay, which the held state must not: its twin is a
          // block of its own with the same size
          const held = rules.find((x) => x.parts.length === 1 && x.parts[0] === '.navHeld')
          const size = (b) => [/width:\s*([^;]+);/.exec(b)?.[1], /align-items:\s*([^;]+);/.exec(b)?.[1]].join('|')
          if (!held || size(held.body) !== size(r.body)) missing.push(p)
          else if (/transition/.test(held.body)) missing.push(`${p} (the held rail must open at once)`)
          continue
        }
        if (!r.parts.includes(twin)) missing.push(p)
      }
    }
    expect(missing).toEqual([])
  })
})
