import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

let store
vi.mock('../../../../hooks/usePreferences', () => ({ default: () => store, parsePref: v => v, beginPrefsOp: () => ({ stale: () => false }) }))
import useScreenerWorkspace, { SAVE_MS, UNDO_DEPTH } from '../useScreenerWorkspace'
import { WORKSPACE_PREF, WORKSPACE_PREF_TABLET, serialize, MAX_TEXT } from '../boardModel'
import * as old from '../../focus/board/boardModel'

const setPref = vi.fn()
const answered = (prefs = {}) => { store = { prefs, setPref, loading: false, readFailed: false } }
const mine = JSON.stringify({ v: 1, boardId: 'b-1', settings: {}, boards: [{ id: 'b-1', name: 'Mine', preset: null, changed: true, widgets: [{ id: 'w-1', type: 'chart', x: 0, y: 0, w: 24, h: 20, color: 'A' }] }] })
const wait = ms => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
beforeEach(() => { vi.useFakeTimers(); setPref.mockClear(); answered() })
afterEach(() => vi.useRealTimers())

describe('saving', () => {
  it('opens on what is stored and writes nothing until something changes', async () => {
    answered({ [WORKSPACE_PREF]: mine })
    const { result, unmount } = renderHook(() => useScreenerWorkspace())
    expect(result.current[0].board.name).toBe('Mine')
    await wait(5000); unmount()
    expect(setPref).not.toHaveBeenCalled()
  })
  it('writes many changes once, after they stop, and what it wrote reads back the same', async () => {
    const { result } = renderHook(() => useScreenerWorkspace())
    act(() => { result.current[1].addBoard('A') })
    await wait(SAVE_MS - 1)
    act(() => { result.current[1].addBoard('B') })
    await wait(SAVE_MS - 1)
    expect(setPref).not.toHaveBeenCalled()
    expect(result.current[0].save).toBe('saving')
    await wait(1)
    expect(setPref).toHaveBeenCalledTimes(1)
    expect(setPref.mock.calls[0][0]).toBe(WORKSPACE_PREF)
    expect(JSON.parse(setPref.mock.calls[0][1]).boards.map(b => b.name).slice(-2)).toEqual(['A', 'B'])
    expect(result.current[0].save).toBe('saved')
  })
  it('a tablet writes its own key', async () => {
    const { result } = renderHook(() => useScreenerWorkspace('tablet'))
    act(() => { result.current[1].addBoard('A') })
    await wait(SAVE_MS)
    expect(setPref.mock.calls.map(c => c[0])).toEqual([WORKSPACE_PREF_TABLET])
  })
  it('leaving inside the wait saves at once', async () => {
    const { result, unmount } = renderHook(() => useScreenerWorkspace())
    act(() => { result.current[1].addBoard('A') })
    unmount()
    expect(setPref).toHaveBeenCalledTimes(1)
  })
  it('a save the server did not take is said, kept, and goes again when asked', async () => {
    const { result } = renderHook(() => useScreenerWorkspace())
    setPref.mockResolvedValueOnce(false)
    act(() => { result.current[1].addBoard('A') })
    await wait(SAVE_MS)
    expect(result.current[0].save).toBe('failed')
    await act(async () => { result.current[1].saveNow() })
    expect(setPref).toHaveBeenCalledTimes(2)
    expect(JSON.parse(setPref.mock.calls[1][1]).boards.at(-1).name).toBe('A')
    expect(result.current[0].save).toBe('saved')
  })
  it('an older save that fails late never speaks for the newer one that landed', async () => {
    const { result } = renderHook(() => useScreenerWorkspace())
    let fail
    setPref.mockImplementationOnce(() => new Promise(r => { fail = () => r(false) }))
    act(() => { result.current[1].addBoard('A') })
    await wait(SAVE_MS)
    expect(result.current[0].save).toBe('saving') // not said as saved before the server answers
    act(() => { result.current[1].addBoard('B') })
    await wait(SAVE_MS)
    await act(async () => { fail() })
    expect(result.current[0].save).toBe('saved')
  })
  it('never writes the scan board it carried over', async () => {
    answered({ [old.BOARD_PREF]: old.serialize(old.saveMine(old.sanitize(null), 'Swing', 'm-1')) })
    const { result } = renderHook(() => useScreenerWorkspace())
    expect(result.current[0].board.name).toBe('Swing')
    act(() => { result.current[1].addBoard('A') })
    await wait(SAVE_MS)
    expect(setPref.mock.calls.map(c => c[0])).toEqual([WORKSPACE_PREF])
  })
  it('says a workspace is too big to save, and saves again once it fits', async () => {
    const { result } = renderHook(() => useScreenerWorkspace())
    act(() => { result.current[1].setSetting('big', Array.from({ length: 80 }, () => 'x'.repeat(MAX_TEXT))) })
    await wait(SAVE_MS)
    expect(result.current[0].save).toBe('too-big')
    expect(setPref).not.toHaveBeenCalled()
    act(() => { result.current[1].setSetting('big', undefined) })
    await wait(SAVE_MS)
    expect(result.current[0].save).toBe('saved')
    expect(setPref).toHaveBeenCalledTimes(1)
  })
})

