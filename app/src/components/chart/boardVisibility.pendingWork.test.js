// (2026-12-02, rig 46981299642 owner@3) a layer's OTHER pending work (StockChart: a split hidden pass still applying) is
// registered with addPendingCurrent and run by the press's freshener (flushCurrentNow):
//   P1 registered: pending; flushCurrentNow runs it and counts it; its removal leaves nothing pending
//   P2 an entry an EARLIER entry took away in the same flush is not run (a split a newer pass cancelled)
//   P3 no layer, or no function: nothing registered, the removal is a no-op
import { describe, it, expect } from 'vitest'
import { addPendingCurrent, createBoardVisibility, flushCurrentNow, hasPendingCurrent } from './boardVisibility'

describe('a layer pending work', () => {
  it('P1 registered, flushed, removed', () => {
    const vis = createBoardVisibility({ layer: true, current: true })
    const ran = []
    const off = addPendingCurrent(vis, () => { ran.push('a'); off() })
    expect(hasPendingCurrent(vis)).toBe(true)
    expect(flushCurrentNow(vis)).toBe(1)
    expect(ran).toEqual(['a'])
    expect(hasPendingCurrent(vis)).toBe(false)
  })

  it('P2 an entry taken away by an earlier one in the same flush is not run', () => {
    const vis = createBoardVisibility({ layer: true, current: true })
    const ran = []
    let offB = () => {}
    const offA = addPendingCurrent(vis, () => { ran.push('a'); offA(); offB() })
    offB = addPendingCurrent(vis, () => { ran.push('b'); offB() })
    expect(flushCurrentNow(vis)).toBe(1)
    expect(ran).toEqual(['a'])
    expect(hasPendingCurrent(vis)).toBe(false)
  })

  it('P3 no layer or no function: nothing registered', () => {
    const vis = createBoardVisibility({ layer: true, current: true })
    expect(() => addPendingCurrent(null, () => {})()).not.toThrow()
    addPendingCurrent(vis, null)()
    expect(hasPendingCurrent(vis)).toBe(false)
  })
})
