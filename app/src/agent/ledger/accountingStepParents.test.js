// M1 PR3 follow-up (2a, AUDIT condition): withStepParents is evaluated at the H12 call site on EVERY run, the ledger flag
// off included. With the ledger off it returns the SAME array it was given (identity, not a copy), it never throws on
// garbage, and on any throw inside it returns `seeds` unchanged.
import { describe, it, expect, afterEach } from 'vitest'
import { withStepParents } from './accountingRun.js'
import { ledgerFor, _resetLedger } from './ledger.js'
import { _setLedgerTestMode } from './flag.js'
import { turnStart, turnEnd, currentTurnId, _resetTurns } from '../trace'

afterEach(() => { _setLedgerTestMode(null); _resetLedger(); turnEnd(); _resetTurns() })

describe('withStepParents', () => {
  it('ledger OFF: returns the very array it was given (same reference), whatever the owner and ops', () => {
    _setLedgerTestMode(null)
    const seeds = [{ kind: 'write', span: null, spanSource: 'derived', actions: ['chart.setSymbol'] }]
    const ops = [{ action: 'chart.setSymbol', target: 'c', args: { symbol: 'AMD' } }]
    expect(withStepParents({}, ops, seeds)).toBe(seeds)
    expect(withStepParents(null, ops, seeds)).toBe(seeds)
    expect(withStepParents(undefined, undefined, seeds)).toBe(seeds)
    expect(seeds).toEqual([{ kind: 'write', span: null, spanSource: 'derived', actions: ['chart.setSymbol'] }])   // not mutated
  })
  it('never throws on garbage: a null owner, a non-array, undefined ops — the input comes back as it was', () => {
    _setLedgerTestMode(null)
    for (const bad of [null, undefined, 'seeds', 42, { length: 1 }, NaN]) {
      expect(() => withStepParents(null, undefined, bad)).not.toThrow()
      expect(Object.is(withStepParents(null, undefined, bad), bad)).toBe(true)
    }
    expect(() => withStepParents({}, 'not-an-array', [])).not.toThrow()
  })
  it('a throw inside (a row open) returns `seeds` unchanged', () => {
    _setLedgerTestMode('shadow')
    turnStart('send')
    ledgerFor(currentTurnId()).open('send', 'x')
    class Exploding extends Array { map() { throw new Error('boom') } }
    const seeds = Exploding.from([{ kind: 'write' }])
    expect(() => withStepParents(undefined, [{ action: 'a' }], seeds)).not.toThrow()
    expect(withStepParents(undefined, [{ action: 'a' }], seeds)).toBe(seeds)
    ledgerFor(currentTurnId()).close()
  })
})
