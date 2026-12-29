/**
 * Finish program, lane KEYS3 (Q9): Ask from the keyboard.
 *
 * A member with the caret in a note was 11 keys from the Ask field (8 Tabs round the page to a
 * skip link, Enter, 2 Tabs, Enter), and after asking, focus was LOST: the question field is
 * disabled while the answer streams, and a browser drops focus from a disabled field to the
 * page. On a phone-sized screen the next Tab then started again at the sheet's Close button
 * (6 Tabs to Insert). 18 and 24 keys against a budget of 9.
 *
 *   - the command palette's "Ask about this note" asks for a door the open NOTE answers with its AI window;
 *   - when the answer ends and focus was lost, focus goes to the answer (never to the field: on
 *     a phone that would raise the keyboard over the answer). A member who moved keeps their place.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import AskPanel from './AskPanel'
import NoteEditorPage from './NoteEditorPage'
import { NOTEBOOK_DOORS, openNotebookDoor } from '../../lib/notebookDoors'
import { __resetNotebookFlags, latchNotebookFlags } from '../../lib/offline/notebookFlags'

Range.prototype.getClientRects = () => []
Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })

const NOTE = {
  id: 'n1', title: 'NVDA', subtitle: '', folderId: null, ticker: null, tags: [], heroImageUrl: null,
  updatedAt: '2026-01-01T00:00:00Z', isFavorite: false,
  bodyJson: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Margins held.' }] }] },
}
vi.mock('../../hooks/useJ2Notes', () => ({
  useJ2Note: () => ({ note: NOTE, isLoading: false, update: vi.fn(), refresh: vi.fn() }),
  recordNoteOpened: vi.fn(),
  setNoteFavorite: vi.fn(),
}))
const AUTH = { user: { id: 'u1' }, isPaid: true }
vi.mock('../../../../context/AuthContext', () => ({ useAuth: () => AUTH }))
vi.mock('../../hooks/useJ2NoteFolders', () => ({ default: () => ({ folders: [] }) }))
// The microphone has its own tests; it is kept out of this file's way.
vi.mock('../VoiceInputButton', async () => {
  const React = await import('react')
  return { default: React.forwardRef(() => null) }
})

function sse(events) {
  const enc = new TextEncoder()
  return new ReadableStream({
    start(c) {
      for (const ev of events) c.enqueue(enc.encode(`data: ${JSON.stringify(ev)}\n\n`))
      c.close()
    },
  })
}
const SOURCE = {
  n: 1, type: 'note', label: 'NVDA thesis', citation: 'exact', snippet: 's',
  navigation: { kind: 'note', note_id: 'n1' }, location: {}, payload: {}, stance: null, truncated: false,
}
const EVENTS = [
  { type: 'sources', scope: 'note', scopeLabel: 'This note', sources: [SOURCE], coverageNotice: null, independentSources: 1, noAnswer: false },
  { type: 'delta', text: 'Margins fell [1].' },
  { type: 'final', answer: 'Margins fell [1].', cited: [1], invalidCitations: [] },
]
const serveAnswer = () => {
  globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, body: sse(EVENTS), json: async () => ({}) })
}

beforeEach(() => {
  vi.restoreAllMocks()
  __resetNotebookFlags()
  latchNotebookFlags({ notebook_ask_insert_on: true })    // Q9 inserts the answer
})

describe('the note door opens Ask (lane KEYS3)', () => {
  it('the open note answers the door: its AI window opens at this note with the cursor in the question field', async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }))
    render(<MemoryRouter><NoteEditorPage noteId="n1" onBack={vi.fn()} showBack /></MemoryRouter>)
    await waitFor(() => expect(document.querySelector('.ProseMirror')?.editor).toBeTruthy())
    expect(screen.queryByRole('dialog')).toBeNull()
    let took
    act(() => { took = openNotebookDoor(NOTEBOOK_DOORS.ASK) })
    expect(took).toBe(true)
    expect(await screen.findByRole('tab', { name: 'Ask this note' })).toHaveAttribute('aria-selected', 'true')
    const ai = screen.getByRole('dialog', { name: 'AI' })
    expect(within(ai).getByText('Reads this note only.')).toBeInTheDocument()
    await waitFor(() => expect(document.activeElement).toBe(within(ai).getByRole('textbox')))
  })

  it('CONTROL: an Ask panel outside a note does not answer the note door', () => {
    render(<AskPanel scope="notebook" />)
    let took
    act(() => { took = openNotebookDoor(NOTEBOOK_DOORS.ASK) })
    expect(took).toBe(false)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('focus after the answer (lane KEYS3)', () => {
  async function askAndLoseFocus() {
    serveAnswer()
    render(<AskPanel scope="note" target="n1" autoOpen onInsert={() => true} />)
    const box = screen.getByRole('textbox')
    // the panel puts the cursor in its field two frames after it opens: let that land first
    await waitFor(() => expect(document.activeElement).toBe(box))
    fireEvent.change(box, { target: { value: 'margins?' } })
    // What a browser does when the focused field becomes disabled: focus falls to the page.
    // jsdom keeps focus on a disabled field (and will not blur one), so the fall is made here,
    // an instant before the Enter that disables it.
    act(() => { box.blur() })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(document.activeElement).toBe(document.body)
    return box
  }

  it('focus lost with the disabled field goes to the answer when it ends, and Insert is 3 stops on', async () => {
    await askAndLoseFocus()
    const answer = await screen.findByTestId('ask-answer')
    await screen.findByRole('button', { name: 'Insert into this note' })
    await waitFor(() => expect(document.activeElement).toBe(answer))
    expect(answer.tabIndex).toBe(-1)                          // focusable by script only
  })

  it('a member who moved somewhere during the wait keeps their place', async () => {
    await askAndLoseFocus()
    const close = screen.getByRole('button', { name: 'Close Ask' })
    close.focus()
    await screen.findByRole('button', { name: 'Insert into this note' })
    await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
    expect(document.activeElement).toBe(close)
  })
})
