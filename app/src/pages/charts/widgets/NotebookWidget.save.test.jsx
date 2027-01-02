/**
 * The board's small note editor and a note that is written somewhere else too (2027-01-02).
 *
 * It used to send its whole copy of a note with no word about how old that copy was. Since the Calendar's day writes into the same
 * note as the Notebook, an open board could put yesterday's text over today's. Each case here uses the real editor and a stand-in
 * for the server that refuses an old version as the real one does (409).
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const at = vi.hoisted(() => ({ note: null, show: null, update: null, refresh: null, error: null }))
vi.mock('../../journal-2-0/hooks/useJ2Notes', async () => {
  const { useState: state } = await import('react')
  return {
    default: () => ({ notes: [], total: 0, hasMore: false, loadMore: () => {}, isLoadingMore: false, loadMoreError: null, refresh: () => {} }),
    useJ2Note: () => {
      const [note, show] = state(at.note)
      at.show = show
      return { note, error: note ? null : at.error, update: at.update, refresh: at.refresh }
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
  at.error = null
  at.refresh = vi.fn(async () => { act(() => at.show(server.note)) })
  at.update = vi.fn(async (patch) => {
    server.puts.push(patch)
    if (server.hold) await server.hold
    if (server.line === 'down') throw new TypeError('Failed to fetch')
    if (patch.baseUpdatedAt !== server.note.updatedAt) throw Object.assign(new Error('note changed — refresh and retry'), { status: 409 })
    server.n += 1
    server.note = { ...server.note, title: patch.title.trim(), bodyJson: patch.bodyJson, updatedAt: when(server.n) }
    act(() => at.show(server.note))
    return server.note
  })
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    if (server.line === 'down') throw new TypeError('Failed to fetch')
    const answer = (said) => ({ ok: true, json: async () => structuredClone(said) })
    if (init.method === 'POST') { server.made.push(JSON.parse(init.body)); return answer({ note: { id: 'copy' } }) }
    if (url === '/api/j2/notes?sort=created&limit=10') return answer({ notes: server.made.map(({ title }, n) => ({ id: `copy${n}`, title })) })
    const copy = /copy(\d)$/.exec(url)
    if (copy) return answer({ note: server.made[copy[1]] })
    expect(url).toBe('/api/j2/notes/n1')
    return answer({ note: server.note })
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

describe('⛔ Undo after a newer version was taken in does not save the old text over it', () => {
  const back = async () => { await act(async () => { window.dispatchEvent(new Event('focus')) }); await pass(50) }
  const undo = async (page) => { act(() => { fireEvent.keyDown(page, { key: 'z', code: 'KeyZ', keyCode: 90, ctrlKey: true }) }); await pass(900) }
  const NEWEST = ['Plan', 'from the calendar']

  it.each([
    ['nothing was typed here', () => {}],
    ['a word was', ({ type }) => type('mine')],
    ['all of it was selected and written anew', ({ page }) => act(() => { page.editor.chain().selectAll().insertContent('All new').run() })],
  ])('%s', async (_what, before) => {
    const view = await open()
    before(view); await pass(3000)
    elsewhere({ bodyJson: body(...NEWEST) })
    await back()
    expect(view.page.textContent).toBe('Planfrom the calendar')
    await undo(view.page)
    expect(words(server.note.bodyJson)).toEqual(NEWEST)
    view.type('a slip'); await pass(900)
    await undo(view.page); await undo(view.page)
    expect(words(server.note.bodyJson)).toEqual(NEWEST)
  })

  it('nor after a copy was made', async () => {
    const { page, type } = await open()
    elsewhere({ bodyJson: body(...NEWEST) })
    type('from the board'); await pass(900)
    await undo(page)
    expect(words(server.note.bodyJson)).toEqual(NEWEST)
    expect(server.made).toHaveLength(1)
  })

  it('my own steps can still be undone', async () => {
    const { page, type } = await open()
    type('one'); await pass(1500)
    type('two'); await pass(1500)
    await undo(page)
    expect(words(server.note.bodyJson)).toEqual(['Plan', 'one'])
  })
})

describe('closed while a save is on its way', () => {
  const onItsWay = async (view) => {
    let go; server.hold = new Promise((r) => { go = r })
    view.type('from the board'); await pass(900)
    return async () => { await pass(50); server.hold = null; go(); await pass(3000) }
  }

  it('that is refused: the copy has the letters typed since', async () => {
    const view = await open()
    elsewhere({ bodyJson: body('Plan', 'from the calendar') })
    const answered = await onItsWay(view)
    view.type('and the rest'); view.unmount()
    await answered()
    expect(server.made.map((m) => words(m.bodyJson))).toEqual([['Plan', 'from the board', 'and the rest']])
    expect(words(server.note.bodyJson)).toEqual(['Plan', 'from the calendar'])
  })

  it('that gets through: all of it is saved, and nothing twice', async () => {
    const view = await open()
    const answered = await onItsWay(view)
    view.type('and the rest'); view.unmount()
    await answered()
    expect(words(server.note.bodyJson)).toEqual(['Plan', 'from the board', 'and the rest'])
    expect([server.made, server.puts.length]).toEqual([[], 2])
  })

  it('that breaks off: it is sent again', async () => {
    const view = await open()
    at.update.mockImplementationOnce(async () => { await server.hold; throw new TypeError('Failed to fetch') })
    const answered = await onItsWay(view)
    view.unmount()
    await answered()
    expect(words(server.note.bodyJson)).toEqual(['Plan', 'from the board'])
  })

  it('...and when it says "Not saved"', async () => {
    const view = await open()
    at.update.mockImplementationOnce(async () => { throw Object.assign(new Error('no'), { status: 403 }) })
    view.type('from the board'); await pass(900)
    expect(screen.getByText('Not saved')).toBeTruthy()
    view.unmount(); await pass(50)
    expect(words(server.note.bodyJson)).toEqual(['Plan', 'from the board'])
  })
})

describe('closed with words that are not saved yet, and one request on the way is lost', () => {
  const kept = () => [server.note, ...server.made].flatMap((n) => words(n.bodyJson))
  /** From now on: the first request that `is` names finds no line. */
  const lose = (is) => {
    const whole = globalThis.fetch
    let lost = false
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => { if (!lost && is(url, init)) { lost = true; throw new TypeError('Failed to fetch') } return whole(url, init) }))
  }
  const closeAfter = async (ms) => { const view = await open(); view.type('last words'); await pass(ms); return view }

  it('the reading of the newest version', async () => {
    const view = await closeAfter(300)
    elsewhere({ folderId: 'f2' })
    lose((url, init) => !init.method && url.endsWith('/n1'))
    view.unmount(); await pass(12_000)
    expect(kept()).toContain('last words')
  })

  it('the second sending', async () => {
    const view = await closeAfter(300)
    elsewhere({ folderId: 'f2' })
    const whole = at.update.getMockImplementation()
    at.update.mockImplementationOnce(whole).mockImplementationOnce(async () => { throw new TypeError('Failed to fetch') })
    view.unmount(); await pass(12_000)
    expect(at.update).toHaveBeenCalledTimes(3)
    expect(kept()).toContain('last words')
  })

  it('the making of the copy', async () => {
    const view = await closeAfter(300)
    elsewhere({ bodyJson: body('Plan', 'from the calendar') })
    lose((_url, init) => init.method === 'POST')
    view.unmount(); await pass(12_000)
    expect(kept()).toEqual(['Plan', 'from the calendar', 'Plan', 'last words'])
  })
})

