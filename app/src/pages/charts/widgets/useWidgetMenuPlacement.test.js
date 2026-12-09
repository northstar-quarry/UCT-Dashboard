import { describe, it, expect } from 'vitest'
import { placeWidgetMenu } from './useWidgetMenuPlacement'

const el = (left, top, width, height) => ({ getBoundingClientRect: () => ({ left, top, width, height, right: left + width, bottom: top + height }) })
const VW = 1600, VH = 900, W = 268

describe('placeWidgetMenu (owner 11-14)', () => {
  it('a left-half widget gets the menu on its right, top flush with the frame, as tall as the widget', () => {
    const p = placeWidgetMenu({ frame: el(20, 60, 560, 800), panelW: W, vw: VW, vh: VH })
    expect(p).toEqual({ left: 588, top: 60, maxHeight: 800, side: 'right' })
  })
  it('a right-half widget gets it on its left', () => {
    const p = placeWidgetMenu({ frame: el(1000, 60, 580, 400), panelW: W, vw: VW, vh: VH })
    expect(p.side).toBe('left')
    expect(p.left).toBe(1000 - 8 - W)
  })
  it('a short widget still gets a usable menu, capped by the screen', () => {
    // ⚰️ this pinned VH - 8 - 700 = 192 px: the squashed menu the owner reported 12-07.
    // Now the menu keeps MIN_H (380) and slides up so its foot stays on screen.
    const p = placeWidgetMenu({ frame: el(20, 700, 400, 120), panelW: W, vw: VW, vh: VH })
    expect(p.maxHeight).toBe(380)
    expect(p.top).toBe(VH - 8 - 380)
  })
  it('no room either side → drops down from the gear, right-aligned inside the widget', () => {
    const p = placeWidgetMenu({ frame: el(8, 60, 1584, 800), gear: el(1540, 66, 24, 24), panelW: W, vw: VW, vh: VH })
    expect(p.side).toBe('down')
    expect(p.left).toBe(1564 - W)
    expect(p.top).toBe(96)
  })
  it('dropdown mode always drops down', () => {
    expect(placeWidgetMenu({ frame: el(20, 60, 400, 600), gear: el(380, 66, 24, 24), panelW: W, dropdown: true, vw: VW, vh: VH }).side).toBe('down')
  })
})

describe('a widget low on the screen (owner 12-07: the menu opened squashed)', () => {
  const box = (left, top, width, height) => ({ getBoundingClientRect: () => ({ left, top, width, height, right: left + width, bottom: top + height }) })
  it('beside the widget: keeps its full height and slides up to fit', () => {
    // a 230px-tall widget whose top sits 230px above the bottom of a 900px screen
    const p = placeWidgetMenu({ frame: box(100, 670, 390, 230), gear: null, panelW: 300, vw: 1600, vh: 900 })
    expect(p.side).toBe('right')
    expect(p.maxHeight).toBeGreaterThanOrEqual(380)
    expect(p.top + p.maxHeight).toBeLessThanOrEqual(900 - 8)
  })
  it('high on the screen: still flush with the widget top (unchanged)', () => {
    const p = placeWidgetMenu({ frame: box(100, 60, 390, 600), gear: null, panelW: 300, vw: 1600, vh: 900 })
    expect(p.top).toBe(60)
    expect(p.maxHeight).toBe(600)
  })
  it('dropdown: opens upward enough to keep its height', () => {
    const gear = box(470, 680, 20, 20)
    const p = placeWidgetMenu({ frame: box(0, 670, 1600, 230), gear, panelW: 300, vw: 1600, vh: 900 })
    expect(p.side).toBe('down')
    expect(p.maxHeight).toBeGreaterThanOrEqual(380)
    expect(p.top + p.maxHeight).toBeLessThanOrEqual(900 - 8)
  })
})
