// ⚡ (2026-11-30, #3513's merge check: A/B 46540180060, a kept 1m board drew 33,645-59,746 canvas calls in 150 s while the page
// was on /uct-20) A BOARD HIDDEN BECAUSE THE WORKSPACE IS AWAY RE-RENDERS NOTHING; THE SHOW CATCHES UP IN ITS OWN TASK.
//   AW1 (red first) a CURRENT kept board marked away: its feed is never forwarded while hidden (no idle catch-up, no idle
//       re-render), and the show forwards it once, synchronously, in the show's own task
//   AW2 a nested slot (the double buffer's shadow) under an away board: the same
//   AW3 CONTROL: the same board hidden behind another board (not away) keeps its idle catch-up, as before
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createBoardVisibility, forwardWhileCurrent, forwardWhileShown, keptCurrentNow } from './boardVisibility'

let idleCbs
beforeEach(() => {
  vi.useFakeTimers()
  idleCbs = []
  vi.stubGlobal('requestIdleCallback', (fn) => { idleCbs.push(fn); return idleCbs.length })
  vi.stubGlobal('cancelIdleCallback', () => {})
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
const drainIdle = () => { for (let i = 0; i < 10 && idleCbs.length; i++) for (const fn of idleCbs.splice(0)) fn({ timeRemaining: () => 50, didTimeout: false }) }

function keptBoard({ away }) {
  const v = createBoardVisibility({ layer: true, current: true, kept: true })
  v.away = away
  v.set('hidden')
  return v
}

describe('a board away with the workspace', () => {
  it('AW1 (red first) its feeds are not re-rendered while away; the show catches up in its own task', async () => {
    const v = keptBoard({ away: true })
    const base = vi.fn(); const dev = vi.fn()
    const fb = forwardWhileCurrent(v, base)
    const fd = forwardWhileShown(v, dev, () => dev(), { idle: true })
    fb.cb(); fb.cb(); fd.cb(); fd.cb()
    await vi.advanceTimersByTimeAsync(5000); drainIdle(); await vi.advanceTimersByTimeAsync(5000)
    expect(base, 'the base feed re-rendered a board that is away').toHaveBeenCalledTimes(0)
    expect(dev, 'the developing bar re-rendered a board that is away').toHaveBeenCalledTimes(0)
    expect(keptCurrentNow(v)).toBe(false)
    v.set('visible'); v.away = false
    expect(base, 'the show did not catch the base feed up in its task').toHaveBeenCalledTimes(1)
    expect(dev).toHaveBeenCalledTimes(1)
    fb.stop(); fd.stop()
  })

  it('AW2 a nested slot under an away board: no hidden re-render, caught up on the show', async () => {
    const board = keptBoard({ away: true })
    const slot = createBoardVisibility({ layer: true, current: true, parent: board })
    const n = vi.fn()
    const f = forwardWhileCurrent(slot, n)
    f.cb()
    await vi.advanceTimersByTimeAsync(5000); drainIdle(); await vi.advanceTimersByTimeAsync(5000)
    expect(n).toHaveBeenCalledTimes(0)
    board.set('visible'); board.away = false
    expect(n).toHaveBeenCalledTimes(1)
    f.stop()
  })

  it('AW3 CONTROL: a board behind another board (not away) keeps its idle catch-up', async () => {
    const v = keptBoard({ away: false })
    const base = vi.fn()
    const f = forwardWhileCurrent(v, base)
    f.cb()
    await vi.advanceTimersByTimeAsync(5000); drainIdle(); await vi.advanceTimersByTimeAsync(5000)
    expect(base, 'NON-VACUITY: a kept board is kept current while behind another board').toHaveBeenCalled()
    f.stop()
  })
})
