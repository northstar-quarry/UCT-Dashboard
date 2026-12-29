// Notebook simplify, Task 3 (2026-11-11): a list that is a list, and one New note window.
//
// Measured in a real browser at 1920x945 before this work: "View: List" drew a grid of cards five across, each with
// a large serif title, blue tag chips and a tick box always showing. The list is now one note per row in a single
// column: the title on line one with the date at the end, a quiet meta line under it, hairlines between rows. The grid
// is still there, as "Cards", the View menu's second row, remembered in this browser (`uct.notebook.list.layout`). It
// is not a view mode: saved views and the server's list of modes are untouched.
//
// The ▾ beside "+ New" opens the New note window: a blank note, the note types, the ready-made templates, then the
// other ways to start. Its "Draft a review" opens the three reviews, which run the SAME drafting door as Research
// Home's "Reviews that write themselves" buttons (lib/reviewDraftRun.js).
//
// ⛔ jsdom lays nothing out: the single column and the tick box's visibility are pinned on the stylesheets below.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AUTH, installFetch, NOTES, Providers } from '../a11y/fixtures'
import { __resetNotebookFlags, latchNotebookFlags } from '../lib/offline/notebookFlags'
import { parseRules, declarations } from '../a11y/cssAudit'
import NotebookTab from './NotebookTab'
import { newNoteWindow, preloadNewNoteWindow } from './__tests__/toolbarDoors'
import { optionsOffered } from './__tests__/menuDoors'

vi.mock('../lib/reviewDrafts', async (importOriginal) => ({
  ...(await importOriginal()),
  draftDailyReview: vi.fn(async () => ({ note: { id: 'n1', title: 'NVDA thesis' }, created: false })),
  draftWeeklyReview: vi.fn(async () => ({ note: { id: 'n1', title: 'NVDA thesis' }, created: false })),
  draftMonthlyReview: vi.fn(async () => ({ note: { id: 'n1', title: 'NVDA thesis' }, created: false })),
}))

preloadNewNoteWindow()

const LAYOUT_KEY = 'uct.notebook.list.layout'
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)) })
afterEach(() => {
  cleanup()
  __resetNotebookFlags()
  try { window.localStorage.removeItem(LAYOUT_KEY) } catch { /* private mode */ }
  vi.clearAllMocks()
})

async function renderTab(route = '/journal/notebook?view=all') {
  installFetch([[/mapping-offer$/, { offer: null }]])
  const out = render(<Providers auth={AUTH} route={route}><NotebookTab /></Providers>)
  await settle()
  return out
}
const bar = () => screen.getByRole('toolbar', { name: 'Notes list tools' })
const notesList = () => screen.getByRole('group', { name: 'Notes' })
/** A CSS-module class by its source name (vitest hashes it to `_rows_60648c`). */
const hasClass = (el, name) => el.className.split(/\s+/).some((c) => c === name || new RegExp(`^_${name}_`).test(c))
// the notes list's own row (the folders panel's tree carries the same hub attribute on its note rows)
const rowOf = (id) => screen.queryByRole('group', { name: 'Notes' })?.querySelector(`[data-note-card-id="${id}"]`) || null
const openViewMenu = () => {
  const t = within(bar()).getByRole('button', { name: /^View:/ })
  if (t.getAttribute('aria-expanded') !== 'true') fireEvent.click(t)
  return screen.getByRole('menu', { name: 'View' })
}
const viewRow = (name) => within(openViewMenu()).getByRole('menuitemradio', { name })
const ticked = () => [...openViewMenu().querySelectorAll('[role="menuitemradio"][aria-checked="true"]')].map((el) => el.textContent.trim())

