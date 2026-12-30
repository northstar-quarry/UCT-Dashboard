// S11 + VIS-4 (audit 2026-11-05, V2): the notes list toolbar is ONE row, in this order --
//   the list's name  ·  View: List ▾  ·  sort  ·  AI  ·  + New ▾  ·  …
// "+ New" is the ONLY solid primary, and its ▾ opens the New note window (every other way to start a note); "…" holds
// today's note, Export, My tools and Manage templates; "Save this view" lives inside the View menu. The view lives in
// the address (`?view=board`), so a reload keeps it.
//
// ⚰️ Replaces NotebookTab.viewSelect.test.jsx (P0.11's phone View select beside seven icon toggles) and
// NotebookTab.listCaret.test.jsx (the caret beside "+ New note"): both surfaces are gone, and their
// contracts (every mode offered; one state behind every door; the caret's keyboard) are pinned here.
//
// ⛔ jsdom lays nothing out: the 28 px row height and the phone row are pinned on the stylesheet below.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { useLocation } from 'react-router-dom'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { AUTH, installFetch, NOTES, Providers, SAVED_VIEWS } from '../a11y/fixtures'
import { __resetNotebookFlags, latchNotebookFlags } from '../lib/offline/notebookFlags'
import { parseRules, declarations } from '../a11y/cssAudit'
import { VIEW_MODES } from '../lib/savedViewModes'
import NotebookTab from './NotebookTab'
import { expectSecondView } from '../lib/testing/menuSecondView.testkit'
import {
  chooseSavedView, chooseView, currentView, newNoteWindow, offersSaveView, preloadNewNoteWindow, savedViewsGroup,
  toolbarOffers, viewOption,
} from './__tests__/toolbarDoors'
import { chosen, optionsOffered } from './__tests__/menuDoors'
import { contractBody } from '../__fixtures__/contract'

preloadNewNoteWindow()
beforeAll(async () => { await import('../components/notebook/styles/StyleSurfaces') }, 60000)

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)) })
afterEach(() => { cleanup(); __resetNotebookFlags() })

function Where() {
  const loc = useLocation()
  return <output data-testid="where">{loc.search}</output>
}
async function renderTab(route = '/journal/notebook?view=all', routes = []) {
  installFetch([[/mapping-offer$/, { offer: null }], ...routes])
  const out = render(<Providers auth={AUTH} route={route}><NotebookTab /><Where /></Providers>)
  await settle()
  return out
}
const bar = () => screen.getByRole('toolbar', { name: 'Notes list tools' })
/** Every control on the row, in DOM order, by the name a member hears. */
const controls = () => [...bar().querySelectorAll('button, select, input')]
  .filter((el) => !el.closest('[role="menu"]'))
  .map((el) => (el.tagName === 'BUTTON' ? (el.getAttribute('aria-label') || el.textContent.trim()) : `field:${el.getAttribute('aria-label')}`))
const plusNew = () => within(bar()).getByRole('button', { name: /^\+\s?New$/ })

