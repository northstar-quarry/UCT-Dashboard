/**
 * A list names the rows its next arrow lands on (useNameNextRows.js), for a list whose arrows stop at its ends (Themes, the
 * screener's Results). What is asserted is what a chart's hidden layer reads: doubleBuffer.nextShadowSym.
 *   N1 the row after the selection first; after a step up, the row above it first
 *   N2 at the ends of the list there is no wrap: the first row up names the one below, the last row the one above
 *   N3 a list that is not the one the arrows walk names nothing, and names its rows in the first render after it is
 *   N4 the rows around the selection changed (a re-sort): the new ones are named, the way it was reached kept; a render that
 *      changed nothing publishes nothing
 * Mutation proof: the direction forced to 1 -> N1, N4 red; `mayName` dropped -> N3 red; the naming tied to the selection alone
 * (its deps [sym, index]) -> N3 red; the comparison with what was named last removed -> N4 red.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import useNameNextRows from './useNameNextRows'
import { nextShadowSym } from './doubleBuffer'
import { scanNeighborsFor, subscribeScanNeighbors, __resetScanForTests, __setNeighborFramesForTests } from './neighborFrames'

const LIST = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE']
beforeEach(() => { __resetScanForTests(); __setNeighborFramesForTests(true) })
const mount = (props) => renderHook((p) => useNameNextRows({ order: LIST, ...p }), { initialProps: props })
const at = (sym, order = LIST) => ({ sym, index: order.indexOf(sym), order })

describe('a list names the rows its next arrow lands on', () => {
  it('N1 the row after the selection first; after a step up, the row above it first', () => {
    const { rerender } = mount(at('CCC'))
    expect(scanNeighborsFor('CCC')).toEqual(['DDD', 'BBB', 'EEE', 'AAA'])
    rerender(at('DDD'))
    expect(nextShadowSym('DDD')).toBe('EEE')
    rerender(at('CCC'))
    expect(nextShadowSym('CCC'), 'moving up, the row above is next').toBe('BBB')
  })

  it('N2 no wrap at the ends', () => {
    const { rerender } = mount(at('AAA'))
    expect(scanNeighborsFor('AAA')).toEqual(['BBB', 'CCC'])
    rerender(at('EEE'))
    expect(scanNeighborsFor('EEE')).toEqual(['DDD', 'CCC'])
  })

  it('N3 a list the arrows do not walk names nothing, and names its rows once it is that list', () => {
    let mine = false
    const { rerender } = mount({ ...at('BBB'), mayName: () => mine })
    expect(nextShadowSym('BBB')).toBe(null)
    mine = true
    rerender({ ...at('BBB'), mayName: () => mine })
    expect(nextShadowSym('BBB')).toBe('CCC')
    __resetScanForTests()
    rerender({ ...at('CCC'), mayName: () => mine, on: false })
    expect(nextShadowSym('CCC'), 'a list that names no rows at all').toBe(null)
  })

  it('N4 a re-sort names the new rows, the same way; an idle render publishes nothing', () => {
    let told = 0
    const { rerender } = mount(at('DDD'))
    rerender(at('CCC'))          // up
    const off = subscribeScanNeighbors(() => { told += 1 })
    rerender(at('CCC', [...LIST]))
    expect(told, 'the same rows around it').toBe(0)
    const sorted = ['EEE', 'CCC', 'AAA', 'BBB', 'DDD']
    rerender(at('CCC', sorted))
    expect(told).toBe(1)
    expect(nextShadowSym('CCC'), 'still moving up').toBe('EEE')
    off()
  })
})
