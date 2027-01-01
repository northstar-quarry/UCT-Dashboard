import { render, screen, waitFor, act, fireEvent, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { TextSelection } from '@tiptap/pm/state'
import { __resetNotebookFlags, latchNotebookFlags } from '../../lib/offline/notebookFlags'
import { choose } from '../../lib/testing/card.testkit'
import { aiButton, openAi } from '../../lib/testing/note.testkit'

// Wave 7 lane H (H2) — writing help in the REAL editor page.
//
// ⛔⛔ The load-bearing rail: while the draft is streaming and while it sits in
// the preview, the NOTE IS UNCHANGED (ruling D-H1). The document changes once,
// on Accept, by ONE askInsert block with `action` + `model`; Discard leaves it
// exactly as it was. Every refusal is asserted as RENDERED TEXT.

Range.prototype.getClientRects = () => []
Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })

const P = (t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })
const NOTE = {
  id: 'n1', title: 'NVDA', subtitle: '', folderId: null, ticker: null, tags: [], heroImageUrl: null,
  updatedAt: '2026-01-01T00:00:00Z', isFavorite: false,
  bodyJson: { type: 'doc', content: [P('Keep this. I sold NVDA early because I was scared. Keep that.')] },
}
const AUTH = { user: { id: 'u1' }, isPaid: true }
vi.mock('../../hooks/useJ2Notes', () => ({
  useJ2Note: () => ({ note: NOTE, isLoading: false, update: vi.fn(), refresh: vi.fn() }),
  recordNoteOpened: vi.fn(),
  setNoteFavorite: vi.fn(),
}))
vi.mock('../../../../context/AuthContext', () => ({ useAuth: () => AUTH }))
vi.mock('../../hooks/useJ2NoteFolders', () => ({ default: () => ({ folders: [] }) }))
// The mic is H1's; keep it out of this file's way.
vi.mock('../VoiceInputButton', async () => {
  const React = await import('react')
  return { default: React.forwardRef(() => null) }
})

function sse(events) {
  const enc = new TextEncoder()
  const chunks = events.map((e) => enc.encode(`data: ${JSON.stringify(e)}\n\n`))
  let i = 0
  return {
    ok: true, status: 200, json: async () => ({}),
    body: { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }) }) },
  }
}
const DRAFT = [
  { type: 'start', action: 'rewrite', model: 'claude-sonnet-5', scope: 'selection', instruction: 'Rewrite — shorter' },
  { type: 'delta', text: 'Fear sold ' }, { type: 'delta', text: 'my NVDA early.' },
  { type: 'final', text: 'Fear sold my NVDA early.', action: 'rewrite', model: 'claude-sonnet-5' },
]

let fetchMock
let writingHelpResponse
beforeEach(() => {
  AUTH.isPaid = true
  __resetNotebookFlags()
  writingHelpResponse = () => sse(DRAFT)
  fetchMock = vi.fn((url) => (String(url).endsWith('/writing-help/stream')
    ? Promise.resolve(writingHelpResponse())
    : Promise.resolve({ ok: true, json: () => Promise.resolve({}) })))
  global.fetch = fetchMock
})
// ⛔ No `document.body.innerHTML = ''` here: the AI window is PORTALED into
// body, and wiping body under React makes Testing Library's own unmount throw.
afterEach(() => { __resetNotebookFlags(); vi.clearAllMocks() })

