/**
 * NoteEditorPage — a failed save is said in one plain sentence.
 *
 * update()'s thrown Error carries the server's `detail` when it sent one, or just a bare numeric HTTP status code string
 * when it didn't (e.g. "500") -- which used to render directly as "Save failed: 500". Neither helps a member: the
 * sentence is chosen by what happened (`saveNoticeWords`, `notSavedWords`) and says what to do; the server's own text
 * is never shown.
 */
import { render, screen, act, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { CHANGED_ELSEWHERE_MESSAGE, REFUSED_COPY_MESSAGE, saveNoticeWords } from './NoteEditorPage'

const NOTE = {
  id: 'n1', title: 'Original Title', subtitle: '', folderId: null,
  ticker: null, tags: [], heroImageUrl: null, updatedAt: '2026-01-01T00:00:00Z',
  bodyJson: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Original body' }] }] },
}

const updateMock = vi.fn()
vi.mock('../../hooks/useJ2Notes', () => ({
  useJ2Note: () => ({ note: NOTE, isLoading: false, error: null, update: updateMock, refresh: vi.fn() }),
  recordNoteOpened: vi.fn(),
  setNoteFavorite: vi.fn(),
}))
vi.mock('../../../../context/AuthContext', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('../../hooks/useJ2NoteFolders', () => ({ default: () => ({ folders: [] }) }))

function httpError(message, status) {
  const e = new Error(message)
  e.status = status
  return e
}

beforeEach(() => {
  updateMock.mockReset()
  vi.useFakeTimers({ shouldAdvanceTime: true })
})
afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

async function renderEditor() {
  const NoteEditorPage = (await import('./NoteEditorPage')).default
  render(<MemoryRouter><NoteEditorPage noteId="n1" onBack={vi.fn()} /></MemoryRouter>)
  await screen.findByPlaceholderText('Title')
}

async function triggerAutosave() {
  fireEvent.change(screen.getByPlaceholderText('Title'), { target: { value: 'Changed Title' } })
  await act(async () => { vi.advanceTimersByTime(800) })
}

const notice = () => document.querySelector('[data-save-notice]')
const NOT_YET = 'Not saved yet. Keep this page open; it tries again by itself.'

describe('NoteEditorPage — a failed save, in plain words (P1-1)', () => {
  it.each([
    [404, '404', 'This note is not there any more, so it cannot be saved. Copy your words before you leave.'],
    [403, 'Forbidden', 'You cannot change this note.'],
    [413, 'body_json exceeds 2000000 bytes', 'This note is too large to save. Take out a picture or some text.'],
    [400, 'Title is required', 'This note could not be saved. Change anything in it to try again.'],
    [422, '[object Object]', 'This note could not be saved. Change anything in it to try again.'],
  ])('a %i the server will not take says what the member can do, never "%s"', async (status, serverText, words) => {
    updateMock.mockRejectedValue(httpError(serverText, status))
    await renderEditor()
    expect(notice()).toBeEmptyDOMElement()   // the region is there, empty, before it has something to say
    expect(notice()).toHaveAttribute('role', 'status')
    await triggerAutosave()

    expect(await screen.findByText(words)).toBe(notice())
    expect(document.body.textContent).not.toContain(serverText)
  })

  // ⛔⛔ Wave 10 F7 (Part A, 5d): this whole sentence used to live ONLY in the
  // `title` tooltip attribute, and the VISIBLE text was the single word
  // "Reconnecting…" -- no explanation of what failed. It is VISIBLE text.
  it.each([
    ['a 5xx with no detail', () => httpError('500', 500), '500'],
    ['a dropped connection (Chrome)', () => new Error('Failed to fetch'), 'Failed to fetch'],
    ['a dropped connection (Safari)', () => new TypeError('Load failed'), 'Load failed'],
    ['a fault in the code', () => new TypeError("Cannot read properties of undefined (reading 'bodyJson')"), 'Cannot read properties'],
  ])('%s is tried again by itself, and the page says so without naming the fault', async (_what, error, raw) => {
    updateMock.mockRejectedValue(error())
    await renderEditor()
    await triggerAutosave()

    expect(await screen.findByText(NOT_YET)).toBe(notice())
    expect(document.body.textContent).not.toContain(raw)
    expect(document.body.textContent).not.toContain('Reconnecting…')
  })

  it('the sentence goes once a save lands', async () => {
    updateMock.mockRejectedValueOnce(httpError('500', 500))
    updateMock.mockResolvedValue({ ...NOTE, title: 'Changed Title', updatedAt: '2026-01-02T00:00:00Z' })
    await renderEditor()
    await triggerAutosave()
    await screen.findByText(NOT_YET)
    await act(async () => { vi.advanceTimersByTime(60000) })
    expect(updateMock.mock.calls.length).toBeGreaterThan(1)
    expect(notice()).toBeEmptyDOMElement()
  })
})

describe('the words, by what happened and where the words are kept', () => {
  it('names where the words are: this device when the browser has promised to keep them, else this browser', () => {
    expect(saveNoticeWords({ status: 'reconnecting', unsynced: true, persisted: true }))
      .toBe('Not saved yet. Your words are kept on this device and will be sent again.')
    expect(saveNoticeWords({ status: 'reconnecting', unsynced: true, persisted: false }))
      .toBe('Not saved yet. Your words are kept in this browser and will be sent again.')
    expect(saveNoticeWords({ status: 'reconnecting' })).toBe(NOT_YET)
    expect(saveNoticeWords({ status: 'error', error: 'You cannot change this note.', unsynced: true }))
      .toBe('You cannot change this note. Your words are kept in this browser.')
    expect(saveNoticeWords({ blocked: true, persisted: true }))
      .toBe('These words are only on this device so far. Change anything in the note to send them again.')
  })
  it('two versions of a note are said as what became of the member\'s words', () => {
    expect(saveNoticeWords({ status: 'conflict' })).toBe(CHANGED_ELSEWHERE_MESSAGE)
    expect(saveNoticeWords({ status: 'refused' })).toBe(REFUSED_COPY_MESSAGE)
    for (const words of [CHANGED_ELSEWHERE_MESSAGE, REFUSED_COPY_MESSAGE]) expect(words).toContain('kept as a separate note, marked “(conflicted copy)”.')
  })
  it('says nothing while there is nothing to say, or while the top row says it (offline, words kept here)', () => {
    for (const status of ['saved', 'saving', 'dirty', undefined]) expect(saveNoticeWords({ status })).toBeNull()
    expect(saveNoticeWords({ status: 'reconnecting', offline: true, unsynced: true })).toBeNull()
    expect(saveNoticeWords({ status: 'reconnecting', offline: true, unsynced: false })).toBe(NOT_YET)
  })
})
