// The pure rules behind the watchlist's Edit order mode (top-tier audit #2).
import { describe, it, expect } from 'vitest'
import { moveId, dropIndex, shiftFor, sameOrder } from './reorderRules'

describe('moveId', () => {
  it('moves an id down and up', () => {
    expect(moveId(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd'])
    expect(moveId(['a', 'b', 'c', 'd'], 3, 1)).toEqual(['a', 'd', 'b', 'c'])
  })
  it('clamps out-of-range targets and returns the same array when nothing moves', () => {
    const ids = ['a', 'b', 'c']
    expect(moveId(ids, 0, 99)).toEqual(['b', 'c', 'a'])
    expect(moveId(ids, 2, -5)).toEqual(['c', 'a', 'b'])
    expect(moveId(ids, 1, 1)).toBe(ids)
    expect(moveId([], 0, 1)).toEqual([])
  })
})

describe('dropIndex', () => {
  // four 40px rows: centres at 20, 60, 100, 140
  const mids = [20, 60, 100, 140]
  it('stays put until the dragged centre crosses a neighbour centre', () => {
    expect(dropIndex(mids, 1, 60)).toBe(1)
    expect(dropIndex(mids, 1, 99)).toBe(1)
    expect(dropIndex(mids, 1, 61)).toBe(1)
  })
  it('lands past every centre crossed, in both directions', () => {
    expect(dropIndex(mids, 1, 101)).toBe(2)
    expect(dropIndex(mids, 1, 500)).toBe(3)
    expect(dropIndex(mids, 2, 59)).toBe(1)
    expect(dropIndex(mids, 2, -100)).toBe(0)
  })
})

describe('shiftFor', () => {
  it('slides the rows between the old and new place one row towards the gap', () => {
    // dragging row 0 to 2: rows 1 and 2 slide up
    expect([0, 1, 2, 3].map((i) => shiftFor(i, 0, 2, 40))).toEqual([0, -40, -40, 0])
    // dragging row 3 to 1: rows 1 and 2 slide down
    expect([0, 1, 2, 3].map((i) => shiftFor(i, 3, 1, 40))).toEqual([0, 40, 40, 0])
    expect([0, 1, 2].map((i) => shiftFor(i, 1, 1, 40))).toEqual([0, 0, 0])
  })
})

describe('sameOrder', () => {
  it('compares orders', () => {
    expect(sameOrder(['a', 'b'], ['a', 'b'])).toBe(true)
    expect(sameOrder(['a', 'b'], ['b', 'a'])).toBe(false)
    expect(sameOrder(['a'], ['a', 'b'])).toBe(false)
  })
})
