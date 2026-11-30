// M1 (ledger attribution): a step-plan op on a chart the plan CREATES runs later as a deferred follow-up, rebuilt by
// useAgent's landDeferred with the created chart's real ref. The rebuilt op must keep the ORIGINAL op's step tag, so its
// follow-up is a PART of that step (withStepParents) and never a second, top-level step of the same op.
// Shadow ledger over the real panel (the stepplans.json cases P1 / P2 / P6). Mutant: drop the tag in landDeferred → fails.
import { it, expect, vi, afterEach, beforeEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerCatalog } from '../qa/capabilityRegression/testing/registry'
import { replay, hueFamily } from '../qa/capabilityRegression/testing/run'
import { BOARDS } from '../qa/capabilityRegression/testing/harness'
import { mergeChartSettings } from '../../components/chart/chartDefaults'
import { pinClock } from '../qa/capabilityRegression/testing/clock'
import { _setLedgerTestMode } from '../ledger/flag'
import { _resetLedger, ledgerCensus } from '../ledger/ledger'
import data from './baseline/stepplans.json'

pinClock()
vi.mock('../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await registerCatalog()
beforeEach(() => { _resetLedger(); _setLedgerTestMode('shadow') })
afterEach(() => { _setLedgerTestMode(null); vi.restoreAllMocks(); cleanup() })

async function rowOf(prefix, board = null) {
  const c = data.cases.find(x => x.id.startsWith(prefix))
  const steps = c.steps.map(s => (s.plan ? { ...s, say: `«scripted plan ${c.id}»`, model: s.plan } : s))
  const m = await replay({ board: board || c.board, steps, seed: { nlm1: true, nlm1Inplan: false } }, c.id)
  // the plan's own row (a case may go on with an Undo turn): the send row whose steps came from the step plan
  const row = ledgerCensus().rows.find(r => r.entry === 'send' && r.steps.some(s => s.spanSource === 'stepPlan'))
  return { row, ops: c.steps[0].plan.ops.length, m }
}
// P6's board (HALF) with a PRE-EXISTING EMA 21 on NVDA beside the one the plan adds on its new AMD chart: the add-only rail must
// change ONLY the instance this request created (AUDIT finding ii's exemption, by its exact id) and never NVDA's
const NVDA_EMA = { instanceId: 'inst:ma:nvda', defId: 'movingAverage', inputs: { period: 21, maType: 'ema', color: '#2962ff' } }
BOARDS.HALF_NVDA_EMA21 = () => { const [ws, syms, ...rest] = BOARDS.HALF(); return [ws.map(w => (w.id === 'c1' ? { ...w, opts: { ...w.opts, settings: { ...w.opts.settings, indicatorInstances: [NVDA_EMA] } } } : w)), syms, ...rest] }
const instancesOf = (w) => { const st = w?.opts?.settings; return (mergeChartSettings(typeof st === 'string' ? st : JSON.stringify(st || {})).indicatorInstances || []).filter(i => !i.deleted) }

/** Every step-plan op is exactly one top-level step; a deferred copy is that step's part (same action), never its sibling. */
function expectParts(row, nOps) {
  const top = row.steps.filter(s => !s.parent)
  expect(top.length, 'one top-level step per plan op').toBe(nOps)
  expect(top.every(s => s.spanSource === 'stepPlan'), 'no derived top-level step').toBe(true)
  for (const s of row.steps.filter(x => x.parent)) {
    const p = row.steps.find(x => x.id === s.parent)
    expect(p?.spanSource, `${s.id}'s parent is a step-plan step`).toBe('stepPlan')
    expect(s.actions, `${s.id} is a part of the same op`).toEqual(p.actions)
  }
}

it('P1: a create, then tf and an indicator on it — the deferred indicator is a part of its own step', async () => {
  const { row, ops } = await rowOf('P1.')
  expectParts(row, ops)
  expect(row.steps.filter(s => s.parent).map(s => s.actions[0])).toEqual(['indicator.add'])
}, 60000)

it('P2: two creates with an indicator on each — two deferred parts, each under its own step', async () => {
  const { row, ops } = await rowOf('P2.')
  expectParts(row, ops)
  expect(row.steps.filter(s => s.parent).length).toBe(2)
}, 60000)

it(`P6: the deferred style is a part of the style step, and lands — the step is DONE, the new EMA orange, NVDA's EMA untouched`, async () => {
  const { row, ops, m } = await rowOf('P6.', 'HALF_NVDA_EMA21')
  expectParts(row, ops)
  const style = row.steps.find(s => !s.parent && s.actions[0] === 'indicatorStyle.set')
  const part = row.steps.find(s => s.parent === style.id)
  // (#3293's property) the deferred copy is a PART of the style step — attributed to it, never a second top-level step
  expect(part, 'the deferred style is a part of the style step').toBeTruthy()
  // (AUDIT finding ii) the style of the instance THIS request created is no longer refused by the add-only rail: it lands
  expect(part.outcome?.outcome).toBe('done')
  expect(style.outcome?.outcome).toBe('done')
  expect(row.final.outcome).toBe('done')
  const charts = m.board.state.widgets.filter(w => w.type === 'chart')
  const added = charts.filter(w => w.id !== 'c1').flatMap(instancesOf).find(i => i.defId === 'movingAverage' && !String(i.instanceId).startsWith('ovl:'))
  expect(hueFamily(added?.inputs?.color), 'the new AMD EMA 21 is orange').toBe('orange')
  expect(instancesOf(charts.find(w => w.id === 'c1')), "NVDA's pre-existing EMA 21 is unchanged").toEqual([NVDA_EMA])
}, 60000)
