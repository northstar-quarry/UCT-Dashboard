/**
 * The board's small note editor and a note that is written somewhere else too (2027-01-02).
 *
 * It used to send its whole copy of a note with no word about how old that copy was. Since the Calendar's day writes into the same
 * note as the Notebook, an open board could put yesterday's text over today's. Each case here uses the real editor and a stand-in
 * for the server that refuses an old version as the real one does (409).
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const at = vi.hoisted(() => ({ note: null, show: null, update: null, refresh: null }))
vi.mock('../../journal-2-0/hooks/useJ2Notes', async () => {
  const { useState: state } = await import('react')
  return {
    default: () => ({ notes: [], total: 0, hasMore: false, loadMore: () => {}, isLoadingMore: false, loadMoreError: null, refresh: () => {} }),
    useJ2Note: () => {
      const [note, show] = state(at.note)
      at.show = show
      return { note, update: at.update, refresh: at.refresh }
    },
  }
})
vi.mock('../../journal-2-0/hooks/useJ2NoteFolders', () => ({ default: () => ({ folders: [] }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPrefs: () => {}, loading: false }) }))
vi.mock('../../../hooks/usePlacedTheme', () => ({ default: () => null }))

import NotebookWidget from './NotebookWidget'
import widgetSource from './NotebookWidget.jsx?raw'
import pageSource from '../../journal-2-0/components/notebook/NoteEditorPage.jsx?raw'

const body = (...lines) => ({ type: 'doc', content: lines.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })) })
const words = (doc) => doc.content.flatMap((p) => (p.content || []).map((t) => t.text))
const when = (n) => `2027-01-04T15:0${n}:00+00:00`

/** The server: one note, its version, and the copies that were made. `line`: 'up' | 'down'. */
let server
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  server = { note: { id: 'n1', title: '2027-01-04 · Monday', folderId: 'f1', bodyJson: body('Plan'), updatedAt: when(0) }, made: [], puts: [], line: 'up', n: 0, hold: null }
  at.note = server.note
  at.refresh = vi.fn(async () => { act(() => at.show(server.note)) })
  at.update = vi.fn(async (patch) => {
    server.puts.push(patch)
    if (server.hold) await server.hold
    if (server.line === 'down') throw new TypeError('Failed to fetch')
    if (patch.baseUpdatedAt !== server.note.updatedAt) throw Object.assign(new Error('note changed — refresh and retry'), { status: 409 })
    server.n += 1
    server.note = { ...server.note, title: patch.title, bodyJson: patch.bodyJson, updatedAt: when(server.n) }
    act(() => at.show(server.note))
    return server.note
  })
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    if (server.line === 'down') throw new TypeError('Failed to fetch')
    if (init.method === 'POST') { server.made.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ note: { id: 'copy' } }) } }
    expect(url).toBe('/api/j2/notes/n1')
    return { ok: true, json: async () => ({ note: server.note }) }
  }))
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

/** Somebody writes into the note elsewhere. */
const elsewhere = (patch) => { server.n += 1; server.note = { ...server.note, ...patch, updatedAt: when(server.n) } }

function Widget() {
  const [opts, setOpts] = useState({ noteId: 'n1' })
  return <NotebookWidget color="A" opts={opts} onOptsChange={setOpts} />
}
async function open() {
  const view = render(<Widget />)
  await waitFor(() => expect(view.container.querySelector('.ProseMirror')).toBeTruthy())
  const page = view.container.querySelector('.ProseMirror')
  return { ...view, page, type: (text) => act(() => { page.editor.chain().insertContentAt(page.editor.state.doc.content.size, { type: 'paragraph', content: [{ type: 'text', text }] }).run() }) }
}
const pass = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

