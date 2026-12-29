// S7 (audit 2026-11-05, one vocabulary): the note menu's "Delete" reads "Move to Trash" (and its question "Move this note to Trash?"), the sidebar's word; the rails below follow the new words.
// app/src/pages/journal-2-0/a11y/focusFlows.test.jsx
//
// A4: where focus LANDS after each of the Notebook's everyday actions. A
// keyboard or screen-reader member who opens, leaves, deletes, asks, finds or
// dismisses a popup must end up somewhere that makes sense -- never dropped on
// <body> at the top of the page because the element that held focus was
// unmounted. Each rail asserts `document.activeElement` after the action
// settles, over the real NotebookTab / NoteEditorPage with only the network
// faked (fixtures.jsx).
//
//   open a note from the list          -> the note's heading, NEVER a field
//                                         (final-review fix I-1)
//   make a new BLANK note              -> its body (13Q-2; a template -> its title)
//   go back to the list (history Back) -> the row that opened it
//   delete it through ConfirmModal     -> the NEXT row, or the pane heading
//   close the AI window                -> the "AI" button
//   close find                         -> the editor
//   Escape in the slash / emoji menu   -> the editor, caret unmoved
//   close the colour picker            -> the "Aa" button it opened from
//   close the outline                  -> the note's "…"
//   close a Notebook Sheet (Save view) -> the button that opened it
//   the skip link                      -> the note, or the notes list heading
//
// ⭐ The emoji picker has no toolbar toggle: it is opened by typing `:` in the
// note, so the editor caret IS its toggle, exactly as for the slash menu.
import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react'
import { useNavigate } from 'react-router-dom'
import { installFetch, landPendingAutosave, latchWave8Flags, noteDetail, NOTES, Providers } from './fixtures'
import { pressSaveView } from '../tabs/__tests__/toolbarDoors'
import NotebookTab from '../tabs/NotebookTab'
import NoteEditorPage from '../components/notebook/NoteEditorPage'
import { aiButton, formatButton, noteOption, openAi, optionsButton, pressFormat } from '../lib/testing/note.testkit'

if (!Range.prototype.getClientRects) Range.prototype.getClientRects = () => []
if (!Range.prototype.getBoundingClientRect) {
  Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })
}

const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const active = () => document.activeElement

let navigate = null
function NavProbe() { navigate = useNavigate(); return null }

// ── the tab ────────────────────────────────────────────────────────────────

async function renderTab(route = '/journal/notebook?folder=f1') {
  render(<Providers route={route}><NavProbe /><NotebookTab /></Providers>)
  await screen.findAllByText('Theses')
  const pane = document.getElementById('notebook-pane')
  await waitFor(() => expect(pane.querySelectorAll('[data-note-card-id]').length).toBeGreaterThan(1))
  await settle()
  return pane
}

const rowOrder = (pane) => [...pane.querySelectorAll('[data-note-card-id]')].map((el) => el.getAttribute('data-note-card-id'))
const rowFor = (pane, id) => pane.querySelector(`[data-note-card-id="${id}"]`)
const titleInput = () => screen.findByRole('textbox', { name: 'Note title' })
/** The open note's heading: what an existing note's open focuses (I-1). */
const noteHeading = () => waitFor(() => {
  const h = document.querySelector('#notebook-pane [data-note-landmark]')
  if (!h) throw new Error('no note heading yet')
  return h
})
/** Whether `el` takes typed text: a field, or anything editable. */
// (jsdom does not implement `isContentEditable`, so the attribute is read too --
// otherwise the editor's own contenteditable root would read as "takes no text")
const takesText = (el) => Boolean(el && (el.isContentEditable || el.getAttribute?.('contenteditable') === 'true'
  || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)))

async function openFromList(pane, id) {
  const row = rowFor(pane, id)
  row.focus()
  fireEvent.click(row)
  await titleInput() // the note has loaded
  const heading = await noteHeading()
  await waitFor(() => expect(active()).toBe(heading))
  await settle()
  return heading
}

