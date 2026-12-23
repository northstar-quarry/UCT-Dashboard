import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

let store
vi.mock('../../../../hooks/usePreferences', () => ({ default: () => store, parsePref: v => v }))
import useScreenerWorkspace, { SAVE_MS, UNDO_DEPTH } from '../useScreenerWorkspace'
import { WORKSPACE_PREF, WORKSPACE_PREF_TABLET, serialize, MAX_TEXT } from '../boardModel'
import * as old from '../../focus/board/boardModel'

const setPref = vi.fn()
const answered = (prefs = {}) => { store = { prefs, setPref, loading: false, readFailed: false } }
const mine = JSON.stringify({ v: 1, boardId: 'b-1', settings: {}, boards: [{ id: 'b-1', name: 'Mine', preset: null, changed: true, widgets: [{ id: 'w-1', type: 'chart', x: 0, y: 0, w: 24, h: 20, color: 'A' }] }] })
const wait = ms => act(() => { vi.advanceTimersByTime(ms) })
beforeEach(() => { vi.useFakeTimers(); setPref.mockClear(); answered() })
afterEach(() => vi.useRealTimers())

describe('saving', () => {
  it('opens on what is stored and writes nothing until something changes', () => {
    answered({ [WORKSPACE_PREF]: mine })
    const { result, unmount } = renderHook(() => useScreenerWorkspace())
    expect(result.current[0].board.name).toBe('Mine')
    wait(5000); unmount()
    expect(setPref).not.toHaveBeenCalled()
  })
  it('writes many changes once, after they stop, and what it wrote reads back the same', () => {
    const { result } = renderHook(() => useScreenerWorkspace())
    act(() => { result.current[1].addBoard('A') })
    wait(SAVE_MS - 1)
    act(() => { result.current[1].addBoard('B') })
    wait(SAVE_MS - 1)
    expect(setPref).not.toHaveBeenCalled()
    expect(result.current[0].save).toBe('saving')
    wait(1)
    expect(setPref).toHaveBeenCalledTimes(1)
    expect(setPref.mock.calls[0][0]).toBe(WORKSPACE_PREF)
    expect(JSON.parse(setPref.mock.calls[0][1]).boards.map(b => b.name).slice(-2)).toEqual(['A', 'B'])
    expect(result.current[0].save).toBe('saved')
  })
  it('a tablet writes its own key', () => {
    const { result } = renderHook(() => useScreenerWorkspace('tablet'))
    act(() => { result.current[1].addBoard('A') })
    wait(SAVE_MS)
    expect(setPref.mock.calls.map(c => c[0])).toEqual([WORKSPACE_PREF_TABLET])
  })
  it('leaving inside the wait saves at once', () => {
    const { result, unmount } = renderHook(() => useScreenerWorkspace())
    act(() => { result.current[1].addBoard('A') })
    unmount()
    expect(setPref).toHaveBeenCalledTimes(1)
  })
  it('never writes the scan board it carried over', () => {
    answered({ [old.BOARD_PREF]: old.serialize(old.saveMine(old.sanitize(null), 'Swing', 'm-1')) })
    const { result } = renderHook(() => useScreenerWorkspace())
    expect(result.current[0].board.name).toBe('Swing')
    act(() => { result.current[1].addBoard('A') })
    wait(SAVE_MS)
    expect(setPref.mock.calls.map(c => c[0])).toEqual([WORKSPACE_PREF])
  })
  it('says a workspace is too big to save, and saves again once it fits', () => {
    const { result } = renderHook(() => useScreenerWorkspace())
    act(() => { result.current[1].setSetting('big', Array.from({ length: 80 }, () => 'x'.repeat(MAX_TEXT))) })
    wait(SAVE_MS)
    expect(result.current[0].save).toBe('too-big')
    expect(setPref).not.toHaveBeenCalled()
    act(() => { result.current[1].setSetting('big', undefined) })
    wait(SAVE_MS)
    expect(result.current[0].save).toBe('saved')
    expect(setPref).toHaveBeenCalledTimes(1)
  })
})

describe('before the preferences have answered', () => {
  it('stored boards win over anything done to the stand-in, and the stand-in is never written', () => {
    store = { prefs: {}, setPref, loading: true, readFailed: false }
    const { result, rerender } = renderHook(() => useScreenerWorkspace())
    act(() => { result.current[1].addBoard('Too early') })
    wait(5000)
    expect(setPref).not.toHaveBeenCalled()
    answered({ [WORKSPACE_PREF]: mine })
    rerender()
    expect(result.current[0].boards.map(b => b.name)).toEqual(['Mine'])
    expect(result.current[0].canUndo).toBe(false)
    wait(5000)
    expect(setPref).not.toHaveBeenCalled()
  })
  it('an edit made just before they answer is never saved, not even on leaving', () => {
    store = { prefs: {}, setPref, loading: true, readFailed: false }
    const { result, rerender, unmount } = renderHook(() => useScreenerWorkspace())
    act(() => { result.current[1].addBoard('Too early') })
    wait(SAVE_MS - 100)
    answered({ [WORKSPACE_PREF]: mine })
    rerender()
    expect(result.current[0].save).toBe('saved')
    wait(5000); unmount()
    expect(setPref).not.toHaveBeenCalled()
  })
  it('a failed read saves nothing and says so', () => {
    store = { prefs: {}, setPref, loading: false, readFailed: true }
    const { result, unmount } = renderHook(() => useScreenerWorkspace())
    act(() => { result.current[1].addBoard('A') })
    wait(5000); unmount()
    expect(setPref).not.toHaveBeenCalled()
    expect(result.current[0].save).toBe('unread')
  })
})

describe('undo', () => {
  it('walks back edits, not which board is open, and stops at its depth', () => {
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
  it('a widget writing its own state is not an edit to undo', () => {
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