describe('the note is changed once more while the words are sent again', () => {
  it.each([['closed', true], ['open', false]])('its folder only: they go in (%s)', async (_how, closed) => {
    const view = await open()
    elsewhere({ folderId: 'f2' })
    const whole = globalThis.fetch
    let reads = 0
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
      const said = await whole(url, init)
      if (!init.method && url.endsWith('/n1') && (reads += 1) === 1) elsewhere({ folderId: 'f3' })
      return said
    }))
    view.type('last words'); await pass(300)
    if (closed) view.unmount()
    await pass(3000)
    expect([words(server.note.bodyJson), server.note.folderId, server.made]).toEqual([['Plan', 'last words'], 'f3', []])
  })

  it('refused every time, as a page older than the note’s form is: they are kept as a copy', async () => {
    const { page, type } = await open()
    at.update.mockImplementation(async () => { throw Object.assign(new Error('no'), { status: 409 }) })
    type('from the board'); await pass(1500)
    expect(at.update).toHaveBeenCalledTimes(4)
    expect(server.made.map((m) => words(m.bodyJson))).toEqual([['Plan', 'from the board']])
    expect(page.textContent).toBe('Plan')
    expect(screen.getByRole('status').textContent).toContain('This note was changed somewhere else.')
  })
})

describe('⛔ the page is put away within 0.8 seconds', () => {
  let seen
  beforeEach(() => { seen = 'visible'; vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => seen) })
  afterEach(() => { vi.restoreAllMocks() })
  /** What the browser says, in its own order. No timer runs any more then. */
  const put = (...events) => act(async () => {
    for (const event of events) {
      if (event === 'hidden') { seen = 'hidden'; document.dispatchEvent(new Event('visibilitychange')) } else window.dispatchEvent(new Event(event))
      for (let i = 0; i < 20; i += 1) await Promise.resolve()
    }
  })

  it.each([
    ['its tab is closed', ['pagehide', 'hidden']],
    ['it is loaded anew in Safari', ['pagehide']],
    ['another app comes to the front on a phone', ['hidden']],
  ])('%s: the words go at once, once, and as the last ones of a page', async (_how, events) => {
    const { type } = await open()
    type('last words'); await pass(300)
    expect(at.update).not.toHaveBeenCalled()
    await put(...events)
    expect(at.update.mock.calls.map(([patch, how]) => [words(patch.bodyJson), how])).toEqual([[['Plan', 'last words'], { leaving: true }]])
  })

  it('with nothing to save it sends nothing, and a save on any other day is none of these', async () => {
    const { type } = await open()
    type('first'); await pass(900)
    await put('pagehide', 'hidden')
    expect(at.update.mock.calls.map(([, how]) => how)).toEqual([{ leaving: false }])
  })
})

