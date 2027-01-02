// (2026-12-30) what the working script was, sent beside it when a message asks for some of it back
import { describe, it, expect } from 'vitest'
import { asksForSomethingBack, earlierAsks, earlierVersions, EARLIER_LIMITS, withEarlier, scriptCarrierBlock, currentScriptOf, scriptUndoEntry } from './workingScript'
import { converseBody } from './converseClient'

const js = (source) => ({ role: 'uct', kind: 'script-js', jsScript: { source, name: 'S' } })
const said = (text) => ({ role: 'member', text })
const LIST = [said('build'), js('A'), said('blue'), js('B'), said('wider'), js('C')]

describe('what the working script was', () => {
  it('SB1 the version before the last change and the first one, no text twice', () => {
    expect(earlierVersions(LIST)).toEqual([{ which: 'previous', source: 'B', asked: 'blue' }, { which: 'first', source: 'A', asked: 'build' }])
    expect(earlierVersions(LIST.slice(0, 4))).toEqual([{ which: 'previous', source: 'A', asked: 'build' }])
    expect(earlierVersions([js('A'), js('A')])).toEqual([])
    expect(earlierVersions(LIST.slice(0, 2))).toEqual([])
  })
  it('SB2 never past a formula built since, nor from the other lane', () => {
    expect(earlierVersions([js('A'), { role: 'uct', kind: 'created' }, js('B')])).toEqual([])
    expect(earlierVersions([{ role: 'uct', kind: 'script', script: { pine: 'P', name: 'S' } }, js('B')])).toEqual([])
  })
  it('SB3 after an undo, the version before the one gone back to', () => {
    const back = [...LIST, scriptUndoEntry(LIST)]
    expect(currentScriptOf(back).source).toBe('B')
    expect(earlierVersions(back)).toEqual([{ which: 'previous', source: 'A', asked: 'build' }])
  })
  it('SB4 it rides only with words that ask for something back, and reaches the request', () => {
    const now = currentScriptOf(LIST)
    const sent = (message) => converseBody({ message, state: { working: null, revision: 0 }, gateCtx: { showsScripts: true }, script: withEarlier(now, LIST, message) }).script
    expect(sent('Revert to the previous colours').before.map((b) => b.which)).toEqual(['previous', 'first'])
    expect(sent('make it thicker')).toEqual({ lane: 'js', source: 'C', name: 'S' })
    expect('before' in scriptCarrierBlock(now)).toBe(false)
    expect(withEarlier(null, LIST, 'revert the colours')).toBeNull()
  })
  // (2027-01-01) a conversation longer than the recent turns
  const LONG = [said('build it'), js('A'), said('add a label'), js('B'), said('no label'), js('C'), said('wider'), js('D'), said('blue'), js('E')]
  it('⭐ SB6 every version in between goes too, with the words it answered', () => {
    expect(earlierVersions(LONG).map((b) => [b.which, b.source, b.asked])).toEqual([
      ['previous', 'D', 'wider'], ['between', 'C', 'no label'], ['between', 'B', 'add a label'], ['first', 'A', 'build it']])
  })
  it('SB7 bounded: the newest versions and the first one are kept', () => {
    const many = Array.from({ length: 14 }, (_, i) => [said(`ask ${i}`), js(`S${i}`)]).flat()
    const had = earlierVersions(many)
    expect(had).toHaveLength(EARLIER_LIMITS.versions)
    expect([had[0].source, had[had.length - 1].source]).toEqual(['S12', 'S0'])
    const big = (c) => js(c.repeat(20000))
    expect(earlierVersions([big('a'), big('b'), big('c'), big('d'), js('now')]).map((b) => b.source[0])).toEqual(['d', 'c', 'a'])
  })
  it('⭐ SB8 what was asked before the recent turns rides with every follow-up', () => {
    const now = currentScriptOf(LONG)
    const sent = (list, message) => converseBody({ message, state: { working: null, revision: 0 }, gateCtx: { showsScripts: true }, script: withEarlier(now, list, message) }).script
    expect(earlierAsks(LONG)).toEqual(['build it', 'add a label'])
    expect(sent(LONG, 'make it thicker')).toEqual({ lane: 'js', source: 'E', name: 'S', asked: ['build it', 'add a label'] })
    expect(earlierAsks([said('another one'), js('Z'), { role: 'uct', kind: 'new-indicator' }, ...LONG])).toEqual(['build it', 'add a label'])
    expect(earlierAsks([])).toEqual([])
  })
  it('SB5 the words', () => {
    for (const w of ['Revert to the previous colours', 'put the old lengths back', 'I liked the first colours better', 'go back to the original width',
      'like before but wider', 'restore the labels', 'the way it was', 'the earlier one was better']) expect(asksForSomethingBack(w), w).toBe(true)
    for (const w of ['use the previous day high', 'mark the first hour', 'set the stop at the prior week low', 'make it blue', 'change it to 20',
      'show the last 10 earnings', 'use the first 30 minutes', '']) expect(asksForSomethingBack(w), w).toBe(false)
    expect(asksForSomethingBack(null)).toBe(false)
  })
})
