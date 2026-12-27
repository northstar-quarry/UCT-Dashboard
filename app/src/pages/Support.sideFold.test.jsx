// The Support page's side column, 2026-12-27. On the live site its three lists (new tours, walkthroughs, what the
// Notebook can do) ran twenty-odd rows each, and the column ended about 1,500 px below the page's own content. A long
// list now shows its first rows and keeps the rest behind "Show all N". Every row stays in the page (find-in-page
// reaches it, and the tests of those lists still count every row).
// The page also holds the first-run stage, so a one-time tip cannot sit on its Send button.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { AuthContext } from '../context/AuthContext'
import { __resetNotebookFlags, latchNotebookFlags } from './journal-2-0/lib/offline/notebookFlags'
import { CAPABILITY_PREVIEW, PREVIEW_COPY } from './journal-2-0/components/notebook/onboarding/capabilityList'
import { isFirstRunStageHeld } from '../components/firstRun/firstRunStage'

// Eight made-up tours on a flag no real tour is gated on (the way Support.whatsNew.test.jsx does it), beside the base tour.
const TOUR_FLAG = 'notebook_voice_notes_enabled'
vi.mock('./journal-2-0/components/notebook/onboarding/tourRegistry', async (importOriginal) => {
  const real = await importOriginal()
  const FAKE = [
    ...real.TOUR_REGISTRY.filter((t) => t.id === real.BASE_TOUR_ID),
    ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
      id: 'fold-' + n, flag: 'notebook_voice_notes_enabled', title: 'Made-up tour ' + n, replayable: true, load: async () => ({}),
    })),
  ]
  return { ...real, TOUR_REGISTRY: FAKE, replayableTours: () => FAKE.filter((t) => t.replayable) }
})

const { default: Support, NotebookCapabilitiesSection, SIDE_ROWS_SHOWN } = await import('./Support')

const SWITCH = { notebook_onboarding_enabled: true, notebook_getting_started_enabled: true, notebook_task_reminders_enabled: false }
const armed = (n) => Object.fromEntries(
  [...new Set(CAPABILITY_PREVIEW.map((c) => c.flag))].filter((f) => f !== TOUR_FLAG).slice(0, n).map((f) => [f, true]),
)

beforeEach(() => {
  __resetNotebookFlags()
  window.localStorage.clear()
  global.fetch = vi.fn(async (url) => {
    if (url === '/api/auth/preferences') return { ok: true, json: async () => ({}) }
    if (url === '/api/auth/faq-votes') return { ok: true, json: async () => ({ votes: [] }) }
    if (url === '/api/auth/tickets') return { ok: true, json: async () => [] }
    if (url === '/api/support/status') return { ok: true, json: async () => ({ status: 'operational', components: [] }) }
    return { ok: false, json: async () => ({}) }
  })
})
afterEach(() => { cleanup(); __resetNotebookFlags(); vi.restoreAllMocks() })

function renderSupport() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <AuthContext.Provider value={{ user: { id: 'u1', email: 'm@local.dev' }, plan: 'pro', isPaid: true }}>
        <MemoryRouter initialEntries={['/support']}>
          <Routes><Route path="/support" element={<Support />} /></Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    </SWRConfig>,
  )
}
const fold = (root) => root.querySelector('details[data-side-more]')
const titles = (list) => [...list.children].map((li) => li.firstChild.textContent)
const openIt = (details) => { details.open = true; fireEvent(details, new Event('toggle')) }

