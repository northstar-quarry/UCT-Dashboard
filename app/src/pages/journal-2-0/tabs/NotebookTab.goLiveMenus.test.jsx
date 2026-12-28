// Go-live wave 1, the notes list's menus and the New note window:
//   C1/C2  the window's Voice note and "Draft a review" rows (the reviews open under it) carry the walkthroughs'
//          anchors; on a phone, where the "+ New" group is not drawn, a row of the "…" opens the same window;
//   D2     "Ask your Notebook" in the "…" is a TOUCH-tier row (the toolbar's "AI" is desktop-only);
//   D3     a failed saved-views read says so in the View menu's Saved views place;
//   D4     a review drafted from the New note window shows a busy line while it drafts and its rows cannot be pressed
//          twice, and it is drafted for the member's selected account.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const draft = vi.hoisted(() => ({ calls: [], opts: [], release: null, notice: null }))
vi.mock('../lib/reviewDraftRun', async (importOriginal) => {
  const real = await importOriginal()
  return {
    ...real,
    draftReview: vi.fn((period, opts) => {
      draft.calls.push({ period, accountId: opts.accountId })
      draft.opts.push(opts)
      return new Promise((resolve) => { draft.release = () => { if (draft.notice) opts.onNotice(draft.notice); resolve() } })
    }),
  }
})
vi.mock('../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'acct-9' }) }))

import { AUTH, installFetch, Providers } from '../a11y/fixtures'
import { __resetNotebookFlags, latchNotebookFlags } from '../lib/offline/notebookFlags'
import { parseRules, declarations } from '../a11y/cssAudit'
import NotebookTab from './NotebookTab'
import { newNoteWindow, preloadNewNoteWindow } from './__tests__/toolbarDoors'
import styles from './NotebookTab.module.css'

preloadNewNoteWindow()

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)) })
beforeEach(() => { draft.calls = []; draft.opts = []; draft.release = null; draft.notice = null })
afterEach(() => { cleanup(); __resetNotebookFlags() })

