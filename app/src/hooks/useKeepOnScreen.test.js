import { describe, it, expect } from 'vitest'
import { keepOnScreenShift } from './useKeepOnScreen'

const R = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height })

describe('keepOnScreenShift (owner 12-07: menus opened off the bottom of a 1280x720 screen)', () => {
  it('on screen already: no move', () => {
    expect(keepOnScreenShift(R(100, 100, 200, 300), null, 1280, 720)).toMatchObject({ dx: 0, dy: 0 })
  })
  it('past the bottom with room above its button: flips to open upward', () => {
    const anchor = R(1065, 556, 20, 20)                  // the ▾ button low on the screen
    const menu = R(1065, 580, 123, 306)                  // opened below it, foot at 886 > 720
    const { dy } = keepOnScreenShift(menu, anchor, 1280, 720)
    expect(menu.bottom + dy).toBe(anchor.top - 4)        // sits just above the button
  })
  it('past the bottom with no room above: slides up just enough', () => {
    const anchor = R(100, 120, 20, 20)
    const menu = R(100, 144, 200, 640)
    const { dy } = keepOnScreenShift(menu, anchor, 1280, 720)
    expect(menu.bottom + dy).toBe(720 - 8)
    expect(menu.top + dy).toBeGreaterThanOrEqual(8)
  })
  it('past the right edge: slides left', () => {
    const { dx } = keepOnScreenShift(R(1200, 100, 230, 200), null, 1280, 720)
    expect(1200 + 230 + dx).toBe(1280 - 8)
  })
})