describe('⛔ a note its member locked', () => {
  const closed = (page) => [page.editor.isEditable, screen.getByLabelText('Note title').readOnly]

  it('takes no letter here, and says where it is unlocked', async () => {
    server.note.locked = true
    const { page } = await open()
    expect(closed(page)).toEqual([false, true])
    expect(screen.getByText('Locked').title).toBe('Unlock it in the Journal to write in it')
  })

  it('locked elsewhere with the last words still here: they are saved, then it is closed, and open again after Unlock', async () => {
    const { page, type } = await open()
    type('last words')
    elsewhere({ locked: true }); await pass(900)
    expect([words(server.note.bodyJson), server.made]).toEqual([['Plan', 'last words'], []])
    expect(closed(page)).toEqual([false, true])
    elsewhere({ locked: false })
    await act(async () => { window.dispatchEvent(new Event('focus')) }); await pass(50)
    expect(closed(page)).toEqual([true, false])
    expect(screen.queryByText('Locked')).toBeNull()
  })

  it('locked and changed elsewhere, with other words here: a copy is made, and the newest version is shown and closed', async () => {
    const { page, type } = await open()
    type('from the board')
    elsewhere({ locked: true, bodyJson: body('Plan', 'from the calendar') }); await pass(900)
    expect(server.made.map((m) => words(m.bodyJson))).toEqual([['Plan', 'from the board']])
    expect(page.textContent).toBe('Planfrom the calendar')
    expect(closed(page)).toEqual([false, true])
  })
})

describe('a note that could not be read', () => {
  it('says so, and "Try again" opens it. It stood at "Loading…" for good', async () => {
    at.note = null; at.error = new TypeError('Failed to fetch')
    const view = render(<Widget />)
    expect(screen.getByText("Couldn't reach the server to load this note.")).toBeTruthy()
    expect(screen.queryByText('Loading…')).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })) })
    await waitFor(() => expect(view.container.querySelector('.ProseMirror')?.textContent).toBe('Plan'))
  })

  it('and there is a way back to the list', async () => {
    at.note = null; at.error = Object.assign(new Error('not found'), { status: 404 })
    render(<Widget />)
    expect(screen.getByText("Couldn't load this note.")).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '‹ Notes' }))
    expect(screen.getByLabelText('Search notes')).toBeTruthy()
  })
})