describe('rows are the default: one column, a title and a quiet meta line per note', () => {
  it('with nothing stored, the list is rows, and each note is a row with its meta line', async () => {
    await renderTab()
    await waitFor(() => expect(rowOf('n1')).not.toBeNull())
    expect(notesList()).toHaveAttribute('data-list-layout', 'rows')
    expect(hasClass(notesList(), 'rows')).toBe(true)
    expect(hasClass(notesList(), 'grid')).toBe(false)
    const row = rowOf('n1')
    expect(row.querySelector('[data-note-title]')).toHaveTextContent('NVDA thesis')
    // line two, in order: $TICKER, the tags, the subtitle; the date stands at the row's end, outside that line
    const meta = row.querySelector('[data-note-meta]')
    expect(meta).not.toBeNull()
    const words = [...meta.children].map((el) => el.textContent.trim()).filter(Boolean)
    expect(words).toEqual(['$NVDA', '#semis', '#thesis', 'Data centre cycle'])
    const date = row.querySelector('[data-note-date]')
    expect(date.textContent.trim()).not.toBe('')
    expect(meta.contains(date)).toBe(false)
    // the View menu says which: one tick, on List
    expect(ticked()).toEqual(['List'])
  })

  it('Cards is the row under List in the View menu, before Table: one list of ways to look, no group of its own', async () => {
    await renderTab()
    const menu = openViewMenu()
    const order = [...menu.querySelectorAll('[role="menuitemradio"]')]
      .filter((el) => !el.closest('[data-saved-views-group]'))
      .map((el) => el.textContent.trim())
    expect(order.slice(0, 4)).toEqual(['List', 'Cards', 'Table', 'Board'])
    expect(within(menu).queryByRole('group', { name: /Show as|List layout/ })).toBeNull()
    expect(menu).not.toHaveTextContent(/List layout|Show as|Rows/)
  })

  it('outside the list (Table) the tick is on Table alone, and Cards goes to the list as cards', async () => {
    await renderTab('/journal/notebook?view=table')
    expect(ticked()).toEqual(['Table'])
    fireEvent.click(viewRow('Cards'))
    await waitFor(() => expect(notesList()).toHaveAttribute('data-list-layout', 'cards'))
    expect(ticked()).toEqual(['Cards'])
  })
})

describe('choosing Cards is remembered and restores the grid', () => {
  it('Cards draws the grid, is stored, and a fresh mount opens on the grid again', async () => {
    const first = await renderTab()
    fireEvent.click(viewRow('Cards'))
    await waitFor(() => expect(notesList()).toHaveAttribute('data-list-layout', 'cards'))
    expect(hasClass(notesList(), 'grid')).toBe(true)
    expect(hasClass(notesList(), 'rows')).toBe(false)
    expect(window.localStorage.getItem(LAYOUT_KEY)).toBe('cards')
    first.unmount()
    await renderTab()
    await waitFor(() => expect(rowOf('n1')).not.toBeNull())
    expect(notesList()).toHaveAttribute('data-list-layout', 'cards')
    // and back: List is stored too
    fireEvent.click(viewRow('List'))
    await waitFor(() => expect(notesList()).toHaveAttribute('data-list-layout', 'rows'))
    expect(window.localStorage.getItem(LAYOUT_KEY)).toBe('rows')
  })

  it('a stored value that is neither is read as rows', async () => {
    window.localStorage.setItem(LAYOUT_KEY, 'tiles')
    await renderTab()
    await waitFor(() => expect(rowOf('n1')).not.toBeNull())
    expect(notesList()).toHaveAttribute('data-list-layout', 'rows')
  })
})

