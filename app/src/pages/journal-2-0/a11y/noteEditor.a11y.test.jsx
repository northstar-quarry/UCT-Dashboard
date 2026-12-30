// app/src/pages/journal-2-0/a11y/noteEditor.a11y.test.jsx
//
// A1: the note editor, and the editor with each of its popups OPEN (slash menu,
// find bar with replace, outline, colour picker, table bar, emoji menu, note-
// link menu, link-paste menu, the link window, the AI window on writing help,
// history with its version preview, the Insert panel). The real NoteEditorPage over a real TipTap
// editor; only the network is faked. Each popup is opened through the same
// door a member uses (a button, a typed trigger, a caret in a table), and the
// recipe asserts it is on screen before axe runs.
import { describe, beforeEach, expect } from 'vitest'
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react'
import { TextSelection } from '@tiptap/pm/state'
import { installFetch, landPendingAutosave, latchWave8Flags, Providers } from './fixtures'
import { axeSurface } from './surface'
import NoteEditorPage from '../components/notebook/NoteEditorPage'
import NoteMenuActions from '../components/notebook/NoteMenuActions'
import { linkPasteKey } from '../lib/linkPasteOffer'
import { pressRow } from '../lib/testing/card.testkit'
import { noteOption, noteOptions, openAi, optionGroups, pressFormat } from '../lib/testing/note.testkit'

// jsdom performs no layout: a caret measured for a popup needs a Range box.
if (!Range.prototype.getClientRects) Range.prototype.getClientRects = () => []
if (!Range.prototype.getBoundingClientRect) {
  Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })
}

const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })

async function renderEditor() {
  render(
    <Providers route="/journal/notebook?note=n1">
      <NoteEditorPage
        noteId="n1"
        onBack={() => {}}
        showBack={false}
        noteMenu={(note, api) => <NoteMenuActions note={note} onUnlock={api?.unlockNote} onChanged={() => {}} />}
      />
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

function caretAtText(editor, text) {
  let at = null
  editor.state.doc.descendants((n, pos) => { if (at == null && n.isText && n.text.includes(text)) at = pos + 1 })
  act(() => { editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at))) })
}

function caretAtEnd(editor) {
  act(() => { editor.commands.focus('end') })
}

for (const flagsOn of [true, false]) {
  describe(`note editor (wave-8 flags ${flagsOn ? 'ON' : 'OFF'})`, () => {
    beforeEach(() => { installFetch(); latchWave8Flags(flagsOn) })

    axeSurface(`editor${flagsOn ? '' : ':flags-off'}`, async () => {
      await renderEditor()
      screen.getByRole('toolbar', { name: 'Editor toolbar' })
      // Wave 10 lane K2 (D-3): the page-level actions sit behind "Options for this note"; it is
      // OPENED here so axe reads everything inside it, not only the closed button.
      noteOptions()
      expect(optionGroups().map((g) => g.name)).toEqual(['This note', 'Share and export', 'Tools'])
      await screen.findByText('Sym')   // the note's table rendered
    })
  })
}

