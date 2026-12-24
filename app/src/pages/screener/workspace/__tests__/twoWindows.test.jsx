// The same member's boards open in two windows (the desktop app beside a browser). Each keeps its own copy, and neither may
// undo what the other saved.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'

let store, member = 1
vi.mock('../../../../hooks/usePreferences', () => ({ default: () => store, parsePref: v => v, beginPrefsOp: () => { const mine = member; return { stale: () => mine !== member } } }))
import useScreenerWorkspace, { SAVE_MS } from '../useScreenerWorkspace'
import { WORKSPACE_PREF as KEY } from '../boardModel'

const W = (id, x, opts) => ({ id, type: 'chart', x, y: 0, w: 12, h: 20, color: 'A', ...(opts ? { opts } : {}) })
const B = (n, widgets = [W('w-1', 0, { tf: 'D' })]) => ({ id: `b-${n}`, name: `Board ${n}`, preset: null, changed: true, widgets })
const text = (boards, over = {}) => JSON.stringify({ v: 1, boardId: 'b-1', boards, settings: {}, ...over })
let server, reads, asks, realFetch
const names = s => s.boards.map(b => b.name)
const wait = ms => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
/** A window: its own copy of the preferences, read once, as a page has them. `hear()`: it is come back to, and asks. */
const win = () => {
  const mine = { prefs: { [KEY]: server.now }, loading: false, readFailed: false }
  mine.setPref = vi.fn(async (key, value) => { mine.prefs = { ...mine.prefs, [key]: value }; if (server.down) { mine.prefs = { ...mine.prefs, [key]: server.now }; return false } server.now = value; return true })
  store = mine
  const h = renderHook(() => useScreenerWorkspace())
  const draw = () => { store = mine; h.rerender() }
  return { get ws() { return h.result.current[0] }, do(fn) { store = mine; act(() => { fn(h.result.current[1]) }) }, setPref: mine.setPref, leave: () => { store = mine; h.unmount() },
    async save() { store = mine; await wait(SAVE_MS); draw() }, hear() { mine.prefs = { ...mine.prefs, [KEY]: server.now }; draw() } }
}
beforeEach(() => {
  vi.useFakeTimers(); reads = true; asks = 0; server = { now: text([B(1), B(2)]), down: false }; realFetch = globalThis.fetch
  globalThis.fetch = vi.fn(async u => { asks += 1; if (!reads) throw new Error('no answer'); expect(String(u)).toBe(`/api/auth/preferences?keys=${KEY}`); return { ok: true, json: async () => ({ [KEY]: server.now }) } })
})
afterEach(() => { vi.useRealTimers(); globalThis.fetch = realFetch })

describe('a board made in one window', () => {
  it('is still there after the other, which never heard of it, only opened another board', async () => {
    const a = win(), b = win()
    a.do(api => api.addBoard('Swing')); await a.save()
    b.do(api => api.pickBoard('b-2')); await b.save()
    expect(names(JSON.parse(server.now))).toEqual(['Board 1', 'Board 2', 'Swing'])
    expect(names(b.ws)).toEqual(['Board 1', 'Board 2', 'Swing']) // and it is offered there now
    expect(b.ws.boardId).toBe('b-2')
  })
  it('comes into the other as that one is come back to, without moving what it has in front or writing anything', async () => {
    const a = win(), b = win()
    a.do(api => api.addBoard('Swing')); await a.save()
    b.hear()
    expect([names(b.ws), b.ws.boardId, b.ws.canUndo, b.ws.save]).toEqual([['Board 1', 'Board 2', 'Swing'], 'b-1', false, 'saved'])
    await wait(5000)
    expect(b.setPref).not.toHaveBeenCalled()
  })
  it('is not lost by Undo in the other', async () => {
    const a = win(), b = win()
    b.do(api => api.renameBoard('b-2', 'Mine')); await b.save()
    a.do(api => api.addBoard('Swing')); await a.save()
    b.hear()
    b.do(api => api.undo()); await b.save()
    expect(names(JSON.parse(server.now))).toEqual(['Board 1', 'Board 2', 'Swing'])
  })
  it('stays when the other could not ask first, but had heard of it', async () => {
    const a = win(), b = win()
    a.do(api => api.addBoard('Swing')); await a.save()
    b.hear(); reads = false
    b.do(api => api.pickBoard('b-2')); await b.save()
    expect(names(JSON.parse(server.now))).toEqual(['Board 1', 'Board 2', 'Swing'])
  })
})

