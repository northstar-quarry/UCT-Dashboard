// Read again every minute while the page is looked at, and at once when it is looked at again (useVisibleRefresh.js).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import useVisibleRefresh, { REFRESH_EVERY_MS, REFRESH_MIN_GAP_MS } from './useVisibleRefresh'
import { __resetDeskVisibility, setDeskHidden } from '../../lib/deskVisibility'

let tabState
const showTab = (state) => {
  tabState = state
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
}

beforeEach(() => {
  vi.useFakeTimers()
  tabState = 'visible'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => tabState })
  __resetDeskVisibility()
})
afterEach(() => {
  vi.useRealTimers()
  delete document.visibilityState
  __resetDeskVisibility()
})

describe('useVisibleRefresh', () => {
  it('the clock is one minute, and it does not run on mount (the caller reads once itself)', () => {
    expect(REFRESH_EVERY_MS).toBe(60000)
    const run = vi.fn()
    renderHook(() => useVisibleRefresh(run))
    expect(run).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(59000) })
    expect(run).not.toHaveBeenCalled()
  })

  it('runs every minute while the page is visible', () => {
    const run = vi.fn()
    renderHook(() => useVisibleRefresh(run))
    act(() => { vi.advanceTimersByTime(60000) })
    expect(run).toHaveBeenCalledTimes(1)
    act(() => { vi.advanceTimersByTime(120000) })
    expect(run).toHaveBeenCalledTimes(3)
  })

  it('does not run while the tab is hidden, and runs at once when it is looked at again', () => {
    const run = vi.fn()
    renderHook(() => useVisibleRefresh(run))
    showTab('hidden')
    act(() => { vi.advanceTimersByTime(5 * 60000) })
    expect(run).not.toHaveBeenCalled()
    showTab('visible')
    expect(run).toHaveBeenCalledTimes(1)
    act(() => { vi.advanceTimersByTime(60000) })           // and the minute clock carries on
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('a tab flicked away and straight back does not read twice', () => {
    const run = vi.fn()
    renderHook(() => useVisibleRefresh(run))
    act(() => { vi.advanceTimersByTime(60000) })
    expect(run).toHaveBeenCalledTimes(1)
    act(() => { vi.advanceTimersByTime(REFRESH_MIN_GAP_MS - 1000) })
    showTab('hidden')
    showTab('visible')
    expect(run).toHaveBeenCalledTimes(1)
    act(() => { vi.advanceTimersByTime(2000) })
    showTab('hidden')
    showTab('visible')
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('the desktop app with every window hidden counts as hidden, and coming back reads at once', () => {
    const run = vi.fn()
    renderHook(() => useVisibleRefresh(run))
    act(() => { setDeskHidden(true) })
    act(() => { vi.advanceTimersByTime(3 * 60000) })
    expect(run).not.toHaveBeenCalled()
    act(() => { setDeskHidden(false) })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('switched off it does nothing, and switching it on starts the clock', () => {
    const run = vi.fn()
    const { rerender } = renderHook(({ enabled }) => useVisibleRefresh(run, { enabled }), { initialProps: { enabled: false } })
    act(() => { vi.advanceTimersByTime(3 * 60000) })
    showTab('hidden')
    showTab('visible')
    expect(run).not.toHaveBeenCalled()
    rerender({ enabled: true })
    act(() => { vi.advanceTimersByTime(60000) })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('calls the newest function it was given, without restarting the clock', () => {
    const first = vi.fn()
    const second = vi.fn()
    const { rerender } = renderHook(({ run }) => useVisibleRefresh(run), { initialProps: { run: first } })
    act(() => { vi.advanceTimersByTime(30000) })
    rerender({ run: second })
    act(() => { vi.advanceTimersByTime(30000) })
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('stops when the page that used it is gone', () => {
    const run = vi.fn()
    const { unmount } = renderHook(() => useVisibleRefresh(run))
    unmount()
    act(() => { vi.advanceTimersByTime(3 * 60000) })
    showTab('hidden')
    showTab('visible')
    act(() => { setDeskHidden(true) })
    act(() => { setDeskHidden(false) })
    expect(run).not.toHaveBeenCalled()
  })
})
