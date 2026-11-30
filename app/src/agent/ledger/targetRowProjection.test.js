// M1 PR2a — the step checker's TargetRef carries reader-only structure (antecedent / set / claimedBy, and a quote it leaves
// null) that the row never stores (content-free: kind, ref, method). checkTargets projects exactly those off before annotate,
// so annotateDropped counts garbage only (the 11-30 shadow census of the merged PR2a head: 412 of its 431 drops were these
// fields). A quote that is NOT null, or any other extra key, still reaches the cleaner and is counted.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { ledgerFor, ledgerCensus, _resetLedger, registerTargets } from './ledger'
import { _setLedgerTestMode } from './flag'
import { schemaProblems } from './validate'

const L = () => ledgerFor(null)
let prev = null
beforeEach(() => { _resetLedger(); _setLedgerTestMode('shadow') })
afterEach(() => { registerTargets(prev); _setLedgerTestMode(null); _resetLedger() })

function check(targets) {
  L().open('send', 'x'); L().onRecord({ outcomeData: { kind: 'applied' } })
  registerTargets({ check: () => ({ targets: [['s1', targets]], hits: {}, judged: true, verdict: null }) })
  const d0 = ledgerCensus().annotateDropped
  L().checkTargets([{ op: 'x' }], { path: 'model' })
  const dropped = ledgerCensus().annotateDropped - d0
  const r = L().close()
  return { dropped, stored: r.steps[0].targets, r }
}

describe('checkTargets: reader-only TargetRef fields never reach the row and are not counted as dropped', () => {
  it("the reader's own shapes (quote null, antecedent, set, claimedBy): stored as kind/ref/method, 0 dropped", () => {
    const { dropped, stored, r } = check([
      { kind: 'chart', ref: 'w0', quote: null, method: 'named' },
      { kind: 'chart', ref: 'w1', quote: null, method: 'pronoun', antecedent: { step: 's1' } },
      { kind: 'chart', ref: 'w2', quote: null, method: 'set', set: { members: ['w2', 'w3'], excluded: [] }, claimedBy: 'reader' },
    ])
    expect(dropped).toBe(0)
    expect(stored).toEqual([{ kind: 'chart', ref: 'w0', method: 'named' }, { kind: 'chart', ref: 'w1', method: 'pronoun' }, { kind: 'chart', ref: 'w2', method: 'set' }])
    expect(schemaProblems(r)).toEqual([])
  })
  it('a quote that is not null, or an unknown key: still dropped AND counted (the anomaly signal is kept)', () => {
    const { dropped, stored } = check([
      { kind: 'chart', ref: 'w0', quote: 'NVDA 182.40', method: 'named' },
      { kind: 'chart', ref: 'w1', quote: null, method: 'named', note: 'x' },
      { kind: 'nope', ref: 'w2', quote: null, method: 'named' },
    ])
    expect(dropped).toBe(3)
    expect(stored).toEqual([{ kind: 'chart', ref: 'w0', method: 'named' }, { kind: 'chart', ref: 'w1', method: 'named' }])
    expect(JSON.stringify(stored)).not.toMatch(/NVDA|182/)
  })
})
