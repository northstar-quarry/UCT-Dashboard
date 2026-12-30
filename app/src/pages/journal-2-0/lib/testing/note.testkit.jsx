// What a test does in an open note (components/notebook/NoteEditorPage.jsx): press a row of its options, open the AI window
// on one of its parts, and take something from the format bar's "Aa" menu.
//
// Lives under lib/testing/ (test infrastructure by its path, components/screener/reachable.test.js TEST_INFRA).
import { fireEvent, screen, waitFor, within } from '@testing-library/react'

export const NOTE_OPTIONS = 'Options for this note'
export const FORMATTING = 'More formatting'

/** The note's "…". `scope`: `within(el)` when more than one note is open. */
export const optionsButton = (scope = screen) => scope.getByRole('button', { name: NOTE_OPTIONS })
/** Opens the note's options (or leaves them open) and returns their panel. */
export function noteOptions(scope = screen) {
  const btn = optionsButton(scope)
  if (btn.getAttribute('aria-expanded') !== 'true') fireEvent.click(btn)
  return document.getElementById(btn.getAttribute('aria-controls'))
}
/** One row of the note's options, by its name. */
export const noteOption = (name, scope) => within(noteOptions(scope)).getByRole('button', { name })
/** The options' groups in order, each with the words of its rows. */
export const optionGroups = (scope) => within(noteOptions(scope)).getAllByRole('group').map((g) => ({
  name: g.getAttribute('aria-label'),
  rows: within(g).queryAllByRole('button').map((b) => b.getAttribute('aria-label') || b.textContent),
}))

export const aiButton = (scope = screen) => scope.getByRole('button', { name: 'AI' })
/** Opens the AI window on one of its parts ('Ask this note', 'Ask all notes', 'Writing help') and returns the window, once it
 *  has put the cursor where it belongs. */
export async function openAi(part = 'Ask this note', scope = screen) {
  const btn = aiButton(scope)
  if (btn.getAttribute('aria-expanded') !== 'true') fireEvent.click(btn)
  const tab = await screen.findByRole('tab', { name: part })
  if (tab.getAttribute('aria-selected') !== 'true') { tab.focus(); fireEvent.click(tab) } // a press focuses what it is on
  const win = screen.getByRole('dialog', { name: 'AI' })
  await waitFor(() => { if (!win.contains(document.activeElement)) throw new Error('the AI window has not taken the focus') })
  return win
}

export const formatButton = (scope = screen) => scope.getByRole('button', { name: FORMATTING })
const formatMenu = () => screen.queryByRole('menu', { name: FORMATTING })
/** Opens "Aa" (or leaves it open) and returns its rows. */
export function formatRows(scope) {
  if (!formatMenu()) fireEvent.click(formatButton(scope))
  return [...formatMenu().querySelectorAll('[role^="menuitem"]')]
}
/** One row of "Aa", by its words. */
export function formatRow(name, scope) {
  const rows = formatRows(scope)
  const row = rows.find((r) => r.textContent.trim() === name)
  if (!row) throw new Error(`no row ${name} in "Aa": ${rows.map((r) => r.textContent.trim()).join(' | ')}`)
  return row
}
/** Opens "Aa" and presses a row. */
export const pressFormat = (name, scope) => fireEvent.click(formatRow(name, scope))
