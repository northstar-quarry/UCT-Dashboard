// The marks on a report's picture (Release 3 spec D): pictureBoxes.js, pure.
import { describe, expect, it } from 'vitest'
import {
  MERGE_MS, MIN_SIDE, PAST_MAX, TOOLS, addBox, canUndo, clampBox, emptyBoxes, moveBox, removeBox, resizeBox, undo,
} from './pictureBoxes'

const T0 = 1_766_500_000_000
const one = (tool = 'highlight', rect = { x: 0.2, y: 0.3, w: 0.3, h: 0.2 }) => addBox(emptyBoxes(), tool, rect)

describe('add', () => {
  it('a new box is last, keeps its tool and its place, and gets an id never used before', () => {
    let s = emptyBoxes()
    expect(s).toEqual({ boxes: [], past: [], seq: 0, last: null })
    s = addBox(s, 'highlight', { x: 0.1, y: 0.2, w: 0.3, h: 0.4 })
    s = addBox(s, 'hide', { x: 0.5, y: 0.5, w: 0.25, h: 0.25 })
    expect(s.boxes).toEqual([
      { id: 1, tool: 'highlight', x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
      { id: 2, tool: 'hide', x: 0.5, y: 0.5, w: 0.25, h: 0.25 },
    ])
    // an id is not reused after a box has gone (a box that comes back by Undo keeps its own)
    s = removeBox(s, 2)
    s = addBox(s, 'hide', { x: 0, y: 0, w: 0.1, h: 0.1 })
    expect(s.boxes.map((b) => b.id)).toEqual([1, 3])
  })
  it('never changes the state it was given', () => {
    const before = one()
    const frozen = JSON.stringify(before)
    addBox(before, 'hide', { x: 0, y: 0, w: 0.5, h: 0.5 })
    moveBox(before, 1, 0.1, 0.1, T0)
    resizeBox(before, 1, 0.1, 0.1, T0)
    removeBox(before, 1)
    undo(before)
    expect(JSON.stringify(before)).toBe(frozen)
  })
  it('the two tools, and anything else is a highlight', () => {
    expect(TOOLS).toEqual(['highlight', 'hide'])
    expect(one('circle').boxes[0].tool).toBe('highlight')
  })
})

describe('clamp', () => {
  it('four decimals', () => {
    expect(clampBox({ id: 1, tool: 'hide', x: 0.123456, y: 0.2, w: 0.333333, h: 0.1 })).toEqual({ id: 1, tool: 'hide', x: 0.1235, y: 0.2, w: 0.3333, h: 0.1 })
  })
  it('sides of at least 1 percent', () => {
    expect(MIN_SIDE).toBe(0.01)
    const b = clampBox({ x: 0.5, y: 0.5, w: 0, h: -3 })
    expect([b.w, b.h]).toEqual([0.01, 0.01])
  })
  it('always inside the picture', () => {
    expect(clampBox({ x: 0.9, y: 0.95, w: 0.3, h: 0.2 })).toMatchObject({ x: 0.7, y: 0.8, w: 0.3, h: 0.2 })
    expect(clampBox({ x: -1, y: -0.2, w: 5, h: 2 })).toMatchObject({ x: 0, y: 0, w: 1, h: 1 })
  })
  it('what is not a number is 0 (a side: the least)', () => {
    expect(clampBox({ x: 'a', y: NaN, w: undefined, h: null })).toMatchObject({ x: 0, y: 0, w: 0.01, h: 0.01 })
  })
})

describe('move and resize', () => {
  it('a move shifts the box and stops at the edge', () => {
    let s = one()
    s = moveBox(s, 1, 0.01, -0.01, T0)
    expect(s.boxes[0]).toMatchObject({ x: 0.21, y: 0.29, w: 0.3, h: 0.2 })
    s = moveBox(s, 1, 5, 5, T0 + 5000)
    expect(s.boxes[0]).toMatchObject({ x: 0.7, y: 0.8, w: 0.3, h: 0.2 })
  })
  it('a resize grows from the top left corner, stops at the edge and at 1 percent', () => {
    let s = one()
    s = resizeBox(s, 1, 0.01, 0.02, T0)
    expect(s.boxes[0]).toMatchObject({ x: 0.2, y: 0.3, w: 0.31, h: 0.22 })
    s = resizeBox(s, 1, 9, 9, T0 + 5000)
    expect(s.boxes[0]).toMatchObject({ x: 0.2, y: 0.3, w: 0.8, h: 0.7 })   // its corner did not move
    s = resizeBox(s, 1, -9, -9, T0 + 10000)
    expect(s.boxes[0]).toMatchObject({ x: 0.2, y: 0.3, w: 0.01, h: 0.01 })
  })
  it('a move that changes nothing, or of a box that is not there, is the same state', () => {
    const s = moveBox(one('hide', { x: 0, y: 0, w: 0.5, h: 0.5 }), 1, -0.1, -0.1, T0)
    expect(s.past).toHaveLength(1)                    // only the add is there to undo
    const t = one()
    expect(moveBox(t, 99, 0.1, 0.1, T0)).toBe(t)
    expect(resizeBox(t, 99, 0.1, 0.1, T0)).toBe(t)
    expect(removeBox(t, 99)).toBe(t)
  })
})

describe('undo', () => {
  it('goes back one step at a time, to nothing', () => {
    let s = one()
    s = addBox(s, 'hide', { x: 0.6, y: 0.6, w: 0.2, h: 0.2 })
    s = removeBox(s, 1)
    expect(s.boxes.map((b) => b.id)).toEqual([2])
    s = undo(s)
    expect(s.boxes.map((b) => b.id)).toEqual([1, 2])
    s = undo(s)
    expect(s.boxes.map((b) => b.id)).toEqual([1])
    s = undo(s)
    expect(s.boxes).toEqual([])
    expect(canUndo(s)).toBe(false)
    expect(undo(s)).toBe(s)
  })
  it('moves and resizes of the same box within 800 ms are ONE step', () => {
    expect(MERGE_MS).toBe(800)
    let s = one()
    s = moveBox(s, 1, 0.01, 0, T0)
    s = moveBox(s, 1, 0.01, 0, T0 + 300)
    s = resizeBox(s, 1, 0.01, 0, T0 + 900)        // 600 ms after the last one
    expect(s.boxes[0]).toMatchObject({ x: 0.22, w: 0.31 })
    expect(s.past).toHaveLength(2)                  // the add, and the three changes as one
    s = undo(s)
    expect(s.boxes[0]).toMatchObject({ x: 0.2, w: 0.3 })
  })
  it('a pause longer than 800 ms, another box, or an add between them starts a new step', () => {
    let s = one()
    s = moveBox(s, 1, 0.01, 0, T0)
    s = moveBox(s, 1, 0.01, 0, T0 + 801)
    expect(s.past).toHaveLength(3)
    s = addBox(s, 'hide', { x: 0.6, y: 0.6, w: 0.2, h: 0.2 })
    s = moveBox(s, 2, 0.01, 0, T0 + 900)
    s = moveBox(s, 1, 0.01, 0, T0 + 950)
    expect(s.past).toHaveLength(6)
    // after an Undo the next move is a step of its own
    s = undo(s)
    s = moveBox(s, 2, 0.01, 0, T0 + 1000)
    expect(s.past).toHaveLength(6)
  })
  it('keeps the last 50 steps', () => {
    expect(PAST_MAX).toBe(50)
    let s = emptyBoxes()
    for (let i = 0; i < 60; i += 1) s = addBox(s, 'highlight', { x: 0, y: 0, w: 0.1, h: 0.1 })
    expect(s.boxes).toHaveLength(60)
    expect(s.past).toHaveLength(50)
    for (let i = 0; i < 50; i += 1) s = undo(s)
    expect(s.boxes).toHaveLength(10)
    expect(canUndo(s)).toBe(false)
  })
})
