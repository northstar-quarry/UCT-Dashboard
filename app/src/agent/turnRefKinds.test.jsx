// PLAN REPAIR a3k (12-07): the turn request carries, for every short ref it publishes, the TARGET KINDS that accept it
// (`refTargets`: each offered action's target adapter whose list(host) holds that ref — exactly what the executor's
// collectTargets resolves), BESIDE the context — never inside it, so nothing the model reads changes. The server's plan
// validator reads it (turn.plan_faults, under UCT_AGENT_PLAN_REPAIR). ⛔ blind review F1 (#4152): an action's manifest target is
// its ADAPTER's kind, not the kind of the ref it is given (multiChart.cell's gridCell takes a chart's ref) — so the browser says
// which adapters accept each ref, never which provider minted it. Real Agent panel; the model is the harness sentinel.
import { describe } from 'vitest'
import { refTargetsOf } from './executor'
import { it, expect, vi, afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, FOUR } from './testing/panelHarness'
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()
afterEach(() => { vi.restoreAllMocks(); cleanup(); document.body.innerHTML = '' })

const refsIn = (v, out = new Set()) => {
  if (Array.isArray(v)) v.forEach(x => refsIn(x, out))
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (k === 'ref' && typeof x === 'string') out.add(x); else refsIn(x, out) }
  return out
}

it('every ref the context publishes is in refTargets, with the offered target kinds that accept it; the context carries none of it', async () => {
  const p = setupPanel()
  const m = p.mount(...FOUR())
  await m.say('add rsi to the spy chart and make the qqq chart look like the nvda one, then tell me what changed')
  const b = p.lastTurnBody()
  expect(b && typeof b.refTargets).toBe('object')
  const refs = refsIn(b.context)
  expect(refs.size).toBeGreaterThan(4)
  for (const r of refs) expect(Array.isArray(b.refTargets[r]), r).toBe(true)
  expect(Object.keys(b.refTargets).every(r => refs.has(r))).toBe(true)
  const offered = new Set((b.capabilities || []).map(c => c.target).filter(Boolean))
  for (const r of refs) for (const k of b.refTargets[r]) expect(offered.has(k), `${r}:${k}`).toBe(true)
  // a chart table's ref is accepted by the chart adapter; an indicator-edit table's by indicatorEdits — and never the other way
  for (const c of b.context.charts || []) { if (offered.has('chart')) expect(b.refTargets[c.ref]).toContain('chart'); expect(b.refTargets[c.ref]).not.toContain('indicatorEdits') }
  for (const e of b.context.indicatorEdits || []) { if (offered.has('indicatorEdits')) expect(b.refTargets[e.ref]).toContain('indicatorEdits'); expect(b.refTargets[e.ref]).not.toContain('chart') }
  // every OFFERED adapter is asked, not a fixed few: the agent entry's ref is accepted by its own adapter ('about') when offered
  if (offered.has('about')) for (const r of refsIn(b.context.agent)) expect(b.refTargets[r]).toContain('about')
  expect(JSON.stringify(b.context)).not.toMatch(/refTargets|refKinds/)
  expect('refKinds' in b).toBe(false)
}, 60000)

describe('refTargetsOf: the accepting adapters, from each adapter\'s own list', () => {
  const kinds = {
    chart: { list: () => [{ ref: 'w1' }, { ref: 'w2' }] },
    gridCell: { list: () => [{ ref: 'w1' }] },                         // a grid cell's target IS a chart's ref (multiChart.cell)
    indicatorEdits: { list: () => [{ ref: 'ixe:w1' }] },
  }
  const refMap = { c1: { kind: 'chart', ref: 'w1' }, c2: { kind: 'chart', ref: 'w2' }, i1: { kind: 'indicatorEdits', ref: 'ixe:w1' }, k1: { kind: 'calendar', ref: 'cal' } }
  it('each ref: every offered adapter that lists it, in the order given; none → []', () => {
    expect(refTargetsOf(refMap, ['chart', 'gridCell', 'indicatorEdits'], {}, (k) => kinds[k])).toEqual({
      c1: ['chart', 'gridCell'], c2: ['chart'], i1: ['indicatorEdits'], k1: [] })
  })
  it('only the OFFERED kinds count; an unknown kind name is skipped', () => {
    expect(refTargetsOf(refMap, ['gridCell', 'nope'], {}, (k) => kinds[k] || null)).toEqual({ c1: ['gridCell'], c2: [], i1: [], k1: [] })
  })
  it('an adapter whose list cannot be read → no map at all (null): the server then judges no kind', () => {
    const broken = { ...kinds, gridCell: { list: () => { throw new Error('x') } } }
    expect(refTargetsOf(refMap, ['chart', 'gridCell'], {}, (k) => broken[k])).toBeNull()
  })
})