describe('a save names the version it came from', () => {
  it('and the next one the version before it', async () => {
    const { type } = await open()
    type('first'); await pass(900)
    type('second'); await pass(900)
    expect(server.puts.map((p) => p.baseUpdatedAt)).toEqual([when(0), when(1)])
    expect(words(server.note.bodyJson)).toEqual(['Plan', 'first', 'second'])
    expect(screen.getByText('Saved ✓')).toBeTruthy()
  })

  it('a slow save lets the next one wait, so it is not refused as a stranger', async () => {
    const { type } = await open()
    let go; server.hold = new Promise((r) => { go = r })
    type('first'); await pass(900)
    type('second'); await pass(900)
    expect(server.puts).toHaveLength(1)
    server.hold = null; go(); await pass(50)
    expect(words(server.note.bodyJson)).toEqual(['Plan', 'first', 'second'])
    expect(server.made).toEqual([])
  })
})

describe('the note was changed somewhere else', () => {
  it('the words of both are kept: the note as it is, mine as a copy beside it', async () => {
    const { page, type } = await open()
    elsewhere({ bodyJson: body('Plan', 'from the calendar') })
    type('from the board'); await pass(900)
    expect(words(server.note.bodyJson)).toEqual(['Plan', 'from the calendar'])
    expect(server.made).toEqual([{ title: '2027-01-04 · Monday (conflicted copy)', folderId: 'f1', bodyJson: expect.anything() }])
    expect(words(server.made[0].bodyJson)).toEqual(['Plan', 'from the board'])
    expect(page.textContent).toBe('Planfrom the calendar')
    const said = screen.getByRole('status')
    expect(said.textContent).toContain('This note was changed somewhere else.')
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    expect(screen.queryByRole('status')).toBeNull()
    type('and on'); await pass(900)                     // the page goes on with the newest version
    expect(words(server.note.bodyJson)).toEqual(['Plan', 'from the calendar', 'and on'])
    expect(server.made).toHaveLength(1)
  })

  it('only its folder or a tag: no copy, the words go in', async () => {
    const { type } = await open()
    elsewhere({ folderId: 'f2', tags: ['plan'] })
    type('from the board'); await pass(900)
    expect(words(server.note.bodyJson)).toEqual(['Plan', 'from the board'])
    expect(server.note.folderId).toBe('f2')
    expect(server.made).toEqual([])
  })

  it('my own save had arrived and only its answer was lost: nothing to do', async () => {
    const { type } = await open()
    type('once')
    elsewhere({ bodyJson: body('Plan', 'once') })
    await pass(900)
    expect(server.made).toEqual([])
    expect(screen.getByText('Saved ✓')).toBeTruthy()
  })

  it('...also when more was typed before the next save: nobody else wrote, so there is no copy', async () => {
    const { type } = await open()
    at.update.mockImplementationOnce(async (patch) => {                         // stored, and then the server was restarted
      elsewhere({ title: patch.title, bodyJson: patch.bodyJson })
      throw Object.assign(new Error('502'), { status: 502 })
    })
    type('first'); await pass(900)
    type('second'); await pass(12_000)
    expect(server.made).toEqual([])
    expect(words(server.note.bodyJson)).toEqual(['Plan', 'first', 'second'])
  })

  it('...but a save that was refused is none of these: what stands there then is somebody else’s', async () => {
    const { type } = await open()
    at.update.mockImplementationOnce(async () => { throw Object.assign(new Error('no'), { status: 403 }) })
    type('first'); await pass(900)
    elsewhere({ bodyJson: body('Plan', 'first') })                              // the same words, and from there
    type('second'); await pass(12_000)
    expect(server.made).toHaveLength(1)
  })

  it('typed on while the refused save was on its way: the copy has the last word too, and the save that waited changes nothing', async () => {
    const { page, type } = await open()
    elsewhere({ bodyJson: body('Plan', 'from the calendar') })
    let go; server.hold = new Promise((r) => { go = r })
    type('from the board'); await pass(900)
    type('and the rest'); await pass(900)
    server.hold = null; go(); await pass(900)
    expect(server.made.map((m) => words(m.bodyJson))).toEqual([['Plan', 'from the board', 'and the rest']])
    expect(server.puts).toHaveLength(1)
    expect(words(server.note.bodyJson)).toEqual(['Plan', 'from the calendar'])
    expect(page.textContent).toBe('Planfrom the calendar')
  })

  it('no letter is lost while the copy is being made: neither the text nor the title takes one', async () => {
    const { page, type } = await open()
    let go; const wait = new Promise((r) => { go = r })
    const real = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => { if (init.method === 'POST') await wait; return real(url, init) }))
    elsewhere({ bodyJson: body('Plan', 'from the calendar') })
    type('from the board'); await pass(900)
    const title = () => screen.getByLabelText('Note title')
    expect([title().readOnly, page.editor.isEditable]).toEqual([true, false])
    go(); await pass(50)
    expect([title().readOnly, page.editor.isEditable]).toEqual([false, true])
  })

  it('with nothing unsaved here, the newer version is shown when the window comes back', async () => {
    const { page, type } = await open()
    elsewhere({ title: 'Renamed', bodyJson: body('Plan', 'from the calendar') })
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await waitFor(() => expect(page.textContent).toBe('Planfrom the calendar'))
    expect(screen.getByLabelText('Note title').value).toBe('Renamed')
    expect(server.puts).toEqual([])
    type('on the board'); await pass(900)
    expect(words(server.note.bodyJson)).toEqual(['Plan', 'from the calendar', 'on the board'])
    expect(server.made).toEqual([])
  })

  it('with words not saved yet, nothing is taken away under the member’s hands', async () => {
    const { page, type } = await open()
    type('half a sen')
    elsewhere({ bodyJson: body('Plan', 'from the calendar') })
    act(() => at.show(server.note))
    expect(page.textContent).toBe('Planhalf a sen')
  })
})