describe('before the preferences have answered', () => {
  it('stored boards win over anything done to the stand-in, and the stand-in is never written', async () => {
    store = { prefs: {}, setPref, loading: true, readFailed: false }
    const { result, rerender } = renderHook(() => useScreenerWorkspace())
    act(() => { result.current[1].addBoard('Too early') })
    await wait(5000)
    expect(setPref).not.toHaveBeenCalled()
    answered({ [WORKSPACE_PREF]: mine })
    rerender()
    expect(result.current[0].boards.map(b => b.name)).toEqual(['Mine'])
    expect(result.current[0].canUndo).toBe(false)
    await wait(5000)
    expect(setPref).not.toHaveBeenCalled()
  })
  it('an edit made just before they answer is never saved, not even on leaving', async () => {
    store = { prefs: {}, setPref, loading: true, readFailed: false }
    const { result, rerender, unmount } = renderHook(() => useScreenerWorkspace())
    act(() => { result.current[1].addBoard('Too early') })
    await wait(SAVE_MS - 100)
    answered({ [WORKSPACE_PREF]: mine })
    rerender()
    expect(result.current[0].save).toBe('saved')
    await wait(5000); unmount()
    expect(setPref).not.toHaveBeenCalled()
  })
  it('a failed read saves nothing and says so', async () => {
    store = { prefs: {}, setPref, loading: false, readFailed: true }
    const { result, unmount } = renderHook(() => useScreenerWorkspace())
    act(() => { result.current[1].addBoard('A') })
    await wait(5000); unmount()
    expect(setPref).not.toHaveBeenCalled()
    expect(result.current[0].save).toBe('unread')
  })
})

describe('undo', () => {
  it('walks back edits, not which board is open, and stops at its depth', async () => {
    answered({ [WORKSPACE_PREF]: mine })
    const { result } = renderHook(() => useScreenerWorkspace())
    act(() => { result.current[1].addBoard('Two') })
    act(() => { result.current[1].pickBoard('b-1') })
    act(() => { result.current[1].removeWidget('w-1') })
    expect(result.current[0].board.widgets).toHaveLength(0)
    act(() => { result.current[1].undo() })
    expect(result.current[0].board.widgets).toHaveLength(1)
    expect(result.current[0].boardId).toBe('b-1')
    act(() => { result.current[1].undo() })
    expect(result.current[0].boards).toHaveLength(1)
    expect(result.current[0].canUndo).toBe(false)
    for (let i = 0; i < UNDO_DEPTH + 5; i++) act(() => { result.current[1].renameBoard('b-1', `n${i}`) })
    let n = 0
    act(() => { while (result.current[1].undo()) n += 1 })
    expect(n).toBe(UNDO_DEPTH)
  })
  it('boards taken from UCT Agent are one step, however many there are; only opening one is none', () => {
    answered({ [WORKSPACE_PREF]: mine })
    const { result } = renderHook(() => useScreenerWorkspace())
    const was = result.current[1].now(), board = was.boards[0]
    const made = id => ({ id, name: id, preset: null, changed: true, widgets: [] })
    act(() => { expect(result.current[1].takeBoards({ open: 'b-y', moved: {}, set: { 'b-1': { ...board, name: 'Renamed' }, 'b-x': made('b-x'), 'b-y': made('b-y') } })).toBe(true) })
    expect(result.current[1].now().boards.map(b => b.name)).toEqual(['Renamed', 'b-x', 'b-y'])
    act(() => { result.current[1].undo() })
    expect(result.current[0].boards.map(b => b.name)).toEqual(['Mine'])
    act(() => { result.current[1].addBoard('Two') })
    const depth = result.current[0].canUndo
    act(() => { result.current[1].takeBoards({ open: 'b-1', set: {}, moved: {} }) })
    expect([depth, result.current[0].boardId]).toEqual([true, 'b-1'])
    act(() => { result.current[1].undo() })
    expect(result.current[0].boards, 'undo took back the board that was added, not the opening').toHaveLength(1)
    expect(result.current[0].canUndo).toBe(false)
  })
  it('a widget writing its own state is not an edit to undo', async () => {
    answered({ [WORKSPACE_PREF]: mine })
    const { result } = renderHook(() => useScreenerWorkspace())
    act(() => { result.current[1].setOpts('w-1', { tf: '60' }) })
    expect(result.current[0].board.widgets[0].opts).toEqual({ tf: '60' })
    expect(result.current[0].canUndo).toBe(false)
  })
})

it('what a stored state serialises to is itself', () => {
  expect(JSON.parse(serialize(JSON.parse(mine), { types: {} }))).toEqual(JSON.parse(mine))
})