describe('the tick box: on hover, on keyboard focus, on every row once anything is selected; on touch behind "Select"', () => {
  it('once one note is selected, every row is marked as selecting (so every tick box shows)', async () => {
    await renderTab()
    await waitFor(() => expect(rowOf('n1')).not.toBeNull())
    const wraps = () => [...notesList().querySelectorAll('[data-note-row]')]
    expect(wraps().length).toBe(NOTES.length)
    for (const w of wraps()) expect(hasClass(w, 'selectingAny')).toBe(false)   // CONTROL: nothing selected yet
    for (const w of wraps()) expect(hasClass(w, 'selectRow')).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select NVDA thesis' }))
    await waitFor(() => { for (const w of wraps()) expect(hasClass(w, 'selectingAny')).toBe(true) })
  })

  it('"Select" (touch) shows every tick box and makes a press on a note tick it; "Done" ends it and a press opens again', async () => {
    await renderTab()
    await waitFor(() => expect(rowOf('n1')).not.toBeNull())
    const wraps = () => [...notesList().querySelectorAll('[data-note-row]')]
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    for (const w of wraps()) expect(hasClass(w, 'selectingAny')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    for (const w of wraps()) expect(hasClass(w, 'selectingAny')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    fireEvent.click(rowOf('n1'))
    expect(screen.getByRole('checkbox', { name: 'Select NVDA thesis' })).toBeChecked()
    expect(await screen.findByRole('group', { name: 'Actions for the selected notes' })).toBeInTheDocument()   // still the list
  })

  const css = readFileSync(join(process.cwd(), 'src/pages/journal-2-0/components/notebook/NoteCard.module.css'), 'utf8')
    .replace(/\r\n/g, '\n')
  const rules = parseRules(css)
  const decl = (sel, prop) => {
    const r = rules.find((x) => x.selector.split(',').map((s) => s.trim()).includes(sel))
    return r ? Object.fromEntries(declarations(r).map((d) => [d.prop, d.value]))[prop] : undefined
  }

  it('the tick box is hidden until the note is hovered, focused, selected, or anything is selected, in a row and on a card', () => {
    expect(decl('.selectBox', 'opacity')).toBe('0')
    expect(decl('.selectRow .selectBox', 'opacity')).toBeUndefined()   // a row has no rule of its own to fall behind
    for (const sel of [
      '.selectWrap:hover .selectBox',
      '.selectWrap:focus-within .selectBox',
      '.selectWrapOn .selectBox',
      '.selectingAny .selectBox',
    ]) expect(decl(sel, 'opacity'), sel).toBe('1')
  })

  // An iPad on its side is wider than 1024px and hovers no more than upright: it showed neither the boxes nor "Select".
  it('where nothing hovers (<=1024px, and a wide tablet) it is gone until selecting is on, and then it is shown', () => {
    const touch = parseRules([...css.matchAll(/@media\s*\(max-width:\s*1024px\), \(hover: none\)\s*\{([\s\S]*?)\n\}/g)].map((m) => m[1]).join('\n'))
    const of = (sel) => Object.assign({}, ...touch.filter((r) => r.selector === sel)
      .map((r) => Object.fromEntries(declarations(r).map((d) => [d.prop, d.value]))))
    expect(of('.selectBox').display).toBe('none')
    expect(of('.selectingAny .selectBox')).toMatchObject({ display: 'inline-flex', opacity: '1' })
  })

  it('there "Select" stands above the list, and in the table too a box is only hidden from what can hover', () => {
    const tabCss = readFileSync(join(process.cwd(), 'src/pages/journal-2-0/tabs/NotebookTab.module.css'), 'utf8').replace(/\r\n/g, '\n')
    const tableCss = readFileSync(join(process.cwd(), 'src/pages/journal-2-0/components/notebook/NotesTableView.module.css'), 'utf8').replace(/\r\n/g, '\n')
    expect(tabCss).toMatch(/@media \(max-width: 1024px\), \(hover: none\) \{\n {2}\.pickBar \{ display: flex; \}\n\}/)
    expect(tabCss).toContain('.pickBar[data-on] { display: flex; }')
    const hidden = [...tableCss.matchAll(/@media ([^{]+)\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)].filter(([, , body]) => /opacity: 0;/.test(body)).map(([, when]) => when.trim())
    expect(hidden).toEqual(['(hover: hover) and (min-width: 1025px)'])
  })
})

describe('the row stylesheet: one column, hairlines, no card chrome', () => {
  const tabCss = readFileSync(join(process.cwd(), 'src/pages/journal-2-0/tabs/NotebookTab.module.css'), 'utf8')
  const cardCss = readFileSync(join(process.cwd(), 'src/pages/journal-2-0/components/notebook/NoteCard.module.css'), 'utf8')
  const base = (css, sel) => {
    const r = parseRules(css).find((x) => x.selector === sel)
    return r ? Object.fromEntries(declarations(r).map((d) => [d.prop, d.value])) : {}
  }

  it('the list is a single column over the whole pane', () => {
    const rows = base(tabCss, '.rows')
    expect(rows.width).toBe('100%')
    expect(rows.display).toBe('flex')
    expect(rows['flex-direction']).toBe('column')
    expect(rows['margin-left']).toBeUndefined()           // never centred with auto margins
    expect(base(tabCss, '.rows > [data-note-row]')['border-bottom']).toMatch(/^1px solid/)
  })

  it('a row has no border or background; its title is 14 px on one line with an ellipsis; tags are faint text', () => {
    const row = base(cardCss, '.row')
    expect(row.border).toBe('0')
    expect(row.background).toBe('transparent')
    const title = base(cardCss, '.rowTitle')
    // 14 px through the token; the token is 14px on every tier
    expect(title['font-size']).toBe('var(--text-lg)')
    const tokens = readFileSync(join(process.cwd(), 'src/styles/tokens.css'), 'utf8')
    // (the phone app's system text size restates it as `calc(14px * var(--uct-text-scale, 1))`, lane A1: still 14 px
    // at the default size, and styles/systemTextSize.tokens.test.js holds the two equal)
    const decls = [...tokens.matchAll(/--text-lg:\s*([^;]+);/g)].map((m) => m[1].trim())
    expect(decls.filter((v) => !v.startsWith('calc('))).toEqual(['14px'])
    expect(decls.filter((v) => v.startsWith('calc('))).toEqual(['calc(14px * var(--uct-text-scale, 1))'])
    expect(title['white-space']).toBe('nowrap')
    expect(title['text-overflow']).toBe('ellipsis')
    const tag = base(cardCss, '.rowTag')
    expect(tag.color).toBe('var(--set-faint)')
    expect(tag.background).toBeUndefined()
  })
})

// Simplify pass 2 (C2): the three reviews are behind one row, "Draft a review".
const REVIEWS = ["Today's recap", "This week's review", "This month's review"]
const press = (dialog, name) => fireEvent.click(within(dialog).getByRole('button', { name }))
describe('one New note window', () => {
  it('a blank note first, then the other ways to start; the three drafts only under "Draft a review"', async () => {
    latchNotebookFlags({
      notebook_voice_notes_enabled: true, notebook_journal_styles_enabled: true, notebook_review_drafts_enabled: true,
    })
    await renderTab()
    const dialog = await newNoteWindow()
    await within(dialog).findByRole('button', { name: 'Blank note' })
    const ids = () => [...dialog.querySelectorAll('[data-row]')].map((el) => el.dataset.row)
    expect(ids()).toEqual(['blank', 'voice', 'import', 'reviews'])
    expect(within(dialog).getByRole('button', { name: 'Draft a review' })).toHaveAttribute('aria-expanded', 'false')
    for (const name of REVIEWS) expect(within(dialog).queryByRole('button', { name })).toBeNull()
    press(dialog, 'Draft a review')
    expect(within(dialog).getByRole('button', { name: 'Draft a review' })).toHaveAttribute('aria-expanded', 'true')
    expect(ids()).toEqual(['blank', 'voice', 'import', 'reviews', 'review_daily', 'review_weekly', 'review_monthly'])
    for (const name of REVIEWS) expect(within(dialog).getByRole('button', { name })).toBeInTheDocument()
    expect(dialog).not.toHaveTextContent('From an outline')
  })

  it('CONTROL: with voice notes and review drafts off neither has a row (no door that opens nothing)', async () => {
    await renderTab()
    const dialog = await newNoteWindow()
    expect(await within(dialog).findByRole('button', { name: 'Blank note' })).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: 'Voice note' })).toBeNull()
    expect(within(dialog).queryByRole('button', { name: 'Draft a review' })).toBeNull()
  })

  it.each([
    [REVIEWS[0], 'draftDailyReview', { day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }],
    [REVIEWS[1], 'draftWeeklyReview', { weekStart: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }],
    [REVIEWS[2], 'draftMonthlyReview', { month: expect.stringMatching(/^\d{4}-\d{2}$/) }],
  ])('%s runs the review drafting door Research Home runs', async (name, fn, args) => {
    latchNotebookFlags({ notebook_review_drafts_enabled: true })
    const drafts = await import('../lib/reviewDrafts')
    await renderTab()
    const dialog = await newNoteWindow()
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Draft a review' }))
    press(dialog, name)
    await waitFor(() => expect(drafts[fn]).toHaveBeenCalledTimes(1))
    expect(drafts[fn]).toHaveBeenCalledWith(expect.objectContaining(args))
  })
})