describe('a save that does not get through', () => {
  it('says so, and is tried again by itself', async () => {
    const { type } = await open()
    server.line = 'down'
    type('offline'); await pass(900)
    expect(screen.getByText('Not saved')).toBeTruthy()
    server.line = 'up'; await pass(10_100)
    expect(words(server.note.bodyJson)).toEqual(['Plan', 'offline'])
    expect(screen.getByText('Saved ✓')).toBeTruthy()
  })

  it('when the copy cannot be made either, the words stay on the screen and are tried again', async () => {
    const { page, type } = await open()
    elsewhere({ bodyJson: body('Plan', 'from the calendar') })
    const whole = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => (init.method === 'POST' ? { ok: false, status: 502, json: async () => ({}) } : whole(url, init))))
    type('from the board'); await pass(900)
    expect(page.textContent).toBe('Planfrom the board')
    expect(page.editor.isEditable).toBe(true)
    expect(screen.getByText('Not saved')).toBeTruthy()
    vi.stubGlobal('fetch', whole); await pass(10_100)
    expect(words(server.made[0].bodyJson)).toEqual(['Plan', 'from the board'])
    expect(page.textContent).toBe('Planfrom the calendar')
  })
})

it('closing the note right after a word saves it, and keeps it when the note had changed', async () => {
  const first = await open()
  first.type('last word'); first.unmount(); await pass(50)
  expect(words(server.note.bodyJson)).toEqual(['Plan', 'last word'])
  at.note = server.note
  const second = await open()
  elsewhere({ bodyJson: body('Plan', 'last word', 'from the calendar') })
  second.type('from the board'); second.unmount(); await pass(50)
  expect(words(server.note.bodyJson)).toEqual(['Plan', 'last word', 'from the calendar'])
  expect(words(server.made[0].bodyJson)).toEqual(['Plan', 'last word', 'from the board'])
})

it('says what the Notebook says', () => {
  const said = /CHANGED_ELSEWHERE_MESSAGE = '([^']+)'/.exec(pageSource)[1]
  expect(widgetSource).toContain(`const CHANGED_ELSEWHERE = '${said}'`)
})
