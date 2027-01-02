import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createFakeIndexedDbFactory, settleIdb } from '../../lib/offline/__fixtures__/fakeIndexedDb'
import { __resetNotebookConnections } from '../../lib/offline/useDurableNote'
import { OFFLINE_FLAG_KEY } from '../../lib/offline/offlineFlag'

// Lane X13: the crash draft also lives on the server, per device (lib/serverDrafts.js), so a draft started on one
// device is OFFERED on another through the same recovery decision. Real editor, real keystrokes; the network is a
// fetch mock that records every /api/me/drafts call.

const NOTE = {
  id: 'n1', title: 'Original Title', subtitle: '', folderId: null,
  ticker: null, tags: [], heroImageUrl: null, updatedAt: '2026-01-01T00:00:00Z',
  bodyJson: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Original body' }] }] },
}

const updateMock = vi.fn()
let authUser = { id: 'u1' }
vi.mock('../../hooks/useJ2Notes', () => ({
  useJ2Note: () => ({ note: NOTE, isLoading: false, update: updateMock, refresh: vi.fn() }),
  recordNoteOpened: vi.fn(),
  setNoteFavorite: vi.fn(),
}))
vi.mock('../../../../context/AuthContext', () => ({ useAuth: () => ({ user: authUser }) }))
vi.mock('../../hooks/useJ2NoteFolders', () => ({ default: () => ({ folders: [] }) }))

const OWNER_KEY = 'uct.memberScope.owner'
const PHONE = 'dphonedevice0001'
let calls = []
let remote = null

function json(status, body) {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) })
}

beforeEach(async () => {
  localStorage.clear()
  localStorage.setItem(OWNER_KEY, 'u1')
  authUser = { id: 'u1' }
  calls = []
  remote = null
  updateMock.mockReset()
  updateMock.mockResolvedValue({ ...NOTE, updatedAt: '2026-01-01T00:01:00Z' })
  vi.stubGlobal('fetch', vi.fn((url, opts = {}) => {
    const method = opts.method || 'GET'
    if (String(url).startsWith('/api/me/drafts')) {
      calls.push({ url: String(url), method, body: opts.body ? JSON.parse(opts.body) : null })
      if (method === 'GET') return remote ? json(200, remote) : json(404, { detail: 'No draft.' })
      if (method === 'PUT') return json(200, { stored: true, rev: 1 })
      if (method === 'DELETE') return json(200, { removed: 1 })
    }
    return json(404, { detail: 'Not found' })
  }))
  const m = await import('../../../../lib/serverDrafts')
  m.__resetServerDrafts()
  vi.useFakeTimers({ shouldAdvanceTime: true })
})
afterEach(() => {
  vi.useRealTimers()
  delete globalThis.indexedDB
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  localStorage.clear()
})

async function renderEditor() {
  const NoteEditorPage = (await import('./NoteEditorPage')).default
  render(<MemoryRouter><NoteEditorPage noteId="n1" onBack={() => {}} /></MemoryRouter>)
  await screen.findByPlaceholderText('Title')
}