describe('a long list beside the page', () => {
  it('shows five rows; the rest are in the page, behind "Show all N"', () => {
    expect(SIDE_ROWS_SHOWN).toBe(5)
  })

  it('new tours: five showing, three behind "Show all 8 tours", shut until asked', async () => {
    latchNotebookFlags({ ...SWITCH, [TOUR_FLAG]: true })
    renderSupport()
    const section = await screen.findByRole('region', { name: 'New tours for you' }, { timeout: 3000 })
    const more = fold(section)
    expect(more.open).toBe(false)
    expect(more.querySelector('summary').textContent).toBe('Show all 8 tours')
    const lists = section.querySelectorAll('ul')
    expect(lists).toHaveLength(2)
    expect(titles(lists[0])).toEqual([1, 2, 3, 4, 5].map((n) => 'Made-up tour ' + n))
    expect(more.contains(lists[0])).toBe(false)
    expect(titles(lists[1])).toEqual([6, 7, 8].map((n) => 'Made-up tour ' + n))
    expect(more.contains(lists[1])).toBe(true)
    // every row is still a row of the section, each with its Start
    expect(within(section).getAllByRole('listitem')).toHaveLength(8)
    expect(within(section).getAllByRole('link').map((a) => a.textContent)).toEqual(Array(8).fill('Start'))
  })

  it('walkthroughs: the base tour and four more showing, "Show all 9 tours" for the rest', async () => {
    latchNotebookFlags({ ...SWITCH, [TOUR_FLAG]: true })
    renderSupport()
    const block = (await screen.findByRole('heading', { level: 2, name: 'Walkthroughs' }, { timeout: 3000 })).parentElement
    expect(fold(block).querySelector('summary').textContent).toBe('Show all 9 tours')
    const lists = block.querySelectorAll('ul')
    expect(lists[0].children).toHaveLength(5)
    expect(lists[1].children).toHaveLength(4)
  })

  it('opened, the button is gone from view, so focus goes to the first thing it showed', async () => {
    latchNotebookFlags({ ...SWITCH, [TOUR_FLAG]: true })
    renderSupport()
    const section = await screen.findByRole('region', { name: 'New tours for you' }, { timeout: 3000 })
    const more = fold(section)
    more.querySelector('summary').focus()
    openIt(more)
    expect(document.activeElement).toBe(within(more).getAllByRole('link')[0])
    expect(document.activeElement.getAttribute('aria-label')).toBe('Start the Made-up tour 6 tour')
  })

  it('what the Notebook can do: rows with nothing to press, so the list itself takes the focus', () => {
    const flags = armed(9)
    expect(Object.keys(flags)).toHaveLength(9)
    latchNotebookFlags({ ...SWITCH, ...flags })
    render(<MemoryRouter><NotebookCapabilitiesSection /></MemoryRouter>)
    const section = screen.getByRole('region', { name: PREVIEW_COPY.heading })
    const total = within(section).getAllByRole('listitem').length
    expect(total).toBeGreaterThan(SIDE_ROWS_SHOWN + 1)
    const more = fold(section)
    expect(more.querySelector('summary').textContent).toBe('Show all ' + total)
    expect(section.querySelectorAll('ul')[0].children).toHaveLength(SIDE_ROWS_SHOWN)
    // still no button and no link in it: the fold is a <details>, and only shows more of the same lines
    expect(within(section).queryByRole('button')).toBeNull()
    expect(within(section).queryByRole('link')).toBeNull()
    openIt(more)
    const rest = more.querySelector('ul')
    expect(document.activeElement).toBe(rest)
    expect(rest.getAttribute('tabindex')).toBe('-1')
  })

  it('CONTROL: six rows show as they are (a fold that hides one row is not worth a press)', () => {
    latchNotebookFlags({ ...SWITCH, ...armed(SIDE_ROWS_SHOWN + 1) })
    render(<MemoryRouter><NotebookCapabilitiesSection /></MemoryRouter>)
    const section = screen.getByRole('region', { name: PREVIEW_COPY.heading })
    if (within(section).getAllByRole('listitem').length !== SIDE_ROWS_SHOWN + 1) return   // a flag that arms two lines: not this case
    expect(fold(section)).toBeNull()
    expect(section.querySelectorAll('ul')).toHaveLength(1)
  })
})

describe('its look (Support.module.css)', () => {
  const css = fs.readFileSync(fileURLToPath(import.meta.url).replace(/Support\.sideFold\.test\.jsx$/, 'Support.module.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
  const rule = (selector) => {
    const at = css.indexOf('\n' + selector + ' {')
    return at < 0 ? '' : css.slice(at, css.indexOf('}', at))
  }

  it('"Show all" is a quiet button with no marker, and goes once the list is open', () => {
    expect(rule('.sideMoreBtn')).toMatch(/list-style:\s*none/)
    expect(css).toMatch(/\.sideMoreBtn::-webkit-details-marker\s*\{\s*display:\s*none/)
    expect(css).toMatch(/\.sideMore\[open\] > \.sideMoreBtn\s*\{\s*display:\s*none/)
    expect(css).toMatch(/\.sideMoreBtn:focus-visible\s*\{[^}]*outline:/)
  })

  it('it is a full touch target on touch sizes', () => {
    const touch = css.slice(css.lastIndexOf('@media (max-width: 1024px)'))
    expect(touch).toMatch(/\.sideMoreBtn[^{]*\{\s*min-height:\s*var\(--tap-min, 44px\)/)
  })

  it('the side column goes with the page: it is not pinned (pinned and taller than the window, its foot never shows)', () => {
    expect(rule('.aside')).not.toMatch(/sticky/)
  })
})

describe('a one-time tip waits while the Support page is open', () => {
  it('the page holds the first-run stage, and lets go when it is left', async () => {
    expect(isFirstRunStageHeld()).toBe(false)
    const { unmount } = renderSupport()
    await screen.findByRole('heading', { level: 2, name: 'Your reports' }, { timeout: 3000 })
    expect(isFirstRunStageHeld()).toBe(true)
    unmount()
    expect(isFirstRunStageHeld()).toBe(false)
  })
})
