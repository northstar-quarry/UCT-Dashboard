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