async function mount() {
  const NoteEditorPage = (await import('./NoteEditorPage')).default
  render(<MemoryRouter><NoteEditorPage noteId="n1" onBack={vi.fn()} showBack /></MemoryRouter>)
  const el = await waitFor(() => {
    const pm = document.querySelector('.ProseMirror')
    if (!pm?.editor) throw new Error('editor not mounted')
    return pm
  })
  return el.editor
}
const at = (editor, str) => {
  let hit = null
  editor.state.doc.descendants((n, pos) => {
    if (hit == null && n.isText) { const i = n.text.indexOf(str); if (i >= 0) hit = pos + i }
  })
  return hit
}
const selectPhrase = (editor, from, to) => act(() => {
  editor.view.dispatch(editor.state.tr.setSelection(
    TextSelection.create(editor.state.doc, at(editor, from), at(editor, to) + to.length)))
})
const tabs = (win) => within(win).getAllByRole('tab').map((el) => el.textContent)
const PARTS = ['Ask this note', 'Ask all notes']
/** The AI window, open at Writing help. */
const openHelp = () => openAi('Writing help')
/** What the window works on, in its one line. */
const scopeLine = (win) => within(win).getByTestId('writing-scope').textContent
const writeIt = async (win) => {
  fireEvent.click(within(win).getByRole('button', { name: 'Write it' }))
  await within(win).findByText('Fear sold my NVDA early.')
}
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
const inserts = (editor) => {
  const out = []
  editor.state.doc.descendants((n) => { if (n.type.name === 'askInsert') out.push(n) })
  return out
}

describe('writing help — dark, and paid-only', () => {
  it('flag OFF (never latched): no part of the AI window, no slash item', async () => {
    const editor = await mount()
    expect(tabs(await openAi())).toEqual(PARTS)
    const { blockItemsAvailable } = await import('./SlashMenu')
    expect(blockItemsAvailable(editor).some((i) => i.title === 'Writing help')).toBe(false)
  })

  it('flag ON but an UNPAID member: nothing either', async () => {
    latchNotebookFlags({ notebook_writing_help_enabled: true })
    AUTH.isPaid = false
    const editor = await mount()
    expect(tabs(await openAi())).toEqual(PARTS)
    const { blockItemsAvailable } = await import('./SlashMenu')
    expect(blockItemsAvailable(editor).some((i) => i.title === 'Writing help')).toBe(false)
  })

  it('flag ON and paid: it is a part of the AI window, whose button is in the note\'s top row, and the slash item is there', async () => {
    latchNotebookFlags({ notebook_writing_help_enabled: true })
    const editor = await mount()
    expect(aiButton().closest('header')).toBeTruthy()
    expect(tabs(await openAi())).toEqual([...PARTS, 'Writing help'])
    const { blockItemsAvailable } = await import('./SlashMenu')
    expect(blockItemsAvailable(editor).some((i) => i.title === 'Writing help')).toBe(true)
  })
})

