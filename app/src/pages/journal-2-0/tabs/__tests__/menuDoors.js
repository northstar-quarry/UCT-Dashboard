// The Notebook's two small doors, for tests: a row's "…" (library/MoreMenu.jsx, the folder panel's row options) and a
// choice (components/chart/ChoiceMenu.jsx: "Sector: Any sector" opens a list). They press the REAL controls, so a door
// that moved or vanished still fails.
import { fireEvent, screen, within } from '@testing-library/react'

const lastMenu = () => screen.getAllByRole('menu').at(-1)

/** The "…" of a row, by the row's name. */
export const optionsOf = (name, root = screen) => root.getByRole('button', { name: `Options for ${name}` })

/** Open a row's "…"; its menu. */
export function openOptions(name, root = screen) {
  const btn = optionsOf(name, root)
  if (btn.getAttribute('aria-expanded') !== 'true') fireEvent.click(btn)
  return lastMenu()
}

/** Press one action of a row's "…". */
export function pressOption(name, action, root = screen) {
  fireEvent.click(within(openOptions(name, root)).getByRole('menuitem', { name: action }))
}

/** What a row's "…" offers, in order. The menu stays open. */
export const optionsOffered = (name, root = screen) =>
  within(openOptions(name, root)).getAllByRole('menuitem').map((el) => el.textContent.trim())

/** One row of the "…" in the bar of the selected notes ("Move to Trash", "Add to favorites", ...). */
export const pressBulk = (action) => pressOption('the selected notes', action)

/** "Move to" in that bar: its list, then a folder by its path (a press moves at once). */
export async function moveSelectedTo(folder) {
  const bar = screen.getByRole('group', { name: 'Actions for the selected notes' })
  fireEvent.click(within(bar).getByRole('button', { name: /^Move to/ }))
  const list = screen.getByRole('menu', { name: 'Folder to move the selected notes to' })
  fireEvent.click(await within(list).findByRole('menuitem', { name: folder }))
}

/** "Export as" in that bar: the "…", its second view, then a format. */
export function exportSelectedAs(format) {
  pressBulk('Export as')
  fireEvent.click(within(screen.getByRole('group', { name: 'Export the selected notes as' })).getByRole('menuitem', { name: format }))
}

/** The button of a choice, by the choice's name. */
export const choiceBtn = (label, root = screen) =>
  root.getByRole('button', { name: (n) => n.startsWith(`${label}: `) })

/** What a choice is set to. */
export const chosen = (label, root = screen) => choiceBtn(label, root).getAttribute('aria-label').slice(label.length + 2)

/** Open a choice; its list. */
export function openChoice(label, root = screen) {
  fireEvent.click(choiceBtn(label, root))
  return screen.getByRole('listbox')
}

/** Pick an option of a choice. */
export function choose(label, option, root = screen) {
  fireEvent.click(within(openChoice(label, root)).getByRole('option', { name: option }))
}

/** What a choice offers, in order. Its list is closed again. */
export function choicesOf(label, root = screen) {
  const names = within(openChoice(label, root)).getAllByRole('option').map((el) => el.textContent.replace('✓', '').trim())
  fireEvent.keyDown(choiceBtn(label, root), { key: 'Escape' })
  return names
}

// ── The Template library (components/notebook/TemplateGallery.jsx) ──
const filterBtn = (root) => root.getByRole('button', { name: /^Filter/ })
const filterRows = (root) => {
  if (filterBtn(root).getAttribute('aria-expanded') !== 'true') fireEvent.click(filterBtn(root))
  return [...screen.getByRole('menu', { name: 'Filter' }).querySelectorAll('[role^="menuitem"]')]
}
const filterRow = (root, name) => {
  const row = filterRows(root).find((el) => el.textContent.trim() === name || el.textContent.trim().startsWith(`${name}: `))
  if (!row) throw new Error(`the library's Filter has no row "${name}"`)
  return row
}

/** Its Filter menu: press one row ("Shared by you"), or one row of the list behind it ('Type', 'Page layouts'). */
export function libraryFilter(name, choice = null, root = screen) {
  fireEvent.click(filterRow(root, name))
  if (choice) fireEvent.click(screen.getByRole('menuitemradio', { name: choice }))
}

/** What that menu offers, in order, or what the list behind one of its rows offers. The menu is closed again. */
export function libraryFilterOffers(name = null, root = screen) {
  if (name) fireEvent.click(filterRow(root, name))
  const names = filterRows(root).map((el) => el.textContent.trim()).filter((text) => !name || text !== 'Back')
  fireEvent.click(filterBtn(root))
  return names
}

/** What is chosen in the list behind one row of that menu; the row's whole words when nothing is. */
export const libraryFiltered = (name, root = screen) => {
  const words = filterRow(root, name).textContent.trim()
  fireEvent.click(filterBtn(root))
  return words.replace(`${name}: `, '')
}