describe('note editor popups', () => {
  beforeEach(() => { installFetch(); latchWave8Flags(true, { notebook_writing_help_enabled: true }) })

  axeSurface('editor-slash', async () => {
    const editor = await renderEditor()
    caretAtEnd(editor)
    act(() => { editor.commands.insertContent('/') })
    await waitFor(() => expect(document.getElementById('uct-slash-menu')).not.toBeNull())
    await landPendingAutosave()
  })

  axeSurface('editor-find', async () => {
    await renderEditor()
    fireEvent.click(noteOption('Find in note'))
    const bar = await screen.findByRole('search', { name: 'Find in note' })
    pressRow('Replace', { name: 'Find options' })
    await waitFor(() => expect(bar.querySelectorAll('input').length).toBeGreaterThan(1))
  })

  axeSurface('editor-outline', async () => {
    await renderEditor()
    fireEvent.click(noteOption('Outline'))
    await screen.findAllByText('Setup')
    await settle()
  })

  axeSurface('editor-color', async () => {
    await renderEditor()
    pressFormat('Text color and highlight')
    const picker = await screen.findByRole('group', { name: 'Text color and highlight' })
    expect(within(picker).getAllByRole('button').length).toBeGreaterThan(10)
  })

  axeSurface('editor-table', async () => {
    const editor = await renderEditor()
    caretAtText(editor, 'NVDA')
    await screen.findByRole('toolbar', { name: 'Table' })
  })

  axeSurface('editor-emoji', async () => {
    const editor = await renderEditor()
    caretAtEnd(editor)
    act(() => { editor.commands.insertContent(' :smi') })
    await waitFor(() => expect(document.getElementById('uct-emoji-menu')).not.toBeNull())
    await landPendingAutosave()
  })

  // P0.9: the `@` date list, opened the way a member opens it (a typed "@"), then its
  // "Pick a date" row chosen so the date input is on screen too.
  axeSurface('editor-date-suggest', async () => {
    const editor = await renderEditor()
    caretAtEnd(editor)
    act(() => { editor.commands.insertContent(' @') })
    const listbox = await waitFor(() => {
      const el = document.getElementById('uct-date-suggest')
      if (!el) throw new Error('the date list did not open')
      return el
    })
    // Non-vacuity: the choices exist, not an empty shell.
    const names = Array.from(listbox.querySelectorAll('[role="option"]')).map((o) => o.textContent)
    if (!names.some((t) => t.startsWith('Today')) || !names.some((t) => t.startsWith('Tomorrow'))) {
      throw new Error(`the date list has no Today/Tomorrow rows: ${JSON.stringify(names)}`)
    }
    fireEvent.mouseDown(screen.getByRole('option', { name: /Pick a date/ }))
    await screen.findByLabelText('Pick a date')
    await landPendingAutosave()
  })

  axeSurface('editor-note-link', async () => {
    const editor = await renderEditor()
    caretAtEnd(editor)
    act(() => { editor.commands.insertContent('[[wee') })
    await waitFor(() => expect(document.querySelector('[id^="uct-note-link"], [role="listbox"][aria-label*="ote"]')).not.toBeNull())
    await settle(350)
    await landPendingAutosave()
  })

  axeSurface('editor-link-paste', async () => {
    const editor = await renderEditor()
    caretAtText(editor, 'Intro line')
    const from = editor.state.selection.from
    const url = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
    act(() => {
      editor.view.dispatch(editor.state.tr.insertText(url, from).setMeta(linkPasteKey, {
        offer: { from, to: from + url.length, url, preview: true, embed: true },
      }))
    })
    await screen.findByRole('toolbar', { name: 'Pasted link' })
    await landPendingAutosave()
  })

  axeSurface('editor-writing-help', async () => {
    const editor = await renderEditor()
    caretAtText(editor, 'Intro line')
    const win = await openAi('Writing help')
    within(win).getByRole('button', { name: 'Write it' })
    await settle()
  })

  // The AI window's first part: the question field, what it reads, and its example questions.
  axeSurface('editor-ask', async () => {
    await renderEditor()
    const win = await openAi('Ask this note')
    within(win).getByRole('textbox')
    expect(screen.getByTestId('ai-reads').textContent).toMatch(/^Reads this note only\./)   // then its "?"
    await settle()
  })

  axeSurface('editor-link', async () => {
    const editor = await renderEditor()
    caretAtText(editor, 'Intro line')
    fireEvent.click(screen.getByRole('button', { name: 'Insert link' }))
    const win = await screen.findByRole('dialog', { name: 'Add a link' })
    const field = within(win).getByRole('textbox', { name: 'Address' })
    fireEvent.change(field, { target: { value: 'not an address' } })
    fireEvent.click(within(win).getByRole('button', { name: 'Add' }))
    await within(win).findByRole('alert')      // read with its problem said, the state with the most to read
    expect(field.getAttribute('aria-invalid')).toBe('true')
    await settle()
  })

  axeSurface('editor-history', async () => {
    await renderEditor()
    fireEvent.click(noteOption('Version history'))   // K2 (D-3): History is in the options
    await screen.findByTestId('note-version-preview')
    await settle()
  })

  axeSurface('editor-palette', async () => {
    await renderEditor()
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }))
    const panel = await screen.findByRole('dialog', { name: 'Insert into this note' })
    const list = await within(panel).findByRole('listbox', { name: 'What to insert' })
    expect(within(list).getAllByRole('option').length).toBeGreaterThan(20)
  })
})
