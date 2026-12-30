// S11 (audit 2026-11-05): the notes list toolbar is ONE row -- View ▾, sort, AI, "+ New" with its ▾, and "…". The ▾
// opens the New note window (every way to start a note), the "…" holds what is done with the whole Notebook. These doors
// let a test say what it means ("press Export", "switch to the board") without each test re-learning which menu holds
// it. They press the REAL controls (trigger, then row), so a door that moved or vanished still fails.
import { beforeAll } from 'vitest'
import { act, fireEvent, screen, within } from '@testing-library/react'

const bar = () => screen.getByRole('toolbar', { name: 'Notes list tools' })
const NEW = 'More ways to start a note'
const OPTIONS = 'Options for the Notebook'

/** The rows of the "…". */
const IN_OPTIONS = ['Export', 'My tools', 'Manage templates']

function trigger(name) {
  return name === 'View'
    ? within(bar()).getByRole('button', { name: /^View:/ })
    : within(bar()).getByRole('button', { name })
}

function openMenu(triggerName) {
  const t = trigger(triggerName)
  if (t.getAttribute('aria-expanded') !== 'true') fireEvent.click(t)
  return screen.getByRole('menu', { name: triggerName })
}

function closeMenu(triggerName) {
  const t = trigger(triggerName)
  if (t.getAttribute('aria-expanded') === 'true') fireEvent.click(t)
}

/** Press a toolbar action: "Templates" is the ▾ (it opens the New note window), the others are rows of the "…". */
export function pressToolbar(name) {
  if (name === 'Templates') { fireEvent.click(trigger(NEW)); return }
  if (!IN_OPTIONS.includes(name)) throw new Error(`toolbarDoors: no door named ${name}`)
  fireEvent.click(within(openMenu(OPTIONS)).getByRole('menuitem', { name }))
}

/** Whether the "…" offers that action at all (it is opened, read, and closed again). */
export function toolbarOffers(name) {
  if (!IN_OPTIONS.includes(name)) throw new Error(`toolbarDoors: no door named ${name}`)
  const toolbar = screen.queryByRole('toolbar', { name: 'Notes list tools' })
  if (!toolbar || !within(toolbar).queryByRole('button', { name: OPTIONS })) return false
  const found = within(openMenu(OPTIONS)).queryAllByRole('menuitem', { name })
    .some((el) => !/phoneOnlyItem/.test(el.className))
  closeMenu(OPTIONS)
  return found
}

/** Load the New note window once, before any test in this scope waits on it: the rule of testing/lazyChunks.js (a
 *  test's wait measures the feature, never the first load of its code). Call it at the top of the file. */
export function preloadNewNoteWindow() {
  beforeAll(async () => { await import('../../components/notebook/TemplatePickerSheet') }, 300_000)
}

/** The New note window, once it is here. `open` presses the ▾ first. */
export async function newNoteWindow({ open = true } = {}) {
  if (open) pressToolbar('Templates')
  return screen.findByRole('dialog', { name: 'New note' })
}

/** One row of the New note window ("Voice note", "Import notes", "Draft a review", ...), once it is here. */
export async function newNoteRow(name, opts) {
  return within(await newNoteWindow(opts)).findByRole('button', { name })
}

/** Press a row of the New note window. */
export async function pressNewNoteRow(name, opts) {
  fireEvent.click(await newNoteRow(name, opts))
}

/** The View menu's row for a mode (`short` is "List", "Cards", "Table", "Board", ...). Opens the menu. */
export function viewOption(short) {
  const menu = openMenu('View')
  // Simplify pass 2 (C1): Graph and Timeline are in the menu's "More views" second view; the door presses it first.
  // From inside that second view, a first-view mode is one "Back" away.
  const find = () => within(menu).queryByRole('menuitemradio', { name: short })
  if (find()) return find()
  const back = within(menu).queryByRole('menuitem', { name: 'Back to View' })
  if (back) fireEvent.click(back)
  if (find()) return find()
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'More views' }))
  return within(menu).getByRole('menuitemradio', { name: short })
}

/** Switch the list to a view mode by its short name, through the View menu. */
export function chooseView(short) {
  fireEvent.click(viewOption(short))
}

/** The mode the View trigger says is on ("List", "Board", ...). */
export function currentView() {
  return trigger('View').textContent.replace(/^View:\s*/, '').trim()
}

// "Save this view" is the last row of the menu's "Saved views" group, whose code comes by itself: without this wait "not
// offered" would only say that the group was still on its way.
const savedViewsHere = () => act(async () => { await import('../../components/notebook/SavedViewsMenuGroup') })

/** Whether the View menu offers "Save this view" in the current mode (opened, read, closed). */
export async function offersSaveView() {
  const menu = openMenu('View')
  await savedViewsHere()
  const found = Boolean(within(menu).queryByRole('menuitem', { name: 'Save this view' }))
  closeMenu('View')
  return found
}

/** Press "Save this view" inside the View menu. */
export async function pressSaveView() {
  const menu = openMenu('View')
  await savedViewsHere()
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'Save this view' }))
}

// Notebook simplify, Task 2: the saved views are the View menu's "Saved views" group (they left the folders panel).
/** The View menu's "Saved views" group, once the saved-views list has arrived. Opens the menu. */
export async function savedViewsGroup() {
  const menu = openMenu('View')
  return within(menu).findByRole('group', { name: 'Saved views' })
}

/** Apply a saved view by its name, through the View menu. */
export async function chooseSavedView(name) {
  const group = await savedViewsGroup()
  fireEvent.click(await within(group).findByRole('menuitemradio', { name }))
}

/** Press a saved view's "Rename" or "Delete" in the View menu. */
export async function pressSavedViewAction(action, name) {
  const group = await savedViewsGroup()
  fireEvent.click(await within(group).findByRole('menuitem', { name: `${action} ${name}` }))
}