describe('the list toolbar is one row with exactly these controls', () => {
  it('View, sort, AI, + New and its ▾, … -- in that order, nothing else', async () => {
    await renderTab()
    expect(controls()).toEqual([
      // Notebook simplify, Task 5: "AI" is the notebook-wide Ask (Research home's, moved). Today's note is a row of the
      // folders panel, and of the "…" where the panel is away.
      'View: List', 'Sort notes: Recently updated', 'AI', '+ New', 'More ways to start a note', 'Options for the Notebook',
    ])
  })

  it('"+ New" is the ONLY solid primary on the row (its ▾ is the same split control)', async () => {
    await renderTab()
    const primaries = [...bar().querySelectorAll('.btn-primary')]
    expect(primaries.map((el) => el.getAttribute('aria-label') || el.textContent.trim()))
      .toEqual(['+ New', 'More ways to start a note'])
    const split = bar().querySelector('[data-tour="import"]')
    for (const el of primaries) expect(split.contains(el)).toBe(true)
  })

  it('every control is on the buttons.css roles or the site\'s own choice (no bespoke button class)', async () => {
    await renderTab()
    const choices = [...bar().querySelectorAll('button[aria-haspopup="listbox"]')]
    expect(choices).toHaveLength(1)
    for (const el of bar().querySelectorAll('button')) if (!choices.includes(el)) expect(el.className).toMatch(/\bbtn\b/)
  })

  // Simplify pass 2 (C1): List, Cards (the list drawn as cards), Table, Board, Calendar, Tasks, then "More views" (Graph,
  // Timeline), the saved views and "Save this view".
  it('the View trigger SAYS the mode and its menu offers the ways to look, "More views", then the saved views', async () => {
    await renderTab()
    const menu = (viewOption('List'), screen.getByRole('menu', { name: 'View' }))
    const firstView = VIEW_MODES.filter((m) => !m.more).flatMap((m) => (m.id === 'list' ? [m.short, 'Cards'] : [m.short]))
    expect(firstView).toEqual(['List', 'Cards', 'Table', 'Board', 'Calendar', 'Tasks'])
    // the modes are the menu's own radios; the saved views (Task 2) are a named group of their own below them
    expect(within(menu).getAllByRole('menuitemradio').filter((el) => !el.closest('[role="group"]'))
      .map((el) => el.textContent.trim()))
      .toEqual(firstView)
    const rows = [...menu.querySelectorAll('[role^="menuitem"]')].filter((el) => !el.closest('[role="group"]'))
      .map((el) => el.textContent.trim())
    expect(rows).toEqual([...firstView, 'More views'])
    const group = await within(menu).findByRole('group', { name: 'Saved views' })
    expect([...group.querySelectorAll('[role^="menuitem"]')].at(-1)).toHaveTextContent(/^Save this view$/)
    expect(within(menu).queryByRole('menuitemradio', { name: 'Graph' })).toBeNull()
    expect(within(menu).queryByRole('menuitemradio', { name: 'Timeline' })).toBeNull()
  })

  it('"More views" meets the shared second-view contract (Review focus 5): Graph and Timeline, then back', async () => {
    await renderTab()
    await expectSecondView({
      openMenu: () => (viewOption('List'), screen.getByRole('menu', { name: 'View' })),
      parentRowName: 'More views', childRowNames: ['Graph', 'Timeline'],
      trigger: () => within(bar()).getByRole('button', { name: /^View:/ }),
    })
  })

  it('the second view holds only Back, Graph and Timeline (no Save view, no saved views); a pick opens the mode', async () => {
    await renderTab()
    const menu = (viewOption('List'), screen.getByRole('menu', { name: 'View' }))
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'More views' }))
    expect(within(menu).queryByRole('menuitem', { name: 'Save this view' })).toBeNull()
    expect(within(menu).queryByRole('group', { name: 'Saved views' })).toBeNull()
    expect(within(menu).getByRole('group', { name: 'More views' })).toBeTruthy()
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Timeline' }))
    expect(currentView()).toBe('Timeline')
    expect(screen.getByTestId('where').textContent).toContain('view=timeline')
  })

  // Review focus 3: a tucked mode still opens straight from its link and from a saved view, and says so.
  it('?view=timeline opens the timeline, the trigger says "View: Timeline", and "More views" reads as the active row', async () => {
    await renderTab('/journal/notebook?view=timeline')
    expect(currentView()).toBe('Timeline')
    const menu = (viewOption('List'), screen.getByRole('menu', { name: 'View' }))
    const more = within(menu).getByRole('menuitem', { name: 'More views' })
    expect(more).toHaveAttribute('aria-current', 'true')
    expect(within(menu).getAllByRole('menuitemradio').filter((el) => el.getAttribute('aria-checked') === 'true')).toEqual([])
    fireEvent.click(more)
    expect(within(menu).getByRole('menuitemradio', { name: 'Timeline' })).toHaveAttribute('aria-checked', 'true')
  })

  it('CONTROL: on List, "More views" is not the active row', async () => {
    await renderTab()
    const menu = (viewOption('List'), screen.getByRole('menu', { name: 'View' }))
    expect(within(menu).getByRole('menuitem', { name: 'More views' })).not.toHaveAttribute('aria-current')
  })

  it('the ▾ opens ONE window: a blank note, the templates, Voice note (paid, gate on) and Import; no second menu', async () => {
    latchNotebookFlags({ notebook_voice_notes_enabled: true })
    await renderTab()
    const dialog = await newNoteWindow()
    await within(dialog).findByRole('button', { name: 'Blank note' })
    expect([...dialog.querySelectorAll('[data-row]')].map((el) => el.dataset.row)).toEqual(['blank', 'voice', 'import'])
    expect(dialog.querySelectorAll('[data-template-key]').length).toBeGreaterThan(5)
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('every action that was on the toolbar is still reachable (S11 enumeration)', () => {
  // The row before S11, button by button: Import, Manage templates (switch on), My tools (wave 8), Export,
  // Today, Templates, + New note, its caret, Save view, seven view toggles, the sort select, Clear filter.
  it('with every gate on, each one is one press or one menu away', async () => {
    latchNotebookFlags({ notebook_journal_styles_enabled: true, notebook_widgets_w8_enabled: true })
    await renderTab(undefined, [[/^\/api\/j2\/journal-styles$/, contractBody('journal-styles.list')]])
    for (const name of ['Manage templates', 'My tools', 'Export']) expect(toolbarOffers(name), name).toBe(true)
    // Today's note: a row of the folders panel, and of the "…" for a touch or while the panel is away
    expect(document.querySelector('[data-todays-note-row]')).toHaveTextContent('Today’s note')
    expect(optionsOffered('the Notebook')).toContain("Today's note")
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(plusNew()).toBeTruthy()
    expect(chosen('Sort notes')).toBe('Recently updated')
    expect(await offersSaveView()).toBe(true)
    for (const m of VIEW_MODES) expect(viewOption(m.short), m.short).toBeTruthy()
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    // Templates and Import: the New note window behind the ▾
    const dialog = await newNoteWindow()
    expect(await within(dialog).findByRole('button', { name: 'Import notes' })).toBeTruthy()
    expect(await within(dialog).findByRole('group', { name: 'Note types' })).toBeTruthy()
  })

  // Fix round 1 (review Minor 11): the enumeration now names a door it had missed.
  it('"Clear filter" is on the row, beside the list\'s name, only while a filter is on; it goes back to every note', async () => {
    await renderTab('/journal/notebook?view=all&ticker=NVDA')
    expect(bar().firstElementChild).toHaveTextContent(/^NVDA notes/)
    fireEvent.click(within(bar()).getByRole('button', { name: 'Clear filter' }))
    await waitFor(() => expect(bar().firstElementChild).toHaveTextContent(/^All notes/))
    expect(within(bar()).queryByRole('button', { name: 'Clear filter' })).toBeNull()
  })

  it('a gate that is off leaves no door that opens nothing', async () => {
    await renderTab()
    expect(toolbarOffers('Manage templates')).toBe(false)
    expect(toolbarOffers('My tools')).toBe(false)
    expect(toolbarOffers('Export')).toBe(true)   // control: the ⋯ menu itself rendered
  })

  it('"+ New" is one press, one blank note (the caret alone creates nothing)', async () => {
    await renderTab()
    const made = () => global.fetch.mock.calls.filter(([u, o]) => String(u) === '/api/j2/notes' && o?.method === 'POST')
    expect(plusNew()).toHaveAttribute('data-tour', 'new-note')
    const dialog = await newNoteWindow()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New note' })).toBeNull())
    expect(made()).toHaveLength(0)
    fireEvent.click(plusNew())
    await waitFor(() => expect(made()).toHaveLength(1))
    expect(JSON.parse(made()[0][1].body).bodyJson).toBeUndefined()
  })
})

describe('the phone Folder chip (review Minor 17)', () => {
  it('discloses the folders panel: aria-expanded and aria-controls name it', async () => {
    window.localStorage.setItem('uct.j2.nb.sidebarOpen', '0')
    await renderTab()
    const chip = within(bar()).getByRole('button', { name: /^Folder:/ })
    expect(chip).toHaveAttribute('aria-expanded', 'false')
    expect(document.getElementById(chip.getAttribute('aria-controls'))).not.toBeNull()
    window.localStorage.removeItem('uct.j2.nb.sidebarOpen')
  })
})

describe('the view lives in the address', () => {
  it('?view=board opens the board and KEEPS the address (a reload opens it again)', async () => {
    await renderTab('/journal/notebook?view=board')
    expect(currentView()).toBe('Board')
    expect(screen.getByTestId('where').textContent).toBe('?view=board')
  })

  it('choosing a view writes it to the address, and that address round-trips on a fresh mount', async () => {
    const first = await renderTab()
    chooseView('Table')
    expect(currentView()).toBe('Table')
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('?view=table'))
    const search = screen.getByTestId('where').textContent
    first.unmount()
    await renderTab(`/journal/notebook${search}`)
    expect(currentView()).toBe('Table')
  })

  it('CONTROL: a bare ?view=all is the list', async () => {
    await renderTab('/journal/notebook?view=all')
    expect(currentView()).toBe('List')
  })
})

describe('the menus keep the menu-button keyboard', () => {
  it('ArrowDown on View opens it on the first mode; Escape returns focus to the trigger', async () => {
    await renderTab()
    const trigger = within(bar()).getByRole('button', { name: /^View:/ })
    trigger.focus()
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    const menu = screen.getByRole('menu', { name: 'View' })
    await waitFor(() => expect(document.activeElement).toBe(within(menu).getAllByRole('menuitemradio')[0]))
    fireEvent.keyDown(document.activeElement, { key: 'ArrowDown' })
    expect(document.activeElement.textContent.trim()).toBe('Cards')
    fireEvent.keyDown(document.activeElement, { key: 'ArrowDown' })
    expect(document.activeElement.textContent.trim()).toBe('Table')
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(screen.queryByRole('menu', { name: 'View' })).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

})

describe('the stylesheet: one 28 px row on desktop, one 44 px row on a phone', () => {
  const css = readFileSync(join(process.cwd(), 'src', 'pages', 'journal-2-0', 'tabs', 'NotebookTab.module.css'), 'utf8')
  /** The bodies of every `@media (max-width: 640px)` block, by brace matching. */
  const phoneBodies = () => {
    const out = []
    let at = css.indexOf('@media (max-width: 640px)')
    while (at >= 0) {
      let i = css.indexOf('{', at) + 1
      const start = i
      for (let depth = 1; depth > 0; i += 1) { if (css[i] === '{') depth += 1; else if (css[i] === '}') depth -= 1 }
      out.push(css.slice(start, i - 1))
      at = css.indexOf('@media (max-width: 640px)', i)
    }
    return out.join(' ')
  }
  /** The FIRST (base, unconditioned) rule for a selector. */
  const base = (sel) => {
    const r = parseRules(css).find((x) => x.selector === sel)
    return r ? Object.fromEntries(declarations(r).map((d) => [d.prop, d.value])) : {}
  }

  it('every toolbar control is 28 px tall on desktop', () => {
    expect(base('.toolbar .toolBtn').height).toBe('28px')
    expect(base('.toolbar .sortBtn').height).toBe('28px')
  })

  it('a phone hides "+ New" and AI (the floating "+" and … carry them); the row wraps rather than overflow', () => {
    const phone = phoneBodies()
    expect(phone).toMatch(/\.newWrap \.newSplit,\s*\.newWrap \.aiBtn \{ display: none; \}/)
    expect(phone).toMatch(/\.phoneOnlyItem \{ display: flex !important; \}/)
    expect(phone).toMatch(/\.toolbar,\s*\.wrap\.collapsed \.toolbar \{[^}]*flex-wrap: wrap;/)   // fix round 1: wraps (NotebookTab.toolbarFits.test.js)
    // the folders door joins the row, and the standalone toggle steps aside while the row is on screen
    expect(phone).toMatch(/\.phoneFolders \{ display: inline-flex;/)
    expect(phone).toMatch(/\.wrap\[data-list-toolbar\] > \.sidebarToggle \{ display: none; \}/)
  })
})

// ── Notebook simplify, Task 2 (2026-11-11) ─────────────────────────────────────────────────────────────────────────
// The saved views left the folders panel: they are the "Saved views" group at the foot of this View menu, where a row
// applies a view, each row renames and deletes, and "Add thesis starter views" is offered when there are none.
describe('Task 2: the saved views are listed in the View menu, not the folders panel', () => {
  it('the View menu lists each saved view (the fixture serves one) in a "Saved views" group', async () => {
    await renderTab()
    const group = await savedViewsGroup()
    expect(within(group).getAllByRole('menuitemradio'))
      .toEqual(SAVED_VIEWS.map((v) => within(group).getByRole('menuitemradio', { name: v.name })))
    expect(within(group).getByRole('menuitem', { name: `Rename ${SAVED_VIEWS[0].name}` })).toBeTruthy()
    expect(within(group).getByRole('menuitem', { name: `Delete ${SAVED_VIEWS[0].name}` })).toBeTruthy()
  })

  it('the folders panel lists no saved view and offers no starter views', async () => {
    await renderTab()
    await savedViewsGroup()                                  // the list has arrived (control: the menu shows it)
    const panel = document.getElementById('notebook-folders-panel')
    expect(within(panel).queryByText(SAVED_VIEWS[0].name)).toBeNull()
    expect(within(panel).queryByText(/saved views/i)).toBeNull()
    expect(within(panel).queryByText('Add thesis starter views')).toBeNull()
  })

  it('applying a view from the menu: the menu stays usable while it is on, checks it, and drops "Save this view"', async () => {
    await renderTab()
    await chooseSavedView(SAVED_VIEWS[0].name)
    const trigger = within(bar()).getByRole('button', { name: /^View:/ })
    expect(trigger).not.toBeDisabled()
    const group = await savedViewsGroup()
    expect(within(group).getByRole('menuitemradio', { name: SAVED_VIEWS[0].name })).toHaveAttribute('aria-checked', 'true')
    expect(within(screen.getByRole('menu', { name: 'View' })).queryByRole('menuitem', { name: 'Save this view' })).toBeNull()
  })

  it('with no saved views the group offers "Add thesis starter views"', async () => {
    await renderTab('/journal/notebook?view=all', [[/^\/api\/j2\/saved-views$/, { savedViews: [] }]])
    const group = await savedViewsGroup()
    expect(within(group).getByRole('menuitem', { name: 'Add thesis starter views' })).toBeTruthy()
    expect(within(group).queryAllByRole('menuitemradio')).toEqual([])
  })

  it('CONTROL: while the saved-views list has failed, no starter views are offered', async () => {
    await renderTab('/journal/notebook?view=all', [[/^\/api\/j2\/saved-views$/, [500, { detail: 'down' }]]])
    fireEvent.click(within(bar()).getByRole('button', { name: /^View:/ }))
    await settle()
    const menu = screen.getByRole('menu', { name: 'View' })
    expect(within(menu).queryByRole('menuitem', { name: 'Add thesis starter views' })).toBeNull()
  })
})

// The empty list says WHICH empty it is. ⚰️ Measured on the real page: "Add thesis starter views" switched the list to a
// view matching nothing, and the page said "Your notebook is empty", drew "How do you trade?" and the whole template
// picker, in an account of 15 notes.
describe('Task 2: an empty list in an account WITH notes says "No notes match this view."', () => {
  // The main list carries the filter in its address; the "All notes" count read (sort=title) never does.
  const filteredEmpty = [[/^\/api\/j2\/notes$/, (url) => (/[?&](ticker|savedViewId|tag)=/.test(url)
    ? { notes: [], total: 0 } : { notes: NOTES, total: NOTES.length })]]
  const emptyBlock = () => document.querySelector('[data-empty="filtered"]')

  it('a saved view matching nothing: the sentence and "Clear filter", nothing else', async () => {
    await renderTab('/journal/notebook?view=all', filteredEmpty)
    await chooseSavedView(SAVED_VIEWS[0].name)
    await waitFor(() => expect(emptyBlock()).not.toBeNull())
    expect(emptyBlock()).toHaveTextContent(/^No notes match this view\.\s*Clear filter$/)
    expect(within(emptyBlock()).getAllByRole('button').map((b) => b.textContent.trim())).toEqual(['Clear filter'])
    expect(screen.queryByText('No notes yet')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Import notes' })).toBeNull()
    expect(document.querySelector('[data-template-key]')).toBeNull()
    expect(screen.queryByText('How do you trade?')).toBeNull()
  })

  it('a ticker filter matching nothing says the same; "Clear filter" lands on All notes, with the notes', async () => {
    await renderTab('/journal/notebook?view=all&ticker=ZZZZ', filteredEmpty)
    await waitFor(() => expect(emptyBlock()).not.toBeNull())
    fireEvent.click(within(emptyBlock()).getByRole('button', { name: 'Clear filter' }))
    await waitFor(() => expect(emptyBlock()).toBeNull())
    expect(screen.getByTestId('where').textContent).toBe('?view=all')
    expect(await screen.findAllByText(NOTES[0].title)).not.toHaveLength(0)
  })

  it('CONTROL: an account with ZERO notes keeps its own empty state: the sentence, then the ways to begin, one main', async () => {
    await renderTab('/journal/notebook?view=all', [[/^\/api\/j2\/notes$/, { notes: [], total: 0 }]])
    expect(await screen.findByText('No notes yet')).toBeInTheDocument()
    const block = document.querySelector('[data-empty="none"]')
    expect(within(block).getAllByRole('button').map((b) => b.textContent.trim()))
      .toEqual(['New note', 'Choose a template', 'Import notes'])
    expect(block.querySelectorAll('.btn-primary')).toHaveLength(1)
    expect(document.querySelector('[data-template-key]')).toBeNull()   // the catalog waits behind its button
    expect(emptyBlock()).toBeNull()
  })
})