describe('the daily note has one name', () => {
  it('the "…" calls it "Today\'s note", and the bar itself has no second button for it', async () => {
    await renderTab()
    expect(optionsOffered('the Notebook')).toContain("Today's note")
    for (const name of ["Today's note", 'Today', 'Daily note']) expect(within(bar()).queryByRole('button', { name })).toBeNull()
  })
})

// Go-live wave 1 (D5): a selected row's tint is on the text token (a soft square, never gold) and stays under hover and keyboard focus.
describe('the selected row: a token tint that hover does not paint over', () => {
  const tabCss = readFileSync(join(process.cwd(), 'src/pages/journal-2-0/tabs/NotebookTab.module.css'), 'utf8')
  const cardCss = readFileSync(join(process.cwd(), 'src/pages/journal-2-0/components/notebook/NoteCard.module.css'), 'utf8')
  const rule = (css, sel) => parseRules(css).find((x) => x.selector.split(',').map((s) => s.trim()).includes(sel))
  const bg = (css, sel) => {
    const r = rule(css, sel)
    return r ? Object.fromEntries(declarations(r).map((d) => [d.prop, d.value])).background : undefined
  }
  // The fill is drawn by the row's ::before (it reaches past the hairline's ends); a pseudo-element adds the same to
  // every selector here, so the weights below are taken without it.
  const SELECTED = '.rows > [data-note-row]:has(input[type="checkbox"]:checked)'
  const HOVERED = '.rows > [data-note-row]:hover'
  /** CSS specificity [ids, classes, types] of a simple selector chain (enough for these rules). */
  const weight = (sel) => {
    const inner = [...sel.matchAll(/:has\(([^()]*(?:\([^()]*\))?[^()]*)\)/g)].map((m) => m[1])
    const outer = sel.replace(/:has\(([^()]*(?:\([^()]*\))?[^()]*)\)/g, '')
    const count = (s) => [
      (s.match(/#[\w-]+/g) || []).length,
      (s.match(/\.[\w-]+|\[[^\]]+\]|:(?!has)[\w-]+/g) || []).length,
      (s.match(/(^|[\s>+~])[a-z][\w-]*/gi) || []).length,
    ]
    const best = inner.map(count).reduce((a, b) => (a[1] > b[1] ? a : b), [0, 0, 0])
    const o = count(outer)
    return [o[0] + best[0], o[1] + best[1], o[2] + best[2]]
  }
  const beats = (a, b) => a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] > b[2]

  // The shared fill is the strongest that a row's quiet words still read on in every theme (styles/signatureSurfaces.test.js),
  // so a selected row keeps it under the pointer; a row that is only pointed at wears another.
  it('the tint is the shared one for a chosen row, hovered or not, and never the one of a row that is only hovered', () => {
    for (const sel of [SELECTED, `${SELECTED}:hover`, `${SELECTED}:has(:focus-visible)`]) expect(bg(tabCss, `${sel}::before`), sel).toBe('var(--set-soft-hi)')
    expect(bg(tabCss, `${HOVERED}::before`)).toBe('var(--set-soft)')
    // CONTROL: nothing else paints the row itself over that fill
    for (const sel of [SELECTED, HOVERED, '.rows > [data-note-row]']) expect(bg(tabCss, sel), sel).toBeUndefined()
  })

  it('the selected rules outrank the plain hover rule, so hover never wins over a selection', () => {
    expect(beats(weight(SELECTED), weight(HOVERED))).toBe(true)
    expect(beats(weight(`${SELECTED}:hover`), weight(HOVERED))).toBe(true)
  })

  it('NoteCard no longer paints its own raw-colour selected background on a row', () => {
    expect(rule(cardCss, '.selectRow.selectWrapOn')).toBeUndefined()
  })

  it('CONTROL: the weight check can say no', () => {
    expect(beats(weight('.rows > [data-note-row]'), weight(HOVERED))).toBe(false)
  })
})
