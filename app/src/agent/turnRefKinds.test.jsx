// PLAN REPAIR a3k (12-07): the turn request carries the KIND of every short ref it publishes (`refKinds`, from the browser's own
// refMap), BESIDE the context — never inside it, so nothing the model reads changes. The server's plan validator reads it
// (turn.plan_faults, under UCT_AGENT_PLAN_REPAIR). Real Agent panel; the model is the harness sentinel; fixture tickers only.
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

it('every ref the context publishes has its kind in refKinds, and the context itself carries no kinds', async () => {
  const p = setupPanel()
  const m = p.mount(...FOUR())
  await m.say('add rsi to the spy chart and make the qqq chart look like the nvda one, then tell me what changed')
  const b = p.lastTurnBody()
  expect(b && typeof b.refKinds).toBe('object')
  const refs = refsIn(b.context)
  expect(refs.size).toBeGreaterThan(4)
  for (const r of refs) expect(typeof b.refKinds[r], r).toBe('string')
  expect(Object.keys(b.refKinds).every(r => refs.has(r))).toBe(true)
  // the chart table's refs are charts; the indicator tables' are their own kinds
  for (const c of b.context.charts || []) expect(b.refKinds[c.ref]).toBe('chart')
  for (const e of b.context.indicatorEdits || []) expect(b.refKinds[e.ref]).toBe('indicatorEdits')
  for (const e of b.context.indicators || []) expect(b.refKinds[e.ref]).toBe('indicators')
  expect(JSON.stringify(b.context)).not.toContain('refKinds')
}, 60000)
