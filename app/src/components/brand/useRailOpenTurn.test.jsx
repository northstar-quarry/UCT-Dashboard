// The sidebar compass turns once the moment a mouse touches the rail, never on a timer (owner 2026-12-13).
//   R1 entering turns it at once (no hover-intent wait), and only once while the mouse stays
//   R2 re-entering within the cooldown after leaving: no turn; after it: a turn
//   R3 touch never turns it
//   R6 Mark3D plays one turn per turnKey change, and none for its first value
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act, render, cleanup } from '@testing-library/react'
import useRailOpenTurn, { RAIL_TURN_COOLDOWN_MS } from './useRailOpenTurn'
import Mark3D from './Mark3D'

let clock = 0
const now = () => clock
const mouse = { pointerType: 'mouse' }

beforeEach(() => { vi.useFakeTimers(); clock = 0 })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); delete Element.prototype.animate })

function setup() {
  const h = renderHook(() => useRailOpenTurn(now))
  const enter = (e = mouse) => act(() => h.result.current.onPointerEnter(e))
  const leave = (e = mouse) => act(() => h.result.current.onPointerLeave(e))
  const wait = (ms) => act(() => { clock += ms; vi.advanceTimersByTime(ms) })
  return { enter, leave, wait, key: () => h.result.current.turnKey }
}

describe('useRailOpenTurn', () => {
  it('R1 the first touch turns it at once, and only once', () => {
    const r = setup()
    r.enter()
    expect(r.key()).toBe(1)                                    // no wait at all
    r.enter(); r.wait(5000)
    expect(r.key()).toBe(1)                                    // no timer, no second turn while inside
  })

  it('R2 the cooldown after leaving', () => {
    const r = setup()
    r.enter(); r.leave()
    r.wait(RAIL_TURN_COOLDOWN_MS - 500)
    r.enter(); r.leave()                                       // too soon (and this leave restarts the wait)
    expect(r.key()).toBe(1)
    r.wait(RAIL_TURN_COOLDOWN_MS)
    r.enter()
    expect(r.key()).toBe(2)
  })

  it('R3 touch never turns it', () => {
    const r = setup()
    r.enter({ pointerType: 'touch' }); r.wait(500)
    expect(r.key()).toBe(0)
  })
})

describe('Mark3D turnKey', () => {
  it('R6 one turn per change, none for the first value', () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })))
    const animate = vi.fn(() => ({ cancel() {}, playState: 'finished' }))
    Element.prototype.animate = animate
    const view = render(<Mark3D turnKey={0} />)
    expect(animate).not.toHaveBeenCalled()
    view.rerender(<Mark3D turnKey={1} />)
    expect(animate).toHaveBeenCalledTimes(1)
    view.rerender(<Mark3D turnKey={1} />)
    expect(animate).toHaveBeenCalledTimes(1)
    view.rerender(<Mark3D turnKey={2} />)
    expect(animate).toHaveBeenCalledTimes(2)
  })
})
