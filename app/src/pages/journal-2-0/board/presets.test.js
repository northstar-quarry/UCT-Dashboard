import { describe, expect, it } from 'vitest'
import { PRESETS, SCREEN_ROWS } from './presets'
import { TYPES, WIDGETS } from './widgetRegistry'
import { COLS, boardFromPreset, isDocked, overlaps, rowsOf, sanitize, settle } from './boardModel'

describe('the preset boards', () => {
  it('has starters, and every id is one of a kind', () => {
    expect(PRESETS.filter(p => p.starter).length).toBeGreaterThanOrEqual(1)
    expect(new Set(PRESETS.map(p => p.id)).size).toBe(PRESETS.length)
  })
  it.each(PRESETS.map(p => [p.id, p]))('%s uses only real widgets, laid inside the grid at or over their minimum', (_id, p) => {
    expect(p.name).toBeTruthy()
    expect(p.blurb.endsWith('.')).toBe(true)
    for (const w of p.widgets) {
      expect(WIDGETS[w.type], w.type).toBeTruthy()
      expect(w.x >= 0 && w.x + w.w <= COLS).toBe(true)
      expect(w.w).toBeGreaterThanOrEqual(TYPES[w.type].minW)
      expect(w.h).toBeGreaterThanOrEqual(TYPES[w.type].minH)
    }
  })
  it.each(PRESETS.map(p => [p.id, p]))('%s is drawn exactly as it was laid: nothing overlaps and nothing has to move', (_id, p) => {
    const slots = p.widgets.filter(w => w.tabOf === undefined)
    slots.forEach((a, i) => slots.forEach((b, j) => { if (i < j) expect(overlaps(a, b), `${a.type} over ${b.type}`).toBe(false) }))
    const board = boardFromPreset(p, 'b-x', TYPES)
    expect(board.widgets).toHaveLength(p.widgets.length)
    const laid = p.widgets.map((w, i) => ({ ...w, id: `w-x-${i + 1}` })).filter(w => w.tabOf === undefined)
    for (const w of settle(laid)) {
      const got = board.widgets.find(o => o.id === w.id)
      const src = laid.find(o => o.id === w.id)
      expect([got.x, got.y, got.w, got.h], src.type).toEqual([src.x, src.y, src.w, src.h])
    }
  })
  it.each(PRESETS.map(p => [p.id, p]))('%s is one screen, every column used from top to bottom', (_id, p) => {
    const board = boardFromPreset(p, 'b-x', TYPES)
    expect(rowsOf(board.widgets)).toBe(SCREEN_ROWS)
    const slots = board.widgets.filter(w => !isDocked(w))
    expect(slots.reduce((n, w) => n + w.w * w.h, 0)).toBe(COLS * SCREEN_ROWS)
  })
  it.each(PRESETS.map(p => [p.id, p]))('%s puts each of its tabs in the slot it names', (_id, p) => {
    const board = boardFromPreset(p, 'b-x', TYPES)
    p.widgets.forEach((w, i) => expect(board.widgets.find(o => o.id === `w-x-${i + 1}`).opts?.dock).toBe(w.tabOf === undefined ? undefined : `w-x-${w.tabOf + 1}`))
  })
  it('opens a new member on the starters', () => {
    const s = sanitize(null, { presets: PRESETS, types: TYPES })
    expect(s.boards.map(b => b.preset)).toEqual(PRESETS.filter(p => p.starter).map(p => p.id))
  })
})