it('each window changes only what was changed in it: the other board, the order, and both of two deleted ones', async () => {
  server.now = text([B(1), B(2), B(3), B(4)])
  const a = win(), b = win()
  a.do(api => api.renameBoard('b-1', 'Mornings')); a.do(api => api.deleteBoard('b-3')); await a.save()
  b.do(api => api.moveBoard('b-2', 0)); b.do(api => api.deleteBoard('b-4')); await b.save()
  const now = JSON.parse(server.now)
  expect(names(now)).toEqual(['Board 2', 'Mornings'])
  expect(now.settings.deleted.map(d => d.board.id).sort()).toEqual(['b-3', 'b-4'])
  expect(b.ws.deleted).toHaveLength(2)
})

it('what a widget has open here stays as it is, and is not sent as a change: the other window\'s choice is what is kept', async () => {
  const a = win(), b = win()
  a.do(api => api.setOpts('w-1', { tf: 'W' })); await a.save()
  b.hear()
  expect(b.ws.board.widgets[0].opts).toEqual({ tf: 'D' })
  b.do(api => api.addBoard('Two')); await b.save()
  expect(JSON.parse(server.now).boards[0].widgets[0].opts).toEqual({ tf: 'W' })
})

it('a board only one window ever saves goes out as it stands, once, after one question', async () => {
  const a = win()
  a.do(api => api.removeWidget('w-1')); await a.save()
  expect([a.setPref.mock.calls.length, asks, a.ws.save, a.ws.board.widgets]).toEqual([1, 1, 'saved', []])
  a.do(api => api.undo()); await a.save()
  expect(JSON.parse(server.now).boards[0].widgets).toHaveLength(1)
})

it('a save that fails keeps the change for the next try, and does not go again by itself', async () => {
  const a = win(), b = win()
  b.do(api => api.addBoard('Swing')); await b.save()
  server.down = true
  a.do(api => api.renameBoard('b-1', 'Mornings')); await a.save()
  expect([a.ws.save, a.ws.board.name]).toEqual(['failed', 'Mornings'])
  await wait(5000)
  expect(a.setPref).toHaveBeenCalledTimes(1)
  server.down = false
  a.do(api => api.saveNow()); await a.save()
  expect([names(JSON.parse(server.now)), a.ws.save]).toEqual([['Mornings', 'Board 2', 'Swing'], 'saved'])
})

it('an answer from before this window\'s own last save is not believed: both of its changes stay', async () => {
  const a = win(), old = server.now
  let land, answer
  a.setPref.mockImplementationOnce((key, value) => new Promise(r => { land = () => { server.now = value; r(true) } }))
  a.do(api => api.addBoard('First')); await wait(SAVE_MS) // on its way
  globalThis.fetch = vi.fn(() => new Promise(r => { answer = () => r({ ok: true, json: async () => ({ [KEY]: old }) }) }))
  a.do(api => api.addBoard('Second')); await wait(SAVE_MS) // asks what the server holds: not the first yet
  await act(async () => { land() })
  await act(async () => { answer() }); await a.save()
  expect(names(JSON.parse(server.now))).toEqual(['Board 1', 'Board 2', 'First', 'Second'])
})

it('another member signed in while it asked: these boards are not written to that account', async () => {
  const a = win()
  a.do(api => api.addBoard('Swing'))
  globalThis.fetch = vi.fn(async () => { member += 1; return { ok: true, json: async () => ({}) } })
  await a.save(); await wait(5000)
  expect(a.setPref).not.toHaveBeenCalled()
})

it('leaving at once still sends, over what this window last heard', async () => {
  const a = win(), b = win()
  a.do(api => api.addBoard('Swing')); await a.save()
  b.hear(); b.do(api => api.renameBoard('b-2', 'Mine')); b.leave()
  expect(names(JSON.parse(server.now))).toEqual(['Board 1', 'Mine', 'Swing'])
})

it('a stored value that cannot be read never takes the place of the boards here', () => {
  const a = win()
  server.now = '{"v":1,"boards":'; a.hear()
  expect(names(a.ws)).toEqual(['Board 1', 'Board 2'])
})
