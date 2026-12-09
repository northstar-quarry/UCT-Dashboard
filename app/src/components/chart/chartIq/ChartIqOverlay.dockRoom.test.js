// The plan dock grows up from the foot of the price pane; dockRoom is the room it may take before it reaches the read
// line / context strip at the top of the same chart (measured 2026-12-08 on a short board pane: an opened plan card
// covered both).
import { describe, it, expect } from 'vitest'
import { dockRoom } from './ChartIqOverlay'

const rect = (top, bottom) => ({ top, bottom, height: bottom - top })

describe('dockRoom', () => {
  it('is the gap between the dock foot and the lowest top strip, less the gap', () => {
    expect(dockRoom(rect(228, 627), [rect(239, 263), rect(265, 282)])).toBe(627 - 282 - 6)
  })
  it('never negative when the strips reach the dock foot', () => {
    expect(dockRoom(rect(100, 300), [rect(150, 298)])).toBe(0)
  })
  it('ignores hidden strips and strips below the dock foot (another chart), and is null with nothing to avoid', () => {
    expect(dockRoom(rect(0, 400), [rect(0, 0), rect(500, 520)])).toBe(null)
    expect(dockRoom(rect(0, 400), [])).toBe(null)
    expect(dockRoom(null, [rect(10, 20)])).toBe(null)
  })
})
