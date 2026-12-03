// ⚡ (2026-12-01, rig pageswitch-away 46559305653: a board kept behind another page still re-rendered its bar-close countdown
// every second, and the chart pane's row fit read layout after it) A HIDDEN BOARD'S CLOCK DOES NOT TICK.
//   CD1 (red first) a board handle hidden: the countdown schedules no interval and does not change over 10 s
//   CD2 shown again: it ticks in a task of its own (not inside the show), then every second
//   CD3 CONTROL: no board (a standalone chart) ticks every second, as before
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { BarCloseCountdown } from './ChartToolbar'
import { BoardVisibilityContext, createBoardVisibility } from './boardVisibility'

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-01T15:00:00Z')) })
afterEach(() => { cleanup(); vi.useRealTimers() })
const text = (c) => c.container.textContent

describe('the bar-close countdown of a hidden board', () => {
  it('CD1 + CD2 hidden: no tick; shown: the first tick after the show\'s task, then every second', async () => {
    const vis = createBoardVisibility({ layer: true })
    vis.set('hidden')
    const c = render(<BoardVisibilityContext.Provider value={vis}><BarCloseCountdown periodSec={60} /></BoardVisibilityContext.Provider>)
    const t0 = text(c)
    expect(t0, 'NON-VACUITY: the first value is rendered').toMatch(/\d\d:\d\d/)
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(text(c), 'a hidden board\'s countdown ticked').toBe(t0)
    expect(vi.getTimerCount(), 'a hidden board keeps a timer').toBe(0)
    act(() => { vis.set('visible') })
    expect(text(c), 'the show\'s own task re-rendered the countdown').toBe(t0)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const t1 = text(c)
    expect(t1).not.toBe(t0)
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(text(c)).not.toBe(t1)
  })

  it('CD3 CONTROL: no board ticks every second', async () => {
    const c = render(<BarCloseCountdown periodSec={60} />)
    const t0 = text(c)
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(text(c)).not.toBe(t0)
  })
})
