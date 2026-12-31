import { describe, it, expect } from 'vitest'
import { renderHook } from '@testing-library/react'
import useKeepOnScreen, { keepOnScreenShift } from './useKeepOnScreen'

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

it('is measured where it stands now, also with "reduce motion", where every change of style is a very short transition', () => {
  const [mic, said] = [document.createElement('span'), document.createElement('div')]; document.body.append(mic, said)
  mic.getBoundingClientRect = () => R(206, 165, 44, 44)
  let placed = false
  said.getBoundingClientRect = () => (placed && said.style.transition === 'none' ? R(112, 213, 270, 110) : R(0, 852, 270, 110))      // a transition still shows the place before
  const { rerender } = renderHook(() => useKeepOnScreen({ current: said }, true, { current: mic }))
  expect(said.style.translate).toBe('8px -801px')
  placed = true; rerender()
  expect(said.style.translate, 'moved as if it still stood below the screen').toBe('')
  expect(said.style.transition).toBe('')
})

// jsdom lays nothing out: the boxes are given.
describe('a popup that is not drawn on the body stays inside the window that would cut it off', () => {
  const put = (el, rect) => { el.getBoundingClientRect = () => rect; return el }
  const world = (panelRect) => {
    const panel = put(document.createElement('div'), panelRect)
    panel.style.overflow = 'hidden'
    const mic = put(document.createElement('span'), R(700, 560, 28, 28))
    const said = put(document.createElement('span'), R(700, 596, 270, 90))      // hangs under the microphone, to its right
    panel.append(mic); mic.append(said); document.body.append(panel)
    return { mic, said }
  }
  const moved = (inside) => {
    const { mic, said } = world(R(300, 100, 460, 540))                          // a window from 300 to 760, its foot at 640
    renderHook(() => useKeepOnScreen({ current: said }, true, { current: mic }, inside ? { inside } : undefined))
    return said.style.translate
  }
  it('moves left of its right edge and opens upward at its foot', () => {
    expect(moved(true)).toBe('-218px -130px')                                   // right edge at 752, foot 4px over the microphone
  })
  it('without `inside` only the screen counts, as before', () => {
    expect(moved(false)).toBe('')
  })
})
