// M1 PR3 follow-up (2a, AUDIT 11-29): a DEFERRED DROP inside an NLM-1 step plan. The deferred pre-check drops one step ("I'll
// do the rest, but not this part") and that dropped part becomes its own refused step (accountingRun.droppedStep). The plan's
// other steps keep their attribution: their evidence ('applied' …) lands on THEIR step-plan steps, never on the dropped
// step — so none of them reads "I didn't act on it". (The bug: droppedStepDone's enter(null) also cleared the ledger's
// `executing` set; the fix re-establishes it with L().onPath(path, opsIn) right after.)
// The shape is the P8 case of nlm1/baseline/stepplans.json, through the same production path (replay, the real panel).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerCatalog } from '../qa/capabilityRegression/testing/registry'
import { replay } from '../qa/capabilityRegression/testing/run'
import { pinClock } from '../qa/capabilityRegression/testing/clock'
import data from '../nlm1/baseline/stepplans.json'
import { ledgerCensus, _resetLedger } from './ledger.js'
import { accountingSide, _clearAccountingSide } from './accountingRun.js'
import { _setLedgerTestMode } from './flag.js'

pinClock()
vi.mock('../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await registerCatalog()
afterEach(() => { vi.restoreAllMocks(); cleanup(); _setLedgerTestMode(null) })

const P8 = data.cases.find(c => c.id === 'P8.failed-step-mid-plan-partial-said')

describe('a deferred drop inside a step plan keeps the plan steps\' attribution (P8 shape)', () => {
  it('every step-plan step that ran reads its own outcome; the dropped step reads its own refusal; none reads "not acted on"', async () => {
    expect(P8).toBeTruthy()
    _resetLedger(); _clearAccountingSide()
    _setLedgerTestMode('shadow')                       // PR1's own seam (shadow is accepted): the ledger records, nothing shown
    const steps = P8.steps.map(s => ({ ...s, say: `«scripted plan ${P8.id}»`, model: s.plan }))
    await replay({ board: P8.board, steps, seed: { nlm1: true, nlm1Inplan: false } }, P8.id)
    const row = ledgerCensus().rows.find(r => r.steps.some(s => s.spanSource === 'stepPlan'))
    expect(row, 'the step-plan row').toBeTruthy()
    const plan = row.steps.filter(s => s.spanSource === 'stepPlan')
    const dropped = row.steps.filter(s => s.spanSource === 'derived' && (s.outcome?.kinds || []).includes('partial'))
    // the dropped part: its own refusal, and nothing of the plan's evidence on it
    expect(dropped).toHaveLength(1)
    expect(dropped[0].outcome).toMatchObject({ outcome: 'refused' })
    expect(dropped[0].outcome.kinds).not.toContain('applied')
    // the plan's three steps, each its own outcome: the symbol switch ran (applied), the study is the dropped part (its
    // refusal), the step on that study could not run (refused/dependency) — none "not acted on"
    expect(plan.map(s => [s.actions[0], s.outcome?.outcome, s.outcome?.cause])).toEqual([
      ['chart.setSymbol', 'done', 'applied'], ['indicator.add', 'refused', 'rail'], ['indicatorStyle.set', 'refused', 'dependency']])
    // the dropped part and the follow-up are PARTS of their own plan steps
    expect(dropped[0].parent).toBe(plan[1].id)
    // the accounting says each of the three once: done, the dropped part's refusal, the dependency — no "not acted on"
    const tpl = accountingSide(row.id)?.view?.templates || []
    expect(tpl).toEqual(['done', 'refused', 'refused-dependency'])
  }, 60000)
})
