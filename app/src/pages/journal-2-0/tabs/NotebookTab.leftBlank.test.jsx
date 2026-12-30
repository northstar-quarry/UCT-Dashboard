// "+ New" makes the note before it opens (the editor needs its id). Left with nothing in it, it goes to the Trash again;
// anything typed, pasted or pressed in it keeps it. The rule itself: components/notebook/NotebookPlusLeftBlank.test.js.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'

const mockRefresh = vi.fn()
vi.mock('../hooks/useJ2Notes', () => ({
  default: () => ({
    notes: [{ id: 'n1', title: 'Alpha thesis', tags: [], updatedAt: '2026-09-27T10:00:00Z' }],
    isLoading: false, error: null, refresh: mockRefresh, mutate: vi.fn(),
    total: 1, hasMore: false, loadMore: vi.fn(), isLoadingMore: false,
  }),
}))
vi.mock('../components/notebook/FolderSidebar', () => ({
  default: ({ onSelectAllNotes }) => <button type="button" onClick={() => onSelectAllNotes?.()}>All notes row</button>,
}))
vi.mock('../components/notebook/NoteEditorPage', () => ({
  default: ({ noteId }) => (
    <div data-testid="note-editor" data-note-id={noteId}>
      <input aria-label="Title" />
      <button type="button">Bold</button>
      <p>Empty page</p>
    </div>
  ),
}))
vi.mock('../components/notebook/import/ImportWizard', () => ({ default: () => null }))
vi.mock('../components/connectors/NoteConnectorsTrustStrip', () => ({ default: () => null }))

import NotebookTab from './NotebookTab'

const T = { timeout: 15000 }
vi.setConfig({ testTimeout: 40000 })

const NEW = { id: 'new1', title: '', updatedAt: '2026-11-10T12:00:00Z', tags: [], propertiesJson: {}, bodyPlain: '' }
const sent = (method) => global.fetch.mock.calls.filter(([, o]) => (o?.method || 'GET') === method).map(([u]) => String(u))

function Where() { return <output data-testid="where">{useLocation().search}</output> }

beforeEach(() => {
  mockRefresh.mockClear()
  window.history.replaceState(null, '', '/journal/notebook')
  global.fetch = vi.fn(async (url, opts = {}) => {
    const u = String(url)
    const ok = (body) => ({ ok: true, status: 200, json: async () => body })
    if (u === '/api/j2/notes' && opts.method === 'POST') return ok({ note: NEW })
    if (u === '/api/j2/notes/new1') return ok({ note: NEW })
    if (u.startsWith('/api/j2/note-folders')) return ok({ folders: [] })
    return ok({})
  })
})

async function makeBlank() {
  render(<MemoryRouter initialEntries={['/journal/notebook']}><Where /><NotebookTab /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: /^\+\s?New$/ }, T))
  const editor = await screen.findByTestId('note-editor', {}, T)
  expect(editor.dataset.noteId).toBe('new1')
  return editor
}
const leave = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Back to notes' }))
  await waitFor(() => expect(screen.queryByTestId('note-editor')).toBeNull(), T)
}
const settled = () => act(async () => { await new Promise((r) => setTimeout(r, 400)) })

describe('a blank note that is left again', () => {
  it('goes to the Trash when nothing was done in it, and the list is read again', async () => {
    await makeBlank()
    mockRefresh.mockClear()
    await leave()
    await waitFor(() => expect(sent('DELETE')).toEqual(['/api/j2/notes/new1']), T)
    await waitFor(() => expect(mockRefresh).toHaveBeenCalled(), T)
  })

  it.each([
    ['typed in', (el) => fireEvent.input(el.querySelector('input'), { target: { value: 'NVDA' } })],
    ['pasted into', (el) => fireEvent.paste(el.querySelector('input'))],
    ['dropped on', (el) => fireEvent.drop(el)],
    ['used with one of its buttons', (el) => fireEvent.click(el.querySelector('button'))],
  ])('stays when it was %s', async (_, act1) => {
    act1(await makeBlank())
    await leave()
    await settled()
    expect(sent('DELETE')).toEqual([])
    expect(sent('GET')).not.toContain('/api/j2/notes/new1')      // nothing to ask: it is the member's
  })

  it('is not saved by a press on the empty page alone', async () => {
    const el = await makeBlank()
    fireEvent.click(el.querySelector('p'))
    await leave()
    await waitFor(() => expect(sent('DELETE')).toEqual(['/api/j2/notes/new1']), T)
  })

  it('goes away too when the Notebook itself is left', async () => {
    const { unmount } = render(<MemoryRouter initialEntries={['/journal/notebook']}><NotebookTab /></MemoryRouter>)
    fireEvent.click(await screen.findByRole('button', { name: /^\+\s?New$/ }, T))
    await screen.findByTestId('note-editor', {}, T)
    unmount()
    await waitFor(() => expect(sent('DELETE')).toEqual(['/api/j2/notes/new1']), T)
  })
})
