// M1 PR4 · V6 (AUDIT 11-29, the shadow diagnosis §4): `noLanding` is a CENSUS fact, not a ledger fact. verify() hands the
// ledger its own closed verification shape (PR1's V_KEYS, not widened), so a "claimed done, nothing landed" step no longer
// costs an annotateDropped; the census still COUNTS it (mismatch.noLanding) and _lastVerify still SHOWS it; the stored row
// still says the step is not in place (inPlace:false → verify.mismatch).
import { it, expect, beforeEach, afterEach } from 'vitest'
import { _setLedgerTestMode } from './flag'
import { ledgerFor, ledgerCensus, _resetLedger, registerVerifier } from './ledger'
import { VERIFIER, _lastVerify, _resetVerify, forLedger, verifyCensus, templateOf } from './verify'

beforeEach(() => { _resetLedger(); _resetVerify(); registerVerifier(VERIFIER); _setLedgerTestMode('shadow') })
afterEach(() => { registerVerifier(VERIFIER); _setLedgerTestMode(null); _resetLedger(); _resetVerify() })

function claimedDoneNothingLanded() {
  const L = ledgerFor(null)
  L.open('send', 'make it weekly')
  const [s1] = L.seed([{ kind: 'write', span: { start: 0, end: 14 }, spanSource: 'whole' }])
  L.enter(s1)
  L.onRecord({ outcomeData: { kind: 'applied' } })
  L.enter(null)
  L.verify({ charts: { list: () => [], read: () => null } })
  L.close()
  return ledgerCensus().rows.filter(r => r.entry === 'send').at(-1)
}

it('forLedger drops only noLanding (and returns anything else as it is)', () => {
  expect(forLedger({ step: 's1', checked: true, inPlace: false, onTarget: true, saved: 'yes', noLanding: true }))
    .toEqual({ step: 's1', checked: true, inPlace: false, onTarget: true, saved: 'yes' })
  const v = { step: 's2', checked: true, inPlace: true, onTarget: true, saved: 'yes', supersededBy: 's3' }
  expect(forLedger(v)).toBe(v)
  expect(forLedger(null)).toBe(null)
})

it('a claimed-done step with nothing landed: counted and visible in the census, stored as not in place, nothing dropped', () => {
  const dropped0 = ledgerCensus().annotateDropped
  const before = verifyCensus().mismatch.noLanding
  const row = claimedDoneNothingLanded()
  // the census keeps it, by name
  expect(verifyCensus().mismatch.noLanding - before).toBe(1)
  expect(_lastVerify().vs).toEqual([{ step: 's1', checked: true, inPlace: false, onTarget: true, saved: 'yes', noLanding: true }])
  // the ledger row: PR1's own shape, still a mismatch, and NO annotateDropped for it
  expect(row.steps[0].verify).toEqual({ checked: true, inPlace: false, onTarget: true, saved: 'yes' })
  expect(templateOf({ step: 's1', ...row.steps[0].verify })).toBe('verify.mismatch')
  expect(ledgerCensus().annotateDropped - dropped0).toBe(0)
})