async function renderTab(routes = [], route = '/journal/notebook?view=all') {
  installFetch([[/mapping-offer$/, { offer: null }], ...routes])
  render(<Providers auth={AUTH} route={route}><NotebookTab /></Providers>)
  await settle()
}
const bar = () => screen.getByRole('toolbar', { name: 'Notes list tools' })
const moreBtn = () => within(bar()).getByRole('button', { name: 'Options for the Notebook' })
const openMore = () => { fireEvent.click(moreBtn()); return screen.getByRole('menu', { name: 'Options for the Notebook' }) }
// The reviews are rows under "Draft a review", in the New note window.
const openReviews = async (win) => {
  fireEvent.click(await within(win).findByRole('button', { name: 'Draft a review' }))
  return win
}
const REVIEWS = ["Today's recap", "This week's review", "This month's review"]
const closeWindow = async () => {
  fireEvent.click(within(screen.getByRole('dialog', { name: 'New note' })).getByRole('button', { name: 'Close' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
}

describe('C1/C2: the walkthrough anchors in the New note window, and the phone\'s way to it', () => {
  beforeEach(() => latchNotebookFlags({ notebook_voice_notes_enabled: true, notebook_review_drafts_enabled: true }))

  it('Voice note and "Draft a review" each carry their anchor; the reviews open under the one row', async () => {
    await renderTab()
    const win = await newNoteWindow()
    expect(await within(win).findByRole('button', { name: 'Voice note' })).toHaveAttribute('data-tour', 'new-note-voice')
    const door = within(win).getByRole('button', { name: 'Draft a review' })
    expect(door).toHaveAttribute('data-tour', 'review-drafts-open')
    expect(door).toHaveAttribute('aria-expanded', 'false')
    for (const name of REVIEWS) expect(within(win).queryByRole('button', { name })).toBeNull()
    await openReviews(win)
    expect(door).toHaveAttribute('aria-expanded', 'true')
    expect(within(win).getByRole('button', { name: "Today's recap" })).toHaveAttribute('data-tour', 'review-drafts-daily')
    expect(within(win).getByRole('button', { name: "This week's review" })).toHaveAttribute('data-tour', 'review-drafts-weekly')
    expect(within(win).getByRole('button', { name: "This month's review" })).not.toHaveAttribute('data-tour')
    // the three follow their row, and a second press puts them away
    const names = within(win).getAllByRole('button').map((el) => el.getAttribute('aria-label'))
    expect(names.slice(names.indexOf('Draft a review') + 1, names.indexOf('Draft a review') + 4)).toEqual(REVIEWS)
    fireEvent.click(door)
    for (const name of REVIEWS) expect(within(win).queryByRole('button', { name })).toBeNull()
  })

  it('"…": one phone-only row, with its own anchor, opens the same window; no second list of the same ways', async () => {
    await renderTab()
    const menu = openMore()
    const row = within(menu).getByRole('menuitem', { name: 'More ways to start a note' })
    expect(row).toHaveAttribute('data-tour', 'new-from-template-phone')
    expect(row.className).toContain(styles.phoneOnlyItem)
    for (const name of ['Voice note', 'Draft a review', 'Import', 'From a template']) {
      expect(within(menu).queryByRole('menuitem', { name }), name).toBeNull()
    }
    fireEvent.click(row)
    const win = await newNoteWindow({ open: false })
    expect(await within(win).findByRole('button', { name: 'Voice note' })).toBeInTheDocument()
  })

  // Final fix M11: `data-tour` uniqueness at RUNTIME (tourAnchors.test.js reads the source). At each width, by the way
  // that width has, each anchor is on the page exactly once.
  describe('M11: each review anchor is on the page once, at 1280 and at 390', () => {
    const realMatch = window.matchMedia
    const realWidth = window.innerWidth
    const atWidth = (w) => {
      window.innerWidth = w
      window.matchMedia = (q) => {
        const max = /max-width:\s*(\d+)px/.exec(q)
        const min = /min-width:\s*(\d+)px/.exec(q)
        const matches = (!max || w <= Number(max[1])) && (!min || w >= Number(min[1]))
        return { matches, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }
      }
    }
    afterEach(() => { window.matchMedia = realMatch; window.innerWidth = realWidth })
    const anchors = () => ['new-note-voice', 'review-drafts-open', 'review-drafts-daily', 'review-drafts-weekly']
      .map((a) => document.querySelectorAll(`[data-tour="${a}"]`).length)

    it('1280: by the arrow beside "+ New"', async () => {
      atWidth(1280)
      await renderTab()
      expect(anchors()).toEqual([0, 0, 0, 0])
      await openReviews(await newNoteWindow())
      expect(anchors()).toEqual([1, 1, 1, 1])
      await closeWindow()
      expect(anchors()).toEqual([0, 0, 0, 0])
    })

    it('390: by the phone’s row of the "…"', async () => {
      atWidth(390)
      await renderTab()
      expect(anchors()).toEqual([0, 0, 0, 0])
      fireEvent.click(within(openMore()).getByRole('menuitem', { name: 'More ways to start a note' }))
      await openReviews(await newNoteWindow({ open: false }))
      expect(anchors()).toEqual([1, 1, 1, 1])
    })
  })

  // Final fix (C5): the row says "Today's note", the words of the panel's row and the first run.
  it('"…": the row reads "Today\'s note", never a bare "Today": touch only while the folders panel (which has it) is open', async () => {
    await renderTab()
    const menu = openMore()
    const row = within(menu).getByRole('menuitem', { name: "Today's note" })
    expect(row.className).toContain(styles.touchOnlyItem)
    expect(within(menu).queryByRole('menuitem', { name: 'Today' })).toBeNull()
    fireEvent.keyDown(menu, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Hide folders panel' }))
    expect(within(openMore()).getByRole('menuitem', { name: "Today's note" }).className).not.toContain(styles.touchOnlyItem)
  })

  it('switches off: no voice row and no "Draft a review" row', async () => {
    __resetNotebookFlags()
    latchNotebookFlags({})
    await renderTab()
    const win = await newNoteWindow()
    expect(await within(win).findByRole('button', { name: 'Import notes' })).toBeInTheDocument()   // control: the group drew
    expect(within(win).queryByRole('button', { name: 'Draft a review' })).toBeNull()
    expect(within(win).queryByRole('button', { name: 'Voice note' })).toBeNull()
  })
})

describe('D2: "Ask your Notebook" is the touch tier\'s door; the toolbar AI is desktop-only', () => {
  it('the "…" row is touch-only (not phone-only)', async () => {
    await renderTab()
    const ask = within(openMore()).getByRole('menuitem', { name: 'Ask your Notebook' })
    expect(ask.className).toContain(styles.touchOnlyItem)
    expect(ask.className).not.toContain(styles.phoneOnlyItem)
  })

  // Simplify pass 2 (A8): the phone "+" sheet's row is the same door: "Ask your Notebook" opens the Notebook's own Ask
  // (it was "Ask AI" and went to Compass, the voice coach page).
  // Task 1 fix round 1 (item 1): the "+" is drawn on every Notebook view on a phone, but the Ask section only with the
  // notes list. From a note or the Daily brief the row goes to the list first (the panel's "All notes" action) and
  // opens Ask there, in ONE press, with focus in the question field; it never opens a section nobody can see.
  const plusSheet = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add to your notebook' }))
    return screen.findByRole('dialog', { name: 'Add' }, { timeout: 5000 })
  }
  const askWindow = () => screen.getByRole('dialog', { name: 'AI' })
  const readsAll = 'Reads all your notes, their files and your saved passages.'
  it.each([
    ['the notes list', '/journal/notebook?view=all'],
    ['an open note', '/journal/notebook?note=n1'],
    ['the Daily brief', '/journal/notebook?view=today'],
  ])('the "+" sheet\'s "Ask your Notebook" from %s: one press shows the list with Ask open and focused', async (_, route) => {
    await renderTab([], route)
    expect(screen.queryByTestId('ai-reads')).toBeNull()
    const sheet = await plusSheet()
    // the rows, exactly: no "Ask AI" (the Compass row this replaced) can come back unseen
    expect(within(sheet).getAllByRole('button').map((b) => b.textContent.trim()))
      .toEqual(expect.arrayContaining(['Quick note', 'Ask your Notebook', 'Help & feedback']))
    expect(within(sheet).queryByText(/Ask AI/)).toBeNull()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Ask your Notebook' }))
    expect(await screen.findByTestId('ai-reads', {}, { timeout: 5000 })).toHaveTextContent(readsAll)
    expect(bar()).toBeTruthy()                                   // the notes list is what is shown
    expect(document.querySelector('[data-today-home]')).toBeNull()
    expect(askWindow()).toBeTruthy()
    await waitFor(() => {
      expect(askWindow().contains(document.activeElement)).toBe(true)
      expect(document.activeElement.tagName).toMatch(/^(INPUT|TEXTAREA)$/)
    }, { timeout: 5000 })
  })

  // Task 1 fix round 1 (item 2): the sheet's row is gone when Ask closes, so focus goes back to the "+" itself.
  it('opened from the "+", closing Ask puts focus back on "Add to your notebook"', async () => {
    await renderTab()
    fireEvent.click(within(await plusSheet()).getByRole('button', { name: 'Ask your Notebook' }))
    await screen.findByTestId('ai-reads', {}, { timeout: 5000 })
    await waitFor(() => expect(askWindow().contains(document.activeElement)).toBe(true), { timeout: 5000 })
    fireEvent.click(screen.getByRole('button', { name: 'Close AI' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Ask your Notebook' })).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add to your notebook' })))
  })

  it('opened from the "…" row, closing Ask puts focus back on the "…"', async () => {
    await renderTab()
    const more = moreBtn()
    fireEvent.click(within(openMore()).getByRole('menuitem', { name: 'Ask your Notebook' }))
    await screen.findByTestId('ai-reads', {}, { timeout: 5000 })
    await waitFor(() => expect(askWindow().contains(document.activeElement)).toBe(true), { timeout: 5000 })
    fireEvent.click(screen.getByRole('button', { name: 'Close AI' }))
    await waitFor(() => expect(document.activeElement).toBe(more))
  })

  it('the stylesheet: touch-only rows hidden by default and shown at <=1024px, where the toolbar AI hides', () => {
    const css = readFileSync(join(process.cwd(), 'src', 'pages', 'journal-2-0', 'tabs', 'NotebookTab.module.css'), 'utf8')
    const base = parseRules(css).find((r) => r.selector === '.touchOnlyItem')
    expect(Object.fromEntries(declarations(base).map((d) => [d.prop, d.value])).display).toBe('none !important')
    const touch = css.split('@media (max-width: 1024px)').slice(1).map((b) => b.slice(0, b.indexOf('\n}'))).join('\n')
    expect(touch).toMatch(/\.touchOnlyItem \{ display: flex !important; \}/)
    expect(touch).toMatch(/\.newWrap \.aiBtn \{ display: none; \}/)
  })
})

describe('D3: a failed saved-views read is said in the View menu', () => {
  it('"Saved views could not be loaded." in the Saved views place', async () => {
    await renderTab([[/^\/api\/j2\/saved-views$/, [500, { detail: 'boom' }]]])
    fireEvent.click(within(bar()).getByRole('button', { name: /^View:/ }))
    const group = await screen.findByRole('group', { name: 'Saved views' })
    expect(group).toHaveTextContent('Saved views could not be loaded.')
  })

  it('CONTROL: a read that answers draws no such line', async () => {
    await renderTab([[/^\/api\/j2\/saved-views$/, { views: [] }]])
    fireEvent.click(within(bar()).getByRole('button', { name: /^View:/ }))
    await settle()
    expect(screen.queryByText('Saved views could not be loaded.')).toBeNull()
  })
})

describe('D4: drafting a review from the New note window', () => {
  beforeEach(() => latchNotebookFlags({ notebook_review_drafts_enabled: true }))
  afterEach(() => { vi.useRealTimers() })
  const draftToday = async () => {
    fireEvent.click(within(await openReviews(await newNoteWindow())).getByRole('button', { name: "Today's recap" }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New note' })).toBeNull())   // the window makes way
  }

  // Final fix I1: "Today's recap" can make today's note, so the door is handed the member's daily template (the recap
  // door then sends it with the plan seed: lib/reviewDraftRun.test.js).
  it("I1: Today's recap hands the draft door the member's daily template", async () => {
    await renderTab([[/^\/api\/auth\/preferences$/, { notebook_daily_template: 'tpl-d' }]])
    await waitFor(() => expect(global.fetch.mock.calls.some(([u]) => String(u) === '/api/auth/preferences')).toBe(true))
    await settle()
    await draftToday()
    await waitFor(() => expect(draft.calls).toHaveLength(1))
    expect(draft.opts[0].dailyTemplateId).toBe('tpl-d')
    await act(async () => { draft.release() })
  })

  it("shows 'Drafting today's recap…' while it runs, disables the rows, drafts for the selected account, then clears", async () => {
    // Fix round 1 (review 4a): fake timers from the start, so the 8 s auto-dismiss is really reached below.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await renderTab()
    await draftToday()
    expect(await screen.findByText("Drafting today's recap…")).toBeInTheDocument()
    await waitFor(() => expect(draft.calls).toEqual([{ period: 'daily', accountId: 'acct-9' }]))
    // opened again meanwhile: every review row is disabled, and nothing new starts
    const win = await openReviews(await newNoteWindow())
    for (const name of REVIEWS) expect(within(win).getByRole('button', { name })).toBeDisabled()
    fireEvent.click(within(win).getByRole('button', { name: "This week's review" }))
    expect(draft.calls).toHaveLength(1)
    // the other ways to start are not held up by it
    expect(within(win).getByRole('button', { name: 'Blank note' })).toBeEnabled()
    // Fix round 1 (review 4b): the disabled rows are not stops of the arrow keys: Down goes past them
    const door = within(win).getByRole('button', { name: 'Draft a review' })
    door.focus()
    fireEvent.keyDown(door, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(within(win).getByRole('button', { name: 'Document a setup' }))
    await closeWindow()
    // the busy line does not time out on its own while the draft runs: well past the 8 s other notices get
    await act(async () => { await vi.advanceTimersByTimeAsync(9000) })
    expect(screen.getByText("Drafting today's recap…")).toBeInTheDocument()
    await act(async () => { draft.release() })
    await waitFor(() => expect(screen.queryByText("Drafting today's recap…")).toBeNull())
    expect(within(await openReviews(await newNoteWindow())).getByRole('button', { name: "Today's recap" })).toBeEnabled()
  })

  it('CONTROL: the sentence a landed draft says (not busy) does leave after 8 s, so the advance above is real', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    draft.notice = 'Saved in your Daily folder.'
    await renderTab()
    await draftToday()
    await screen.findByText("Drafting today's recap…")
    await waitFor(() => expect(draft.release).toBeTypeOf('function'))
    await act(async () => { draft.release() })
    expect(await screen.findByText('Saved in your Daily folder.')).toBeInTheDocument()
    await act(async () => { await vi.advanceTimersByTimeAsync(9000) })
    expect(screen.queryByText('Saved in your Daily folder.')).toBeNull()
  })
})
