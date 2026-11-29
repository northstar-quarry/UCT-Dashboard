// M1 PR4 · AUDIT 11-29 review (1) OBSERVE-ONLY: commitPlan hands the verifier the plan's snapshot and patch BY REFERENCE.
// Deep-frozen before the commit, a verifier write would throw (ES modules are strict) — so the verification can only be complete
// if none is attempted.
import { it, expect, beforeEach, afterEach } from 'vitest'
import { registerBuiltins } from '../builtins'
import { makeBoard } from '../__fixtures__/board'
import { planOps, collectTargets } from '../executor'
import { commitPlan } from '../runtime'
import { _setLedgerTestMode } from './flag'
import { ledgerFor, ledgerCensus, _resetLedger, registerVerifier } from './ledger'
import { VERIFIER, _lastVerify, _resetVerify } from './verify'

registerBuiltins()
beforeEach(() => { _resetLedger(); _resetVerify(); registerVerifier(VERIFIER); _setLedgerTestMode('shadow') })
afterEach(() => { registerVerifier(VERIFIER); _setLedgerTestMode(null); _resetLedger(); _resetVerify() })

function deepFreeze(o, seen = new Set()) {
  if (!o || typeof o !== 'object' || seen.has(o)) return o
  seen.add(o)
  for (const k of Reflect.ownKeys(o)) deepFreeze(o[k], seen)
  return Object.freeze(o)
}
const board = () => {
  const b = makeBoard([{ id: 'c1', type: 'chart', x: 0, y: 0, w: 12, h: 20, color: 'N', opts: {} }, { id: 'c2', type: 'chart', x: 12, y: 0, w: 12, h: 20, color: 'N', opts: {} }], { 'N:c1': 'NVDA', 'N:c2': 'AMD' })
  return b.host
}
const A = { name: 'panel A' }
const B = { name: 'panel B' }

it('(1) observe-only: a deep-frozen snapshot / patch / ops through the real commitPlan — the verifier writes nothing, and verifies', async () => {
  const host = board()
  const la = ledgerFor(null, A)
  la.open('send', 'weekly')
  const [s1] = la.seed([{ kind: 'write', span: { start: 0, end: 6 }, spanSource: 'whole' }])
  const ops = la.tag([{ action: 'chart.setTimeframe', target: 'c1', args: { timeframe: 'W' } }], s1)
  la.enter(s1)
  const plan = planOps(collectTargets(host, ['chart']), ops)
  expect(plan.ok).toBe(true)
  for (const p of plan.plans) { deepFreeze(p.snap); deepFreeze(p.patch); for (const it0 of p.items || []) deepFreeze(it0.op) }
  const hooks = la.commitHooks()
  expect(Object.isFrozen(plan.plans[0].snap) && Object.isFrozen(plan.plans[0].patch)).toBe(true)
  // CONTROL: a write to the frozen patch / snapshot really throws here (strict mode) — so a passing run means none was tried
  expect(() => { plan.plans[0].patch.tf = 'M' }).toThrow(TypeError)
  expect(() => { plan.plans[0].snap.tf = 'M' }).toThrow(TypeError)
  // the verifier's own hooks, called DIRECTLY with the frozen objects (no runtime try/catch in between): no throw
  expect(() => hooks.onPlan(host, plan)).not.toThrow()
  _resetVerify()
  const res = await commitPlan(host, plan, { env: {}, ctx: null, ...la.commitHooks() })
  expect(res.ok).toBe(true)
  la.onRecord({ outcomeData: { kind: 'applied' } })
  expect(la.verify(host)).toBe(null)
  // complete: one landing re-read, verified — a swallowed throw in onPlan/onLanded would have left no landing (noLanding)
  expect(_lastVerify().landings).toEqual([{ kind: 'chart', checked: true, aspects: ['timeframe'], strays: 0 }])
  expect(_lastVerify().vs).toEqual([{ step: s1, checked: true, inPlace: true, onTarget: true, saved: 'yes' }])
  la.close()
  // and the plan is exactly as frozen
  expect(plan.plans[0].patch).toEqual({ tf: 'W' })
})

