// The widget builder's settings and their pages, for tests. A setting ("What to look at: Closed trades. Change") opens
// its list as a page of the window, a press on a row picks, and Back returns. They press the REAL controls, so a page
// that moved or vanished still fails.
import { fireEvent, screen, within } from '@testing-library/react'

const settingBtn = (name) =>
  screen.getByRole('button', { name: (n) => n.startsWith(`${name}: `) && n.endsWith('. Change') })
const says = (name) => settingBtn(name).getAttribute('aria-label').slice(name.length + 2, -'. Change'.length)
const press = (name, root = screen) => fireEvent.click(root.getByRole('button', { name }))
const page = (list) => within(screen.getByRole('list', { name: list }))

/** Leave the page that is open (Escape does the same). */
export const goBack = () => press('Back to the widget')

// ── what to look at ──
export const source = () => says('What to look at')
export const openSources = () => { fireEvent.click(settingBtn('What to look at')); return page('What to look at') }
export const pickSource = (label) => press(label, openSources())
/** Every row of that page, in order; the page is closed again. */
export function sourcesOffered() {
  const names = openSources().getAllByRole('button').map((b) => b.getAttribute('aria-label') || b.textContent)
  goBack()
  return names
}

// ── which ones ──
export const range = () => says('Date range')
export const openRanges = () => { fireEvent.click(settingBtn('Date range')); return page('Date ranges') }
export const pickRange = (label) => press(label, openRanges())
/** "Add a filter": the page of its fields. */
export const openFields = () => { press('Add a filter'); return page('Fields') }
/** "Add a filter", then a field: the editor of the new filter is open. */
export const startFilter = (field) => press(field, openFields())

// ── what to measure ──
export const openMeasures = () => press('Add a measure')
/** Take a measure in or out on the page that is open. */
export const pressMeasure = (label) => press(label)
/** "Add a measure", a row, and back to the widget. */
export function addMeasure(label) {
  openMeasures()
  pressMeasure(label)
  goBack()
}

// ── split it by ──
export const openSplit = () => {
  fireEvent.click(screen.getByRole('button', { name: /^(No split\. Pick one|Split by .+\. Change)$/ }))
  return page('Fields')
}
export const splitBy = (label) => press(label, openSplit())
export const openSecondSplit = () => {
  fireEvent.click(screen.getByRole('button', { name: /^(No second split\. Pick one|Then by .+\. Change)$/ }))
  return page('Fields')
}
export const thenSplitBy = (label) => press(label, openSecondSplit())

// ── show it as ──
export const view = () => says('Show it as')
export const openViews = () => { fireEvent.click(settingBtn('Show it as')); return page('Views') }
export const pickView = (label) => press(label, openViews())
