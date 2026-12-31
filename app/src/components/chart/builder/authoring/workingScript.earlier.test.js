// (2026-12-30) what the working script was, sent beside it when a message asks for some of it back
import { describe, it, expect } from 'vitest'
import { asksForSomethingBack, earlierVersions, withEarlier, scriptCarrierBlock, currentScriptOf, scriptUndoEntry } from './workingScript'
import { converseBody } from './converseClient'

const js = (source) => ({ role: 'uct', kind: 'script-js', jsScript: { source, name: 'S' } })
const said = (text) => ({ role: 'member', text })
const LIST = [said('build'), js('A'), said('blue'), js('B'), said('wider'), js('C')]

describe('what the working script was', () => {
  it('SB1 the version before the last change and the first one, no text twice', () => {
    expect(earlierVersions(LIST)).toEqual([{ which: 'previous', source: 'B' }, { which: 'first', source: 'A' }])
    expect(earlierVersions(LIST.slice(0, 4))).toEqual([{ which: 'previous', source: 'A' }])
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
    expect(earlierVersions(back)).toEqual([{ which: 'previous', source: 'A' }])
  })
  it('SB4 it rides only with words that ask for something back, and reaches the request', () => {
    const now = currentScriptOf(LIST)
    const sent = (message) => converseBody({ message, state: { working: null, revision: 0 }, gateCtx: { showsScripts: true }, script: withEarlier(now, LIST, message) }).script
    expect(sent('Revert to the previous colours').before.map((b) => b.which)).toEqual(['previous', 'first'])
    expect(sent('make it thicker')).toEqual({ lane: 'js', source: 'C', name: 'S' })
    expect('before' in scriptCarrierBlock(now)).toBe(false)
    expect(withEarlier(null, LIST, 'revert the colours')).toBeNull()
  })
  it('SB5 the words', () => {
    for (const w of ['Revert to the previous colours', 'put the old lengths back', 'I liked the first colours better', 'go back to the original width',
      'like before but wider', 'restore the labels', 'the way it was', 'the earlier one was better']) expect(asksForSomethingBack(w), w).toBe(true)
    for (const w of ['use the previous day high', 'mark the first hour', 'set the stop at the prior week low', 'make it blue', 'change it to 20',
      'show the last 10 earnings', 'use the first 30 minutes', '']) expect(asksForSomethingBack(w), w).toBe(false)
    expect(asksForSomethingBack(null)).toBe(false)
  })
})
