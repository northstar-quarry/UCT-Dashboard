// The Calendar's day page (components/calendar/DayNote.jsx) puts words that were typed there into this editor. `onReady` says when: once the
// note is there, no recovered draft waits for an answer, nothing is being saved and the note is not locked. Sooner, the words would be
// erased by a Restore or refused by the lock. The editor and the page around it are REAL here; only the network is not.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { writeAtEnd } from '../../lib/endOfNote'

const P = (text) => ({ type: 'paragraph', ...(text ? { content: [{ type: 'text', text }] } : {}) })
const saved = vi.hoisted(() => ({ note: null, wait: null, calls: [] }))
vi.mock('../../hooks/useJ2Notes', () => ({
  useJ2Note: () => ({
    note: saved.note, isLoading: false, error: null, refresh: () => {},
    update: async (patch) => {
      saved.calls.push(patch)
      if (saved.wait) await saved.wait
      saved.note = { ...saved.note, ...patch, updatedAt: new Date().toISOString() }
      return saved.note
    },
  }),
  recordNoteOpened: () => {},
  setNoteFavorite: () => {},
}))
vi.mock('../../../../context/AuthContext', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('../../hooks/useJ2NoteFolders', () => ({ default: () => ({ folders: [] }) }))

const measured = { rects: Range.prototype.getClientRects, box: Range.prototype.getBoundingClientRect }
beforeAll(() => {
  Range.prototype.getClientRects = () => []
  Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })
})
afterAll(() => { Object.assign(Range.prototype, { getClientRects: measured.rects, getBoundingClientRect: measured.box }) })
beforeEach(() => {
  localStorage.clear()
  Object.assign(saved, {
    wait: null,
    calls: [],
    note: {
      id: 'n1', title: '2026-12-30', subtitle: '', folderId: null, ticker: null, tags: [], heroImageUrl: null, isFavorite: false,
      updatedAt: '2026-12-30T15:00:00.000000+00:00', bodyJson: { type: 'doc', content: [P('The last line')] },
    },
  })
  vi.stubGlobal('fetch', vi.fn(async (url, opts = {}) => ({
    ok: true, status: 200,
    json: async () => (String(url).endsWith('/lock') && opts.method === 'PATCH'
      ? { note: { ...saved.note, locked: false, updatedAt: '2026-12-30T15:05:00.000000+00:00' } } : {}),
  })))
})
afterEach(() => { vi.unstubAllGlobals(); localStorage.clear() })

const wait = (ms) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
async function open() {
  const NoteEditorPage = (await import('./NoteEditorPage')).default
  const onReady = vi.fn()
  render(<MemoryRouter><NoteEditorPage noteId="n1" showBack={false} onReady={onReady} /></MemoryRouter>)
  await screen.findByPlaceholderText('Title')
  return onReady
}
const putDraft = () => localStorage.setItem('uct.j2.notedraft.n1', JSON.stringify({
  title: '2026-12-30', subtitle: '', bodyJson: { type: 'doc', content: [P('A draft from before')] }, savedAt: Date.now(),
}))
const bodies = () => saved.calls.filter((patch) => patch.bodyJson).map((patch) => patch.bodyJson.content.map((n) => n.content?.[0]?.text ?? ''))

describe('onReady', () => {
  it('gives the editor that holds the note; words put at its end are saved with the note, once', async () => {
    const onReady = await open()
    await waitFor(() => expect(onReady).toHaveBeenCalled())
    const editor = onReady.mock.calls[0][0]
    expect(editor.isEditable).toBe(true)
    expect(editor.getText()).toBe('The last line')
    act(() => { writeAtEnd(editor, ['Sold half', 'Stop to 182.50']) })
    await waitFor(() => expect(bodies()).toHaveLength(1), { timeout: 3000 })
    expect(bodies()[0]).toEqual(['The last line', 'Sold half', 'Stop to 182.50'])
  })

  it('an empty last line for the caret alone is not saved, not at the end either, and Undo stays what it is', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const onReady = await open()
    await waitFor(() => expect(onReady).toHaveBeenCalled())
    act(() => { writeAtEnd(onReady.mock.calls[0][0]) })
    expect(onReady.mock.calls[0][0].getJSON().content).toHaveLength(2)
    await wait(1200)
    cleanup()
    await wait(1200)
    expect(saved.calls).toEqual([])
    expect(warned.mock.calls.flat().filter((words) => /outside history/.test(words))).toEqual([])
    warned.mockRestore()
  })

  it('waits while a recovered draft waits for an answer, and comes after "Discard"', async () => {
    putDraft()
    const onReady = await open()
    const discard = await screen.findByRole('button', { name: 'Discard' })
    await wait(300)
    expect(onReady).not.toHaveBeenCalled()
    fireEvent.click(discard)
    await waitFor(() => expect(onReady).toHaveBeenCalled())
  })

  it('...and after "Restore" only once the restored note is saved', async () => {
    putDraft()
    const onReady = await open()
    const restore = await screen.findByRole('button', { name: 'Restore' })
    let free
    saved.wait = new Promise((r) => { free = r })
    fireEvent.click(restore)
    await waitFor(() => expect(saved.calls).toHaveLength(1))
    await wait(100)
    expect(onReady).not.toHaveBeenCalled()
    saved.wait = null
    await act(async () => { free() })
    await waitFor(() => expect(onReady).toHaveBeenCalled())
    expect(onReady.mock.calls[0][0].getText()).toBe('A draft from before')
  })

  it('never comes for a locked note; after Unlock it does', async () => {
    saved.note = { ...saved.note, locked: true }
    const onReady = await open()
    const unlock = await screen.findByRole('button', { name: 'Unlock' })
    await wait(300)
    expect(onReady).not.toHaveBeenCalled()
    fireEvent.click(unlock)
    await waitFor(() => expect(onReady).toHaveBeenCalled())
    expect(onReady.mock.calls[0][0].isEditable).toBe(true)
  })

  // The card waits for this reason in lib/reloadHolds.js before it closes the editor (DayNote.jsx, SAVING).
  it('while the note is saved, the reason the day page waits for is there', async () => {
    const { reloadHolds } = await import('../../../../lib/reloadHolds')
    const onReady = await open()
    await waitFor(() => expect(onReady).toHaveBeenCalled())
    expect(reloadHolds()).not.toContain('a note being saved')
    let free
    saved.wait = new Promise((r) => { free = r })
    act(() => { writeAtEnd(onReady.mock.calls[0][0], ['Sold half']) })
    expect(reloadHolds()).toContain('a note being saved')
    await waitFor(() => expect(saved.calls).toHaveLength(1), { timeout: 3000 })
    expect(reloadHolds()).toContain('a note being saved')
    saved.wait = null
    await act(async () => { free() })
    await waitFor(() => expect(reloadHolds()).not.toContain('a note being saved'))
  })
})