async function deleteOpenNote() {
  const pane = document.getElementById('notebook-pane')
  fireEvent.click(noteOption('Move to Trash', within(pane)))
  const dialog = await screen.findByRole('dialog', { name: /Move this note to Trash\?/ })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Move to Trash' }))
  // A note this device still holds unsent words for asks first (wave 6 item
  // 11); jsdom's editor can read as "ahead" of the fixture. Trash anyway.
  await settle(60)
  const anyway = screen.queryByRole('button', { name: /Trash anyway/ })
  if (anyway) fireEvent.click(anyway)
}

describe('focus in the Notebook tab', () => {
  beforeEach(() => { installFetch(); latchWave8Flags(true); navigate = null })

  // ⛔⛔ Final-review fix I-1. This rail used to assert the TITLE INPUT, and
  // that was the defect: a live caret in an existing note's title took a
  // reader's Space as a title edit (autosave wrote it) and raised a phone's
  // keyboard on every open. An existing note lands on its heading.
  it('opening an existing note from the list focuses its heading, never a field', async () => {
    const pane = await renderTab()
    const [first] = rowOrder(pane)
    const heading = await openFromList(pane, first)
    expect(heading.tagName).toBe('H2')
    expect(heading.tabIndex).toBe(-1)
    expect(heading.textContent).toBe('NVDA thesis') // announced by the note's own title
    expect(takesText(active())).toBe(false)
    expect(screen.getByRole('heading', { level: 2, name: 'NVDA thesis' })).toBe(active())
    // and it is the note pane's own heading, inside the pane that wears the ring
    expect(active().closest('[data-note-pane="main"]')).not.toBeNull()
  })

  // ⛔ Wave 13Q-2 (`be4fcd588d`, decision Q1 "new blank note, cursor in body"):
  // a BLANK new note has nothing in its title worth a look first, so it opens
  // with focus in the note BODY, not the title -- NotebookTab passes
  // `openFocus="body"` and NoteEditorPage's attach-polling effect places the
  // caret. This rail used to assert the title and went red the day that
  // decision landed (it fails identically on the clean base b06ec4fd85). The
  // a11y property it guards is unchanged and still asserted in full: focus is
  // NOT dropped on <body>, and it lands somewhere that takes typed text, inside
  // the note that was just made. A TEMPLATE pick still lands on the title --
  // NotebookTab.test.jsx pins both halves of that split.
  it('making a NEW blank note puts focus in its body (typing it is the next act)', async () => {
    const fresh = noteDetail({ id: 'n9', title: '', subtitle: '' })
    installFetch([
      // POST /api/j2/notes answers the created note; the list GET reads `notes`
      [/^\/api\/j2\/notes$/, { note: fresh, notes: NOTES, total: NOTES.length }],
      [/^\/api\/j2\/notes\/n9$/, { note: fresh }],
    ])
    const pane = await renderTab()
    fireEvent.click(within(pane).getByRole('button', { name: /^\+\s?New$/ }))
    // The note loads, its editor attaches, and the attach-polling effect places
    // the caret across animation frames -- in jsdom that chain needs real time
    // inside act() to advance, so this polls with `settle` (bounded, ~5 s)
    // rather than waitFor. The ProseMirror root is found by its label: jsdom
    // gives a contenteditable div no implicit textbox role.
    const bodyEl = () => document.querySelector('[data-note-pane="main"] [aria-label="Note body"]')
    for (let i = 0; i < 50 && !(bodyEl() && active() === bodyEl()); i += 1) await settle(100)
    const body = bodyEl()
    expect(body, 'the new note never rendered its body').not.toBeNull()
    expect(document.querySelector('[aria-label="Note title"]'), 'the new note never loaded').not.toBeNull()
    expect(active()).toBe(body)
    expect(active()).not.toBe(document.body)
    expect(takesText(active())).toBe(true)
    expect(active().closest('[data-note-pane="main"]')).not.toBeNull()
  })

  it('going back to the list puts focus on the row that opened the note', async () => {
    const pane = await renderTab()
    const [, second] = rowOrder(pane)
    await openFromList(pane, second)
    act(() => { navigate(-1) })
    await waitFor(() => expect(active()?.getAttribute('data-note-card-id')).toBe(second))
  })

  it('a member who clicked into the sidebar keeps focus there when the note closes', async () => {
    const pane = await renderTab()
    const [first] = rowOrder(pane)
    await openFromList(pane, first)
    const allNotes = screen.getAllByRole('button').find((b) => /^All notes/.test(b.textContent || ''))
    allNotes.focus()
    fireEvent.click(allNotes)
    await settle()
    // F3 (screen-reader pass 2026-10-09): the sidebar's focus target is the ROW (treeitem) the
    // button sits in, so a click on "All notes" leaves focus on that row -- in the sidebar, not
    // stolen by the pane. ⚰️ This asserted the BUTTON itself, which is what kept NVDA in browse mode.
    expect(active()).toBe(allNotes.closest('[role="treeitem"]'))
    expect(active().getAttribute('role')).toBe('treeitem')
  })

  it('deleting a note through ConfirmModal puts focus on the NEXT row', async () => {
    const pane = await renderTab()
    const order = rowOrder(pane)
    await openFromList(pane, order[0])
    await deleteOpenNote()
    await waitFor(() => expect(active()?.getAttribute('data-note-card-id')).toBe(order[1]))
  })

  it('deleting the LAST row puts focus on the pane heading, which then shows', async () => {
    const pane = await renderTab()
    const order = rowOrder(pane)
    await openFromList(pane, order[order.length - 1])
    await deleteOpenNote()
    await waitFor(() => expect(active()?.tagName).toBe('H2'))
    expect(active().textContent).toBe('Notes in this folder')
    expect(active().tabIndex).toBe(-1)
  })

  it('the skip link is the first focusable thing in the tab, and it moves focus', async () => {
    const pane = await renderTab()
    const wrap = pane.parentElement
    const focusables = wrap.querySelectorAll('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])')
    const skip = focusables[0]
    expect(skip.textContent).toBe('Skip to notes list')
    fireEvent.click(skip)
    expect(active()).toBe(within(pane).getByRole('heading', { level: 2, name: 'Notes in this folder' }))

    // with a note open it says so, and lands in the note's title
    await openFromList(pane, rowOrder(pane)[0])
    const skip2 = wrap.querySelector('a[href="#notebook-pane"]')
    expect(skip2.textContent).toBe('Skip to note')
    skip2.focus()
    fireEvent.click(skip2)
    expect(active()).toBe(screen.getByRole('textbox', { name: 'Note title' }))
  })

  it('a Notebook Sheet (Save view) gives focus back to the button that opened it', async () => {
    const pane = await renderTab()
    // S11: Save this view is a row of the View menu; the menu hands focus back to its trigger before the
    // window opens, so the trigger is the button the window returns focus to.
    const opener = within(pane).getByRole('button', { name: /^View:/ })
    opener.focus()
    await pressSaveView()
    const field = await screen.findByRole('textbox', { name: /name/i })
    await waitFor(() => expect(active()).toBe(field))
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('textbox', { name: /name/i })).toBeNull())
    expect(active()).toBe(opener)
  })
})

