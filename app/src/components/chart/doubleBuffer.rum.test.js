// (2026-12-02) Every decision of the double buffer is counted for every member (lib/interactionSpeed.js `buf`):
// doubleBuffer.noteDecision tells the page's interaction instrument the press kind and the outcome, never the symbol.
// Driven through the REAL instrument, read from what it would send (its snapshot), not from the call site.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { noteDecision, doubleBufferStats, __resetDoubleBufferStatsForTests } from './doubleBuffer'
import { INTERACTION_GLOBAL, RUM_BUFFER, RUM_TYPES, createInteractionSpeed } from '../../lib/interactionSpeed'

const rows = (snap) => Object.fromEntries((snap?.buf || []).map(([t, o, n]) => [`${RUM_TYPES[t]}:${RUM_BUFFER[o]}`, n]))

describe('the double buffer tells the interaction instrument each decision', () => {
  let inst
  beforeEach(() => {
    __resetDoubleBufferStatsForTests()
    const win = { location: { origin: 'https://x' }, setTimeout: () => 1, clearTimeout: () => {}, requestIdleCallback: () => 1 }
    inst = createInteractionSpeed({ win, doc: { addEventListener: () => {}, removeEventListener: () => {}, querySelector: () => null }, perf: { now: () => 1000 } })
    window[INTERACTION_GLOBAL] = { buffer: inst.buffer, flip: inst.flip, peek: inst.peek }
  })
  afterEach(() => { delete window[INTERACTION_GLOBAL] })

  it('a flip and each refusal reach the report under the press that made them; the symbol never does', () => {
    inst.flip(0, 990, 3)                                   // a list key's switch (a form event kind: no mark, the type only)
    noteDecision({ flip: true, why: 'flip' }, 'NVDA', { press: 'sym' })
    noteDecision({ flip: false, why: 'stale' }, 'NVDA', { press: 'sym' })
    noteDecision({ flip: false, why: 'shadow-other-row' }, 'TSLA')          // no press named: a symbol press
    noteDecision({ flip: true, why: 'flip' }, 'NVDA@15', { press: 'tf' })
    noteDecision({ flip: false, why: 'view-short' }, 'NVDA@5-ext', { press: 'ext', view: { tf: '5' } })
    const snap = inst.peek()
    expect(rows(snap)).toEqual({ 'flip-key:flip': 1, 'flip-key:stale': 1, 'flip-key:shadow-other-row': 1, 'tf:flip': 1, 'other:view-short': 1 })
    expect(JSON.stringify(snap)).not.toMatch(/NVDA|TSLA/)
    // the page's own counters are unchanged by it
    expect(doubleBufferStats().flips).toBe(2)
    expect(doubleBufferStats().switches).toBe(3)
  })

  it('no instrument on the page, or one that throws: the decision is still counted on the page, nothing is thrown', () => {
    delete window[INTERACTION_GLOBAL]
    expect(() => noteDecision({ flip: true, why: 'flip' }, 'NVDA')).not.toThrow()
    window[INTERACTION_GLOBAL] = { buffer: vi.fn(() => { throw new Error('x') }) }
    expect(() => noteDecision({ flip: false, why: 'stale' }, 'NVDA')).not.toThrow()
    expect(window[INTERACTION_GLOBAL].buffer).toHaveBeenCalledWith('sym', 'stale')
    window[INTERACTION_GLOBAL] = {}                         // an older instrument, without the door
    expect(() => noteDecision({ flip: false, why: 'stale' }, 'NVDA')).not.toThrow()
    expect(doubleBufferStats().flips).toBe(1)
    expect(doubleBufferStats().switches).toBe(2)
  })
})
