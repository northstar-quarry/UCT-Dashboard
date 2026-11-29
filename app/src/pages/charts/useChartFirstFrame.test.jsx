// useChartFirstFrame: the board's charts commit first; its other widgets in the frame after the page's first chart paint.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act, render } from '@testing-library/react'
import useChartFirstFrame, { CHART_FIRST_MAX_WAIT_MS } from './useChartFirstFrame'
import { FIRST_CHART_PAINT_EVENT } from '../../lib/firstChartPaint'
import { WorkspaceContext } from './WorkspaceContext'

let frames = []
const raf = (fn) => { frames.push(fn); return frames.length }
const caf = () => {}
const runFrame = () => { const q = frames; frames = []; q.forEach((f) => f()) }
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); frames = []; try { performance.clearMarks(FIRST_CHART_PAINT_EVENT) } catch { /* */ } })
afterEach(() => { vi.useRealTimers() })
const hook = (types) => renderHook((p) => useChartFirstFrame(p.types, { raf, caf }), { initialProps: { types } })

describe('useChartFirstFrame', () => {
  it('a board with a chart: closed until the first chart paint AND the next frame, then latched open', () => {
    const { result, rerender } = hook(['chart', 'watchlist'])
    expect(result.current).toBe(false)
    act(() => { window.dispatchEvent(new Event(FIRST_CHART_PAINT_EVENT)) })
    expect(result.current).toBe(false)          // the chart's frame first
    act(() => runFrame())
    expect(result.current).toBe(true)
    rerender({ types: ['chart', 'watchlist', 'news'] })
    expect(result.current).toBe(true)           // latched
  })
  it('a board with widgets and no chart: open in its first render (no frame, no wait)', () => {
    const { result } = hook(['watchlist', 'news'])
    expect(result.current).toBe(true)
    expect(frames.length).toBe(0)
  })
  it('the empty board before the preferences land decides nothing; the board that arrives does', () => {
    const { result, rerender } = hook([])
    expect(result.current).toBe(false)
    rerender({ types: ['chart', 'themes'] })
    expect(result.current).toBe(false)
    act(() => { vi.advanceTimersByTime(CHART_FIRST_MAX_WAIT_MS + 1) })   // a chart that never paints holds nothing long
    act(() => runFrame())
    expect(result.current).toBe(true)
  })
  it('a page whose first chart already painted opens at once', () => {
    performance.mark(FIRST_CHART_PAINT_EVENT)
    const { result } = hook(['chart', 'watchlist'])
    expect(result.current).toBe(true)
  })
})

import { useStagedRest, BOARD_COMPLETE_MARK } from './useChartFirstFrame'

describe('useStagedRest: the rest of the board, one widget per task', () => {
  const tasks = []
  const post = (fn) => { tasks.push(fn); return () => {} }
  const runTask = () => act(() => { const f = tasks.shift(); f && f() })
  it('nothing before the gate; then ONE widget per task, in board order; the board-complete mark after the last frame', () => {
    tasks.length = 0
    const marks = []
    const { result, rerender } = renderHook((p) => useStagedRest(p.ids, p.open, { post, raf, mark: (n) => marks.push(n) }), { initialProps: { ids: ['a', 'b', 'c'], open: false } })
    expect(tasks.length).toBe(0)
    expect(['a', 'b', 'c'].filter((x) => result.current.has(x))).toEqual([])
    rerender({ ids: ['a', 'b', 'c'], open: true })
    expect(tasks.length).toBe(1)                        // one task asked, nothing admitted in the gate's own commit
    runTask(); expect(['a', 'b', 'c'].filter((x) => result.current.has(x))).toEqual(['a'])
    expect(tasks.length).toBe(1)                        // the next widget is the NEXT task, never the same one
    runTask(); expect(['a', 'b', 'c'].filter((x) => result.current.has(x))).toEqual(['a', 'b'])
    runTask(); expect(['a', 'b', 'c'].filter((x) => result.current.has(x))).toEqual(['a', 'b', 'c'])
    expect(tasks.length).toBe(0)
    expect(marks).toEqual([])
    act(() => runFrame())
    expect(marks).toEqual([BOARD_COMPLETE_MARK])
    rerender({ ids: ['a', 'b', 'c', 'd'], open: true })
    expect(result.current.has('d')).toBe(true)          // latched: a widget added later mounts at once
  })
})