describe('writing help — the preview, then Accept or Discard', () => {
  beforeEach(() => latchNotebookFlags({ notebook_writing_help_enabled: true }))

  it('⛔⛔ the draft streams into the PREVIEW and the note is untouched until Accept', async () => {
    const editor = await mount()
    const before = JSON.stringify(editor.getJSON())
    selectPhrase(editor, 'I sold', 'scared.')
    const dialog = await openHelp()
    expect(scopeLine(dialog)).toBe('Works on what you selected (39 characters).')
    choose('What to do', 'Rewrite shorter', within(dialog))
    await writeIt(dialog)
    // the request carried the SELECTION and the chosen action
    const [, opts] = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/writing-help/stream'))
    expect(JSON.parse(opts.body)).toEqual({
      action: 'rewrite', style: 'shorter', scope: 'selection', text: 'I sold NVDA early because I was scared.',
    })
    // ⛔ nothing in the document yet
    expect(JSON.stringify(editor.getJSON())).toBe(before)
    expect(inserts(editor)).toHaveLength(0)

    fireEvent.click(within(dialog).getByRole('button', { name: 'Accept' }))
    await closed()
    const [block] = inserts(editor)
    expect(inserts(editor)).toHaveLength(1)
    expect(block.attrs).toMatchObject({
      action: 'rewrite', model: 'claude-sonnet-5', scope: 'selection', question: 'Rewrite — shorter',
    })
    expect(block.textContent).toBe('Fear sold my NVDA early.')
    expect(editor.state.doc.textContent).not.toContain('I sold NVDA early because I was scared.')
    expect(editor.state.doc.textContent).toContain('Keep this.')
    expect(editor.state.doc.textContent).toContain('Keep that.')
    expect(await screen.findByText(/Added from writing help/)).toBeInTheDocument()
  })

  // Wave 10 10D fix round 1 (review M-8): the RENDERED door, not the library function.
  // Pressing Accept in the panel is what sends `writing_help_used` — a panel change that
  // placed the draft without going through `acceptWritingHelp` would drop the event with
  // every library rail green. (Mutation: delete the emit in writingHelp.js -> red.)
  it('telemetry — Accept in the panel sends writing_help_used once; the preview and Discard send none', async () => {
    const { telemetryBodies } = await import('../../lib/testing/telemetryFetch')
    const wh = () => telemetryBodies(fetchMock).filter((b) => b.event === 'writing_help_used')
    const editor = await mount()
    selectPhrase(editor, 'I sold', 'scared.')
    let dialog = await openHelp()
    choose('What to do', 'Rewrite shorter', within(dialog))
    await writeIt(dialog)
    expect(wh(), 'a draft in the preview is not a use').toEqual([])
    fireEvent.click(within(dialog).getByRole('button', { name: 'Accept' }))
    await closed()
    await waitFor(() => expect(wh()).toHaveLength(1))
    expect(wh()[0]).toEqual({ event: 'writing_help_used', props: { action: 'rewrite', scope: 'selection', replaced: true } })
    // ⛔ closed words only: nothing the member wrote, nothing the model wrote
    const blob = JSON.stringify(telemetryBodies(fetchMock))
    for (const w of ['NVDA', 'scared', 'Fear sold']) expect(blob, w).not.toContain(w)
    // Discard on a second draft sends nothing more
    selectPhrase(editor, 'Keep', 'this.')
    dialog = await openHelp()
    await writeIt(dialog)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(within(dialog).queryByText('Fear sold my NVDA early.')).toBeNull())
    expect(wh()).toHaveLength(1)
  })

  // Wave 10 10D fix round 1 (concern 4): the window is a dialog with a NAME, and the open part says which it is.
  it('the window is a dialog named "AI", and writing help is its chosen part', async () => {
    await mount()
    const dialog = await openHelp()
    expect(dialog).toHaveAccessibleName('AI')
    const tab = within(dialog).getByRole('tab', { name: 'Writing help' })
    expect(tab).toHaveAttribute('aria-selected', 'true')
    expect(within(dialog).getAllByRole('tab', { selected: true })).toEqual([tab])
  })

  // ⛔ Audit 2026-11-05, spec S5 (B16): the panel said "Written by claude-sonnet-5." -- a raw model
  // id a member has no use for. It says "Drafted by AI." now. "Discard" is there once there is a draft to discard; before
  // that the way out is the window's own ×.
  it('S5: "Drafted by AI." never the model id; "Discard" exactly while there is a draft', async () => {
    await mount()
    const dialog = await openHelp()
    const button = (name) => within(dialog).queryByRole('button', { name })
    expect(button('Discard')).toBeNull()
    expect(button('Close AI')).not.toBeNull()
    await writeIt(dialog)
    expect(dialog).toHaveTextContent('Drafted by AI. Your note changes only when you accept.')
    expect(dialog.textContent).not.toContain('claude-sonnet-5')
    fireEvent.click(button('Discard'))
    expect(button('Discard')).toBeNull()
    expect(button('Write it')).not.toBeNull()
  })

  it('Discard removes NOTHING, because nothing was ever added', async () => {
    const editor = await mount()
    const before = JSON.stringify(editor.getJSON())
    selectPhrase(editor, 'I sold', 'scared.')
    const dialog = await openHelp()
    await writeIt(dialog)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(within(dialog).queryByText('Fear sold my NVDA early.')).toBeNull())
    expect(JSON.stringify(editor.getJSON())).toBe(before)
  })

  it('a draft outlives closing the window: it is there again when the window is opened again', async () => {
    const editor = await mount()
    const before = JSON.stringify(editor.getJSON())
    const dialog = await openHelp()
    await writeIt(dialog)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close AI' }))
    await closed()
    expect(within(await openHelp()).getByText('Fear sold my NVDA early.')).toBeInTheDocument()
    expect(JSON.stringify(editor.getJSON())).toBe(before)
  })

  /** The note's blocks, as text. */
  const blocks = (editor) => { const out = []; editor.state.doc.forEach((n) => out.push(n.textContent)); return out }

  // ⚰️ The window is not in the way of typing, but the passage was looked for where it stood when "Write it" was pressed:
  // one word typed above it, and Accept split the sentence under the cursor and left the passage as it was.
  it('words typed higher up while the draft waits: Accept still replaces the passage, where it is by now', async () => {
    const editor = await mount()
    selectPhrase(editor, 'I sold', 'scared.')
    const dialog = await openHelp()
    await writeIt(dialog)
    act(() => { editor.chain().setTextSelection(1).insertContent('Monday. ').run() })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Accept' }))
    await closed()
    expect(blocks(editor).slice(0, 3)).toEqual(['Monday. Keep this. ', 'Fear sold my NVDA early.', ' Keep that.'])
    expect(await screen.findByText(/Added from writing help/)).toBeInTheDocument()
  })

  it('a passage that was changed meanwhile is kept, and the draft stands right after it, as the message says', async () => {
    const editor = await mount()
    selectPhrase(editor, 'I sold', 'scared.')
    const dialog = await openHelp()
    await writeIt(dialog)
    act(() => { editor.commands.insertContentAt(at(editor, 'scared'), 'very ') })
    act(() => { editor.commands.setTextSelection(1) })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Accept' }))
    await closed()
    expect(blocks(editor).slice(0, 3)).toEqual([
      'Keep this. I sold NVDA early because I was very scared.', 'Fear sold my NVDA early.', ' Keep that.'])
    expect(await screen.findByText(/Your selection changed while Compass wrote, so the draft was added after it/)).toBeInTheDocument()
  })

  it('the line says what the draft was written from, whatever is selected by now; "Try again" takes that passage as it reads now', async () => {
    const editor = await mount()
    selectPhrase(editor, 'I sold', 'scared.')
    const dialog = await openHelp()
    await writeIt(dialog)
    selectPhrase(editor, 'Keep', 'this.')
    expect(scopeLine(dialog)).toBe('Written from what you selected (39 characters).')
    act(() => { editor.commands.insertContentAt(at(editor, 'scared'), 'very ') })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }))
    await within(dialog).findByRole('button', { name: 'Accept' })
    const asked = fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/writing-help/stream')).map(([, o]) => JSON.parse(o.body).text)
    expect(asked).toEqual(['I sold NVDA early because I was scared.', 'I sold NVDA early because I was very scared.'])
    expect(scopeLine(dialog)).toBe('Written from what you selected (44 characters).')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Discard' }))
    // Nothing is held any more: the line follows the selection again.
    selectPhrase(editor, 'Keep', 'this.')
    expect(scopeLine(dialog)).toBe('Works on what you selected (10 characters).')
  })

  // ⚰️ "Move the cursor outside any answer block and try again" stood there without the draft's Accept: the only way on was
  // to have it written once more.
  it('a draft that could not go where the cursor stood can be accepted once the cursor is elsewhere', async () => {
    const editor = await mount()
    const { appendAskInsert } = await import('../../lib/askInsert')
    act(() => {
      appendAskInsert(editor, {
        type: 'askInsert', attrs: { insertedAt: '2026-09-24T10:00:00.000Z', scope: 'whole', question: 'Why?' },
        content: [P('Because the stop was hit.')],
      })
    })
    act(() => { editor.commands.setTextSelection(1) })
    const dialog = await openHelp()
    await writeIt(dialog)
    act(() => { editor.commands.setTextSelection(at(editor, 'stop')) })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Accept' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Move the cursor outside any answer block and try again.')
    expect(inserts(editor)).toHaveLength(1)
    act(() => { editor.commands.setTextSelection(1) })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Accept' }))
    await closed()
    expect(inserts(editor)).toHaveLength(2)
  })

  // VIS-5 (audit 2026-11-05, issue 25): closing Writing help sent focus to "Share".
  it('closing the window hands focus back to the "AI" button that opened it', async () => {
    await mount()
    const dialog = await openHelp()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close AI' }))
    await closed()
    await waitFor(() => expect(document.activeElement).toBe(aiButton()))
  })

  it('the daily limit is SAID in the panel, in the server\'s words — never a silent no-op', async () => {
    writingHelpResponse = () => ({
      ok: false, status: 429,
      json: async () => ({ detail: "You've used today's writing help — it resets at midnight ET" }),
    })
    const editor = await mount()
    const before = JSON.stringify(editor.getJSON())
    const dialog = await openHelp()
    // ⛔ the empty control first
    expect(within(dialog).queryByRole('alert')).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Write it' }))
    expect(await within(dialog).findByRole('alert'))
      .toHaveTextContent("You've used today's writing help — it resets at midnight ET")
    expect(JSON.stringify(editor.getJSON())).toBe(before)
  })

  it('"Not now" to the question about AI is no error: the panel is as it was before "Write it"', async () => {
    writingHelpResponse = () => new Response(JSON.stringify({ detail: { code: 'ai_consent_required', providers: ['Anthropic'] } }), { status: 428 })
    await mount()
    const dialog = await openHelp()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Write it' }))
    await waitFor(() => expect(within(dialog).queryByRole('button', { name: 'Write it' })).toBeNull())
    expect(await within(dialog).findByRole('button', { name: 'Write it' })).toBeEnabled()
    expect(within(dialog).queryByRole('alert')).toBeNull()
  })

  // ⛔ Ruling D-H7: with the caret in an Ask answer, writing help is refused before anything is asked for, in the
  // product's own sentence -- so no generation of the member's 60 is spent on a draft that could never be placed -- and
  // nothing is ever nested.
  it('D-H7 — the caret inside an Ask answer: refused in the product sentence, no request', async () => {
    const editor = await mount()
    const { appendAskInsert } = await import('../../lib/askInsert')
    act(() => {
      appendAskInsert(editor, {
        type: 'askInsert',
        attrs: { insertedAt: '2026-09-24T10:00:00.000Z', scope: 'whole', question: 'Why did I sell?' },
        content: [P('Because the stop was hit.')],
      })
    })
    act(() => {
      const pos = at(editor, 'stop')
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos)))
    })
    const before = JSON.stringify(editor.getJSON())
    const dialog = await openHelp()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Write it' }))
    expect(await within(dialog).findByRole('alert'))
      .toHaveTextContent("Couldn't add the draft here. Move the cursor outside any answer block and try again.")
    expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/writing-help/stream'))).toBe(false)
    expect(JSON.stringify(editor.getJSON())).toBe(before)
  })

  it('the slash item opens it on the WHOLE note, from its own editor', async () => {
    const editor = await mount()
    const { ITEMS } = await import('./SlashMenu')
    const item = ITEMS.find((i) => i.title === 'Writing help')
    const from = editor.state.selection.from
    act(() => { item.command({ editor, range: { from, to: from } }) })
    await screen.findByRole('tab', { name: 'Writing help', selected: true })
    expect(scopeLine(screen.getByRole('dialog'))).toBe('Works on the whole note. Select some words to work on just those.')
  })
})
