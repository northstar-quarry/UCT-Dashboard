// Where the editor and the alert form go on a chart too small for them (smallChartPlaces.js). Boxes measured on a 2x2 grid
// at 1550x800. SP1/SP4 are the controls: a chart with room keeps the place it had.
import { describe, it, expect } from 'vitest'
import { EDITOR_MIN_H, EDITOR_W, FORM_MIN_H, FORM_W, INSET, alertFormBox, editorBox } from './smallChartPlaces'

const VW = 1550
const VH = 800
const box = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height })
const CELLS = { topLeft: box(67, 77, 733, 337), topRight: box(810, 77, 733, 337), bottomLeft: box(67, 456, 733, 337), bottomRight: box(810, 456, 733, 337) }
const each = Object.entries(CELLS)
const onScreen = (b, w, h) => b.left >= INSET && b.top >= INSET && b.left + w <= VW - INSET && b.top + h <= VH - INSET

describe('the editor', () => {
  it('SP1 CONTROL a chart that can hold it: over its left edge, as tall as the chart', () => {
    expect(editorBox(box(67, 77, 1476, 716), VW, VH)).toEqual({ top: 85, left: 75, height: 700 })
    expect(editorBox(null, VW, VH)).toEqual({ top: 8, left: 8, height: 784 })
  })
  it.each(each)('SP2 on the %s cell: whole on the screen, and its own chart stays in view', (_, cell) => {
    const b = editorBox(cell, VW, VH)
    expect(b).toMatchObject({ top: INSET, height: VH - 2 * INSET })
    expect(onScreen(b, EDITOR_W, b.height)).toBe(true)
    expect(b.left >= cell.right || b.left + EDITOR_W <= cell.left).toBe(true)
  })
  it('SP3 no room on either side, or a low screen: over the chart, still whole', () => {
    const wide = editorBox(box(67, 456, 1476, 337), VW, VH)
    expect(wide).toEqual({ top: 232, left: 75, height: EDITOR_MIN_H })
    expect(editorBox(CELLS.bottomLeft, VW, 420)).toMatchObject({ top: 8, height: 404 })
  })
})

describe('the alert form', () => {
  const bellOf = (cell) => box(cell.left + 436, cell.top + 8, 24, 24)
  it('SP4 CONTROL a chart with room, a phone, and a page not laid out yet: left where it is', () => {
    const big = box(67, 77, 1476, 716)
    expect(alertFormBox({ bell: bellOf(big), chart: big }, VW, VH)).toBeNull()
    expect(alertFormBox({ bell: bellOf(CELLS.topLeft), chart: CELLS.topLeft }, 820, VH)).toBeNull()
    expect(alertFormBox({ bell: box(0, 0, 0, 0), chart: box(0, 0, 0, 0) }, VW, VH)).toBeNull()
    expect(alertFormBox({ bell: null, chart: null }, VW, VH)).toBeNull()
  })
  it.each(each)('SP5 on the %s cell: whole on the screen, under its bell where that fits', (_, cell) => {
    const bell = bellOf(cell)
    const b = alertFormBox({ bell, chart: cell }, VW, VH)
    expect(onScreen(b, FORM_W, FORM_MIN_H)).toBe(true)
    expect(b.top + b.maxHeight).toBe(VH - INSET)
    expect(b.left).toBe(bell.right - INSET - FORM_W)
  })
  it('SP6 a tall chart whose bell is too near its left edge: moved onto the screen', () => {
    const tall = box(0, 0, 400, 780)
    expect(alertFormBox({ bell: box(100, 8, 24, 24), chart: tall }, VW, VH)).toMatchObject({ left: INSET, top: 48 })
  })
})
