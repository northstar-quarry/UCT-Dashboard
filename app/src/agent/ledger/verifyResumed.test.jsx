// M1 PR4 · V1 (AUDIT 11-29; the shadow diagnosis cause A + the 29 unattributed landings). An approval row's commit carries the
// PROPOSING row's op tags; the ledger maps that (row.resumes, ledger.js noteResume) and records the work on the step it puts an
// unclaimed event on (its own rule, defaultStep). The re-read asks the LEDGER for that step (one authority) and judges the
// landing there — only in a row that resumes another. Elsewhere an unclaimed landing stays unattributed.
import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import { registerCatalog } from '../qa/capabilityRegression/testing/registry'
import { _setLedgerTestMode } from './flag'
import { ledgerFor, ledgerCensus, _resetLedger, registerVerifier } from './ledger'
import { VERIFIER, _lastVerify, _resetVerify, verifyCensus } from './verify'

vi.mock('../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await registerCatalog()
beforeEach(() => { _resetLedger(); _resetVerify(); registerVerifier(VERIFIER); _setLedgerTestMode('shadow') })
afterEach(() => { registerVerifier(VERIFIER); _setLedgerTestMode(null); _resetLedger(); _resetVerify() })

const charts = { c1: { symbol: 'AMD', tf: 'W' }, c2: { symbol: 'NVDA', tf: 'M' } }
const host = {
  charts: { list: () => Object.keys(charts).map(ref => ({ ref, ...charts[ref] })), read: (ref) => (charts[ref] ? { ref, ...charts[ref], stored: {} } : null) },
  widgets: { configOf: (ref) => (charts[ref] ? { color: 'N', ...charts[ref] } : null) },
}
const before = (ref, tf) => ({ ref, ...charts[ref], tf, stored: {} })

/** A card proposed in one row, applied in the next ("do it"); a follow-up part of the applied step lands on c2. */
function approvalRow({ resume = true } = {}) {
  const L = ledgerFor(null)
  const op = { action: 'chart.setTimeframe', target: 'c1', args: { timeframe: 'W' } }
  if (resume) {
    L.open('send', 'make it weekly')
    L.tag([op], null)
    L.onRecord({ outcomeData: { kind: 'proposed' } })
    L.close()
  }
  L.open('send', 'do it')
  if (resume) L.onPath('approved', [op])
  L.onRecord({ outcomeData: { kind: 'applied' }, telemetry: { path: 'approved' } })        // the ledger's own attribution
  const hooks = L.commitHooks()
  hooks.onPlan(host, { plans: [{ kind: 'chart', ref: 'c1' }] })
  hooks.onLanded({ kind: 'chart', ref: 'c1', ops: [op], before: before('c1', 'D'), patch: { tf: 'W' } })
  // a follow-up of the applied step: its own part, entered, its own landing
  const [s2] = L.seed([{ kind: 'write', span: null, spanSource: 'derived', parent: 's1', actions: ['chart.setTimeframe'] }])
  L.enter(s2)
  const op2 = { action: 'chart.setTimeframe', target: 'c2', args: { timeframe: 'M' } }
  const h2 = L.commitHooks()
  h2.onPlan(host, { plans: [{ kind: 'chart', ref: 'c2' }] })
  h2.onLanded({ kind: 'chart', ref: 'c2', ops: [op2], before: before('c2', 'D'), patch: { tf: 'M' } })
  L.onRecord({ outcomeData: { kind: 'applied' } })
  L.enter(null)
  const u0 = verifyCensus().unattributedLandings
  L.verify(host)
  const row = L.close()
  return { row: row || ledgerCensus().rows.at(-1), unattributed: verifyCensus().unattributedLandings - u0, vs: _lastVerify().vs }
}

it('an approval row: the resumed commit is judged on the step the ledger recorded it on — verified, not "nothing landed"', () => {
  const { row, unattributed, vs } = approvalRow()
  expect(row.resumes?.row, 'the ledger mapped the resume').toBeTruthy()
  const s1 = vs.find(v => v.step === 's1')
  expect(s1).toMatchObject({ checked: true, inPlace: true, onTarget: true })
  expect(s1.noLanding).toBeUndefined()
  expect(unattributed).toBe(0)
})

it('CONTROL: a row that resumes nothing keeps an unclaimed landing unattributed (V1 is the resume mapping, nothing wider)', () => {
  const { row, unattributed, vs } = approvalRow({ resume: false })
  expect(row.resumes).toBeUndefined()
  expect(unattributed).toBe(1)
  expect(vs.find(v => v.step === 's1')?.noLanding ?? false).toBe(false)     // s1 has a part: V3 judges it (not "nothing landed")
})

it('the probe leaves nothing on the row: no action, no step added', () => {
  const { row } = approvalRow()
  expect(row.steps.map(s => s.id)).toEqual(['s1', 's2'])
  expect(row.steps[0].actions).toEqual([])
})