describe('NoteEditorPage — server drafts across devices (X13)', () => {
  it("another device's unsaved draft is offered here, and Discard settles THAT device's row", async () => {
    remote = {
      kind: 'note', key: 'n1', device: PHONE, rev: 3, src: 'iphone',
      payload: { title: 'Typed on the phone', subtitle: '', bodyJson: NOTE.bodyJson, savedAt: Date.now() },
    }
    await renderEditor()
    await screen.findByText(/Unsaved changes from a previous session/)
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url.includes(`device=${PHONE}`))).toBe(true))
    expect(screen.getByPlaceholderText('Title')).toHaveValue('Original Title')     // offered, never applied
  })

  it('Restore of the offered draft puts its words on the page and saves them as a normal save', async () => {
    remote = {
      kind: 'note', key: 'n1', device: PHONE, rev: 1,
      payload: { title: 'Typed on the phone', subtitle: '', bodyJson: NOTE.bodyJson, savedAt: Date.now() },
    }
    await renderEditor()
    fireEvent.click(await screen.findByRole('button', { name: 'Restore' }))
    expect(screen.getByPlaceholderText('Title')).toHaveValue('Typed on the phone')
    await act(async () => { vi.advanceTimersByTime(800) })
    await waitFor(() => expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Typed on the phone' }), expect.anything()))
  })

  it("a Restore adopted through this editor's own save (a draft with a known base) settles THAT device's row once the save lands", async () => {
    // Found live 2026-12-20: a real crash draft carries `baseUpdatedAt`, so Restore goes through the adoption path,
    // which saved the words but left the other device's row behind (offered again on its next open).
    remote = {
      kind: 'note', key: 'n1', device: PHONE, rev: 2,
      payload: { title: 'Typed on the phone', subtitle: '', bodyJson: NOTE.bodyJson, savedAt: Date.now(),
                 baseUpdatedAt: NOTE.updatedAt },
    }
    // The offline layer on (as in production): a crash draft's base is provable only with it.
    localStorage.setItem(OFFLINE_FLAG_KEY, '1')
    __resetNotebookConnections()
    globalThis.indexedDB = createFakeIndexedDbFactory()
    await renderEditor()
    await act(async () => { await settleIdb(4) })
    fireEvent.click(await screen.findByRole('button', { name: 'Restore' }))
    await act(async () => { await settleIdb(4) })
    await act(async () => { vi.advanceTimersByTime(1000) })
    await act(async () => { await settleIdb(4) })
    await waitFor(() => expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Typed on the phone' }), expect.anything()))
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url.includes(`device=${PHONE}`))).toBe(true))
  })

  describe('typing before the server has said whether another device holds a draft (it may take 1.5 s)', () => {
    let answer
    beforeEach(() => {
      localStorage.setItem(OFFLINE_FLAG_KEY, '1')     // the durable copy, as in production
      __resetNotebookConnections()
      globalThis.indexedDB = createFakeIndexedDbFactory()
      const asks = globalThis.fetch
      vi.stubGlobal('fetch', vi.fn((url, opts = {}) => (String(url).startsWith('/api/me/drafts') && (opts.method || 'GET') === 'GET'
        ? new Promise((res) => { answer = () => res(asks(url, opts)) })
        : asks(url, opts))))
    })
    const type = (words) => fireEvent.change(screen.getByPlaceholderText('Title'), { target: { value: words } })
    const passes = async (ms) => { await act(async () => { vi.advanceTimersByTime(ms) }); await act(async () => { await settleIdb(6) }) }
    const answered = async () => { await waitFor(() => expect(answer).toBeTypeOf('function')); await act(async () => { answer() }); await passes(50) }
    const banner = () => screen.queryByText(/Unsaved changes from a previous session|Two unsaved copies/)

    it("the words are this page's own: nothing is offered, and they are saved", async () => {
      await renderEditor()
      type('Typed at once')
      await passes(400)                                // written to the durable copy; the save's own wait is 800 ms
      await answered()
      expect(banner()).not.toBeInTheDocument()
      await passes(800)
      expect(updateMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'Typed at once' }), expect.anything())
      expect(banner()).not.toBeInTheDocument()
    })

    it("CONTROL: a real draft of another device is still offered then, and it is the only one", async () => {
      remote = { kind: 'note', key: 'n1', device: PHONE, rev: 3, payload: { title: 'Typed on the phone', subtitle: '', bodyJson: NOTE.bodyJson, savedAt: Date.now() } }
      await renderEditor()
      type('Typed at once')
      await passes(400)
      await answered()
      expect(await screen.findByText('Unsaved changes from a previous session were found for this note.')).toBeInTheDocument()
      expect(screen.getByPlaceholderText('Title')).toHaveValue('Typed at once')
    })

    it('a stale draft that says what the server says goes, and the one just typed in its place stays until it is saved', async () => {
      const KEY = 'uct.j2.notedraft.n1'
      localStorage.setItem(KEY, JSON.stringify({ title: NOTE.title, subtitle: '', bodyJson: NOTE.bodyJson, savedAt: Date.now() - 1000 }))
      updateMock.mockImplementation(() => new Promise(() => {}))
      await renderEditor()
      expect(localStorage.getItem(KEY), 'CONTROL: that is where a draft is kept').toContain('Original Title')
      type('Typed at once')
      await passes(400)
      await answered()
      expect(localStorage.getItem(KEY)).toContain('Typed at once')
    })
  })

  it("this device's own row is not offered back to it", async () => {
    const { deviceId } = await import('../../../../lib/serverDrafts')
    remote = {
      kind: 'note', key: 'n1', device: deviceId(), rev: 1,
      payload: { title: 'Mine already', subtitle: '', bodyJson: NOTE.bodyJson, savedAt: Date.now() },
    }
    await renderEditor()
    await waitFor(() => expect(calls.some((c) => c.method === 'GET')).toBe(true))
    expect(screen.queryByText(/Unsaved changes from a previous session/)).not.toBeInTheDocument()
  })

  it('a draft whose save has not landed goes to the server after the window; a save that lands first sends nothing', async () => {
    let finish
    updateMock.mockImplementation(() => new Promise((res) => { finish = res }))     // the save hangs
    await renderEditor()
    fireEvent.change(screen.getByPlaceholderText('Title'), { target: { value: 'Typed on the desk' } })
    await act(async () => { vi.advanceTimersByTime(2600) })
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true))
    const put = calls.find((c) => c.method === 'PUT')
    expect(put.url).toBe('/api/me/drafts/note/n1')
    expect(put.body.payload.title).toBe('Typed on the desk')
    expect(put.body.device).toMatch(/^[A-Za-z0-9_-]{6,64}$/)
    // the save lands: this device's row settles, up to the revision it wrote
    await act(async () => { finish({ ...NOTE, title: 'Typed on the desk', updatedAt: '2026-01-01T00:02:00Z' }) })
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && /rev=1/.test(c.url))).toBe(true))
  })

  it('a healthy save inside the window sends no draft at all', async () => {
    await renderEditor()
    fireEvent.change(screen.getByPlaceholderText('Title'), { target: { value: 'Quick' } })
    await act(async () => { vi.advanceTimersByTime(800) })
    await waitFor(() => expect(updateMock).toHaveBeenCalled())
    await act(async () => { vi.advanceTimersByTime(3000) })
    expect(calls.filter((c) => c.method === 'PUT')).toEqual([])
  })

  it("nothing is read or sent when this browser's member data is not this member's (the vault rule)", async () => {
    localStorage.setItem(OWNER_KEY, '~out:someone-else')
    remote = { kind: 'note', key: 'n1', device: PHONE, rev: 1,
               payload: { title: 'Not yours to see here', subtitle: '', bodyJson: NOTE.bodyJson, savedAt: Date.now() } }
    updateMock.mockImplementation(() => new Promise(() => {}))
    await renderEditor()
    fireEvent.change(screen.getByPlaceholderText('Title'), { target: { value: 'x' } })
    await act(async () => { vi.advanceTimersByTime(9000) })
    expect(calls).toEqual([])
    expect(screen.queryByText(/Unsaved changes from a previous session/)).not.toBeInTheDocument()
  })
})