describe('a lock, or one more change, that comes in the very moment', () => {
  const closed = (page) => [page.editor.isEditable, screen.getByLabelText('Note title').readOnly]
  const learn = () => act(() => at.show(server.note))
  /** The copy takes its time, and meanwhile this happens. */
  const whileCopied = async (fn) => {
    const answer = globalThis.fetch
    let go; const hold = new Promise((r) => { go = r })
    vi.stubGlobal('fetch', vi.fn(async (url, init) => { if (init?.method === 'POST') await hold; return answer(url, init) }))
    await pass(900); fn(); go(); await pass(50)
  }

  it('the lock arrives while a save is on its way: the copy has the letters typed since, and the newest version is shown', async () => {
    const { page, type } = await open()
    let go; server.hold = new Promise((r) => { go = r })
    type('first'); await pass(900)
    type('second')
    elsewhere({ locked: true, bodyJson: body('Plan', 'from the phone') }); learn()
    server.hold = null; go(); await pass(900)
    expect(server.made.map((m) => words(m.bodyJson))).toEqual([['Plan', 'first', 'second']])
    expect([page.textContent, closed(page)]).toEqual(['Planfrom the phone', [false, true]])
  })

  it('unlocked again while the copy is made: the text is open again, as the title is', async () => {
    const { page, type } = await open()
    type('mine'); elsewhere({ locked: true, bodyJson: body('Plan', 'from the phone') })
    await whileCopied(() => elsewhere({ locked: false }))
    expect([server.made.length, closed(page)]).toEqual([1, [true, false]])
  })

  it('locked while the copy is made: closed', async () => {
    const { page, type } = await open()
    type('mine'); elsewhere({ bodyJson: body('Plan', 'from the phone') })
    await whileCopied(() => { elsewhere({ locked: true }); learn() })
    expect([server.made.length, closed(page)]).toEqual([1, [false, true]])
  })

  it('unlocked while the copy is made: the text takes no letter before it is there, it would be in no note', async () => {
    const { page, type } = await open()
    type('mine'); elsewhere({ locked: true, bodyJson: body('Plan', 'from the phone') }); learn()
    let then
    await whileCopied(() => { elsewhere({ locked: false }); learn(); then = closed(page) })
    expect([then, closed(page)]).toEqual([[false, true], [true, false]])
  })

  it('⛔ the refused save was the first to read of the lock, and the page cannot read it: closed all the same', async () => {
    const { page, type } = await open()
    at.refresh.mockImplementation(async () => {})                               // that one request was lost
    type('mine'); elsewhere({ locked: true, bodyJson: body('Plan', 'from the phone') }); await pass(900)
    expect([server.made.length, closed(page)]).toEqual([1, [false, true]])
    expect(screen.getByText('Locked')).toBeTruthy()
    elsewhere({ locked: false }); learn()
    expect(closed(page)).toEqual([true, false])
  })

  it('changed once more while the copy is made: the newest is shown', async () => {
    const { page, type } = await open()
    type('mine'); elsewhere({ bodyJson: body('Plan', 'from the phone') })
    await whileCopied(() => { elsewhere({ bodyJson: body('Plan', 'from the phone', 'later') }); learn() })
    expect(page.textContent).toBe('Planfrom the phonelater')
  })
})