// ── the editor ─────────────────────────────────────────────────────────────

async function renderEditor() {
  render(
    <Providers route="/journal/notebook?note=n1">
      <NoteEditorPage noteId="n1" onBack={() => {}} showBack={false} />
    </Providers>,
  )
  await screen.findByPlaceholderText('Title')
  const dom = await waitFor(() => {
    const el = document.querySelector('.ProseMirror')
    if (!el?.editor) throw new Error('editor not mounted')
    return el
  })
  await settle()
  return dom.editor
}

// TipTap's focus command lands on the next animation frame, which on a busy machine comes after the menu
const caretAtEnd = async (editor) => {
  act(() => { editor.commands.focus('end') })
  await waitFor(() => expect(active()).toBe(editor.view.dom))
}

describe('focus in the note editor', () => {
  beforeEach(() => { installFetch(); latchWave8Flags(true) })

  it('closing the AI window gives focus back to the "AI" button, by its × and by Escape', async () => {
    await renderEditor()
    for (const how of ['×', 'Escape']) {
      aiButton().focus()
      const win = await openAi('Ask this note')
      const close = within(win).getByRole('button', { name: 'Close AI' })
      close.focus()
      if (how === '×') fireEvent.click(close)
      else fireEvent.keyDown(close, { key: 'Escape' })
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'AI' })).toBeNull())
      expect(active(), how).toBe(aiButton())
    }
  })

  it('closing the find bar gives focus back to the note', async () => {
    const editor = await renderEditor()
    fireEvent.click(noteOption('Find in note'))
    const bar = await screen.findByRole('search', { name: 'Find in note' })
    const input = within(bar).getByRole('searchbox', { name: 'Find in note' })
    await waitFor(() => expect(active()).toBe(input))
    fireEvent.keyDown(input, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('search', { name: 'Find in note' })).toBeNull())
    // TipTap's focus command lands on the next animation frame
    await waitFor(() => expect(active()).toBe(editor.view.dom))
  })

  it('Escape in the slash menu leaves focus in the note, caret unmoved', async () => {
    const editor = await renderEditor()
    await caretAtEnd(editor)
    act(() => { editor.commands.insertContent('/') })
    await waitFor(() => expect(document.getElementById('uct-slash-menu')).not.toBeNull())
    const caret = editor.state.selection.from
    expect(active()).toBe(editor.view.dom)
    fireEvent.keyDown(editor.view.dom, { key: 'Escape' })
    await settle()
    expect(active()).toBe(editor.view.dom)
    expect(editor.state.selection.from).toBe(caret)
    await landPendingAutosave()
  })

  it('Escape in the emoji menu leaves focus in the note, caret unmoved', async () => {
    const editor = await renderEditor()
    await caretAtEnd(editor)
    act(() => { editor.commands.insertContent(' :smi') })
    await waitFor(() => expect(document.getElementById('uct-emoji-menu')).not.toBeNull())
    const caret = editor.state.selection.from
    fireEvent.keyDown(editor.view.dom, { key: 'Escape' })
    await settle()
    expect(active()).toBe(editor.view.dom)
    expect(editor.state.selection.from).toBe(caret)
    await landPendingAutosave()
  })

  it('closing the colour picker gives focus back to the "Aa" it was opened from', async () => {
    await renderEditor()
    formatButton().focus()
    pressFormat('Text color and highlight')
    const picker = screen.getByRole('group', { name: 'Text color and highlight' })
    await waitFor(() => expect(picker.contains(active())).toBe(true)) // focus went INTO the picker
    fireEvent.keyDown(active(), { key: 'Escape' })
    await waitFor(() => expect(picker.isConnected).toBe(false))
    expect(active()).toBe(formatButton())
  })

  // S10 (audit 2026-11-05, M4): Outline is a row of the note's options; the row hides with them, so closing the outline
  // gives focus to their button, the control that stays on screen (never <body>).
  it('closing the outline gives focus back to the "…" it was opened from', async () => {
    await renderEditor()
    const door = optionsButton()
    door.focus()
    const toggle = noteOption('Outline')
    fireEvent.click(toggle)
    const item = (await screen.findAllByText('Setup')).map((el) => el.closest('button[data-outline-item]')).find(Boolean)
    item.focus()
    fireEvent.keyDown(item, { key: 'Escape' })
    await waitFor(() => expect(toggle.getAttribute('aria-expanded')).toBe('false'))
    expect(active()).toBe(door)
  })
})
