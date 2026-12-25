// A widget moved and resized with the arrow keys (boardKeys.js), on the boards the Screener ships.
import { describe, expect, it } from 'vitest'
import { isArrow, nudge, saidOf } from '../boardKeys'
import { COLS, ROWS, freshState, overlaps } from '../boardModel'
import { presetsFor } from '../presets'
import { TYPES } from '../widgetTypes'

const KEYS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']
const W = (id, x, y, w, h, type = 'screenResults') => ({ id, type, x, y, w, h, color: 'A' })
const box = (list, id) => { const w = list.find(q => q.id === id); return [w.x, w.y, w.w, w.h] }
const whole = list => list.every((w, i) => w.x >= 0 && w.y >= 0 && w.x + w.w <= COLS && w.y + w.h <= ROWS && w.w >= (TYPES[w.type]?.minW || 2) && w.h >= (TYPES[w.type]?.minH || 3)
  && list.every((o, j) => i === j || !overlaps(w, o)))

describe('moving', () => {
  it('goes one step into empty space and touches nothing else', () => {
    const two = [W('w-1', 4, 4, 6, 8), W('w-2', 16, 4, 6, 8)]
    expect(KEYS.map(k => box(nudge(two, 'w-1', k, false, TYPES), 'w-1'))).toEqual([[3, 4, 6, 8], [5, 4, 6, 8], [4, 3, 6, 8], [4, 5, 6, 8]])
    expect(box(nudge(two, 'w-1', 'ArrowRight', false, TYPES), 'w-2')).toEqual([16, 4, 6, 8])
  })
  it('changes places with what is in the way', () => {
    const next = nudge([W('w-1', 14, 0, 10, 10), W('w-2', 14, 10, 10, 10), W('w-3', 0, 0, 14, 20)], 'w-1', 'ArrowDown', false, TYPES)
    expect([box(next, 'w-1'), box(next, 'w-2'), box(next, 'w-3')]).toEqual([[14, 10, 10, 10], [14, 0, 10, 10], [0, 0, 14, 20]])
  })
  it('stays when there would be no room for everyone', () => {
    const least = (w, h) => ({ minW: w, minH: h }), types = { me: least(2, 2), a: least(12, 12), c: least(6, 10), d: least(18, 8), b: least(6, 12) }
    const full = [W('w-1', 0, 0, 6, 10, 'me'), W('w-a', 6, 0, 12, 12, 'a'), W('w-c', 0, 10, 6, 10, 'c'), W('w-d', 6, 12, 18, 8, 'd'), W('w-b', 18, 0, 6, 12, 'b')]
    expect(nudge(full, 'w-1', 'ArrowRight', false, types)).toBeNull()
  })
  it('stops at the edge of the board', () => {
    const one = [W('w-1', 0, 0, 24, 20)]
    for (const k of KEYS) expect(nudge(one, 'w-1', k, false, TYPES)).toBeNull()
  })
})

describe('resizing', () => {
  it('right and down make it bigger, left and up smaller', () => {
    const one = [W('w-1', 4, 4, 8, 9)]
    expect(KEYS.map(k => box(nudge(one, 'w-1', k, true, TYPES), 'w-1'))).toEqual([[4, 4, 7, 9], [4, 4, 9, 9], [4, 4, 8, 8], [4, 4, 8, 10]])
  })
  it('a neighbour gives way, and at the edge of the board the other side moves', () => {
    const two = [W('w-1', 0, 0, 12, 20), W('w-2', 12, 0, 12, 20)]
    const left = nudge(two, 'w-1', 'ArrowRight', true, TYPES)
    expect([box(left, 'w-1'), box(left, 'w-2')]).toEqual([[0, 0, 13, 20], [13, 0, 11, 20]])
    const right = nudge(two, 'w-2', 'ArrowRight', true, TYPES)
    expect([box(right, 'w-1'), box(right, 'w-2')]).toEqual([[0, 0, 11, 20], [11, 0, 13, 20]])
    expect(box(nudge(two, 'w-2', 'ArrowLeft', true, TYPES), 'w-2')).toEqual([13, 0, 11, 20]) // still at the edge
  })
  it('never goes under the least size, nor past a neighbour that has it', () => {
    const { minW } = TYPES.screenResults
    expect(nudge([W('w-1', 0, 0, minW, 20)], 'w-1', 'ArrowLeft', true, TYPES)).toBeNull()
    expect(nudge([W('w-1', 0, 0, 24 - minW, 20), W('w-2', 24 - minW, 0, minW, 20)], 'w-1', 'ArrowRight', true, TYPES)).toBeNull()
  })
})

it('on every board that ships, no run of keys loses, stacks or shrinks away a widget', () => {
  for (const tier of [null, 'tablet']) {
    for (const preset of presetsFor(tier)) {
      let list = freshState({ presets: [preset], types: TYPES }).boards[0].widgets
      const ids = list.map(w => w.id).sort()
      let went = 0
      for (let i = 0; i < 160; i += 1) {
        const next = nudge(list, ids[i % ids.length], KEYS[(i * 7 + (i >> 3)) % 4], i % 3 === 0, TYPES)
        if (next) { list = next; went += 1 }
        expect(whole(list)).toBe(true)
        expect(list.map(w => w.id).sort()).toEqual(ids)
      }
      expect(went).toBeGreaterThan(20)
    }
  }
})

it('knows its keys, and says what was done', () => {
  expect(['ArrowUp', 'Enter', 'toString'].map(isArrow)).toEqual([true, false, false])
  expect([saidOf('ArrowUp', false), saidOf('ArrowRight', true)]).toEqual(['moved up', 'is wider'])
})