describe('⛔ a press into the empty space under the text', () => {
  // jsdom gives every box the height 0: a press at 500 is under the text, one at 0 is not.
  // (And it has no boxes at all for a piece of text, which the editor asks for when it scrolls to the caret.)
  beforeAll(() => { const box = { left: 0, right: 0, top: 0, bottom: 0 }; Object.assign(Range.prototype, { getClientRects: () => [box], getBoundingClientRect: () => box }) })
  const press = async (page, clientY = 500) => { fireEvent.click(page.parentElement.parentElement, { clientY }); await pass(50) }
  const key = (page, text) => act(() => { page.editor.view.dispatch(page.editor.state.tr.insertText(text)) })     // into the selection, or over it

  it('goes on at the end of the note. The caret stood before its first letter', async () => {
    const { page } = await open()
    await press(page); key(page, ' B')
    expect(page.textContent).toBe('Plan B')
  })

  it('after a chart or a line that stands last, and not on it: the letter would replace it', async () => {
    server.note.bodyJson = { type: 'doc', content: [...body('Plan').content, { type: 'horizontalRule' }] }
    const { page } = await open()
    await press(page); key(page, 'B')
    expect(page.editor.getJSON().content.map((n) => [n.type, n.content?.[0].text])).toEqual([['paragraph', 'Plan'], ['horizontalRule', undefined], ['paragraph', 'B']])
  })

  it('leaves a selection that was drawn in the text and let go down there, and a caret beside which was pressed', async () => {
    const { page } = await open()
    act(() => { page.focus(); page.editor.commands.setTextSelection({ from: 2, to: 4 }) })
    await press(page)
    expect([page.editor.state.selection.from, page.editor.state.selection.to]).toEqual([2, 4])
    act(() => { page.blur(); page.editor.commands.setTextSelection(3) })
    await press(page, 0)
    expect(page.editor.state.selection.from).toBe(3)
  })

  it('⛔ is not one in a list that hangs on the page: after "@" a day can be picked from the calendar', async () => {
    server.note.bodyJson = body('Plan', 'two', 'three')
    const { page } = await open()
    act(() => { page.focus(); page.editor.commands.setTextSelection(5) })
    key(page, ' '); key(page, '@')
    const row = [...(await screen.findByRole('listbox', { name: 'Insert a date' })).querySelectorAll('button')].at(-1)
    expect(row.textContent).toBe('Pick a date…')
    fireEvent.mouseDown(row, { clientY: 500 }); fireEvent.click(row, { clientY: 500 }); await pass(50)
    const field = screen.getByLabelText('Pick a date')
    fireEvent.click(field, { clientY: 500 }); await pass(50)
    expect(document.activeElement).toBe(field)
    fireEvent.change(field, { target: { value: '2027-02-03' } }); await pass(50)
    expect(page.editor.getJSON().content[0].content.map((n) => n.type)).toContain('dateMention')
  })
})

describe('no copy more than is needed', () => {
  it('a letter that was typed and taken back, in a note that was changed elsewhere: nothing of mine is there to keep', async () => {
    const { page, type } = await open()
    elsewhere({ bodyJson: body('Plan', 'from the calendar') })
    type('x')
    act(() => { fireEvent.keyDown(page, { key: 'z', code: 'KeyZ', keyCode: 90, ctrlKey: true }) })
    expect(page.textContent).toBe('Plan')
    await pass(900)
    expect(server.made).toEqual([])
    expect(screen.queryByRole('status')).toBeNull()
    expect(page.textContent).toBe('Planfrom the calendar')
  })

  it('the copy was made and only the answer got lost: it is not made a second time', async () => {
    const { page, type } = await open()
    elsewhere({ bodyJson: body('Plan', 'from the calendar') })
    const whole = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => { const said = await whole(url, init); if (init.method === 'POST') throw new TypeError('Failed to fetch'); return said }))
    type('from the board'); await pass(900)
    expect(screen.getByText('Not saved')).toBeTruthy()
    vi.stubGlobal('fetch', whole); await pass(10_200)
    expect(server.made).toHaveLength(1)
    expect(page.textContent).toBe('Planfrom the calendar')
  })

  it('a title that ends in a blank is the one the server keeps without it', async () => {
    const { type } = await open()
    at.update.mockImplementationOnce(async (patch) => {                         // stored, and then the server was restarted
      elsewhere({ title: patch.title.trim(), bodyJson: patch.bodyJson })
      throw Object.assign(new Error('502'), { status: 502 })
    })
    fireEvent.change(screen.getByLabelText('Note title'), { target: { value: 'Fed day ' } }); await pass(900)
    type('second'); await pass(12_000)
    expect(server.made).toEqual([])
    expect(words(server.note.bodyJson)).toEqual(['Plan', 'second'])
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
