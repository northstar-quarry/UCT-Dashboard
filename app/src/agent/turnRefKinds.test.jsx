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
import { loadAgentConfig, _resetAgentConfig } from './agentClient'
import { makeGridControl } from './qa/capabilityRegression/testing/gridStub'
import { registerCatalog } from './qa/capabilityRegression/testing/registry'
import { buildContext, getCapability, getTargetKind } from './capabilities'

// the server's config for this test: plan_repair present (UCT_AGENT_PLAN_REPAIR=1) or absent (off). The panel harness answers
// every other request; the config is read once, before the panel mounts.
async function withConfig(cfg) {
  const base = globalThis.fetch
  globalThis.fetch = (u, o) => (String(u).endsWith('/api/agent/config')
    ? Promise.resolve(new Response(JSON.stringify(cfg), { status: 200, headers: { 'content-type': 'application/json' } }))
    : base(u, o))
  _resetAgentConfig()
  await loadAgentConfig()
}
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()
afterEach(() => { vi.restoreAllMocks(); cleanup(); document.body.innerHTML = '' })

const refsIn = (v, out = new Set()) => {
  if (Array.isArray(v)) v.forEach(x => refsIn(x, out))
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (k === 'ref' && typeof x === 'string') out.add(x); else refsIn(x, out) }
  return out
}

const SAY = 'add rsi to the spy chart and make the qqq chart look like the nvda one, then tell me what changed'
it.each([[{}], [{ plan_repair: 'true' }], [{ plan_repair: 1 }]])('⛔ B1: with the server NOT repairing plans (config %j), no refTargets is computed or sent', async (cfg) => {
  const p = setupPanel()
  await withConfig(cfg)
  const about = getTargetKind('about')
  const list = vi.spyOn(about, 'list')
  const m = p.mount(...FOUR())
  await m.say(SAY)
  const b = p.lastTurnBody()
  expect(b && 'refTargets' in b).toBe(false)
  expect(list).not.toHaveBeenCalled()                 // no adapter is asked while off (the agent entry's adapter, offered here)
  _resetAgentConfig()
}, 60000)

it('…and with it ON, the adapters ARE asked (the control for the spy above)', async () => {
  const p = setupPanel()
  await withConfig({ plan_repair: true })
  const list = vi.spyOn(getTargetKind('about'), 'list')
  const m = p.mount(...FOUR())
  await m.say(SAY)
  expect(list).toHaveBeenCalled()
  expect('refTargets' in p.lastTurnBody()).toBe(true)
  _resetAgentConfig()
}, 60000)

it('every ref the context publishes is in refTargets, with the offered target kinds that accept it; the context carries none of it', async () => {
  const p = setupPanel()
  await withConfig({ plan_repair: true })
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
  _resetAgentConfig()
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

// F-a (joint review, #4152): the REAL gridCell adapter (capabilities/multiChart.js cellKind) on an OPEN grid — the host shaped as
// the Charts page's while Multi Chart is on: host.gridControl in grid mode (the capreg grid stub, entered), host.charts.grid(), and
// host.charts.list() answering the grid's CELLS (ref = cell id, as host.js gridEntries does). A chart's ref is then accepted by
// BOTH the chart adapter and gridCell, so a multiChart.cell plan on it is never a3k (the server's predicate: the action's
// target kind is among the ref's accepting adapters).
it('an open grid: every chart ref is accepted by chart AND gridCell; the target of multiChart.cell is among them', async () => {
  await registerCatalog()
  const grid = makeGridControl(['ZQA', 'ZQB'])
  grid.enterGrid('2x2')
  const cells = () => grid.state().cells.map((c, i) => ({ ref: c.id, label: `Chart (${c.sym || 'empty'})`, symbol: c.sym, tf: c.tf, cs: {}, position: ['top-left', 'top-right', 'bottom-left', 'bottom-right'][i] }))
  const host = { gridControl: grid, charts: { list: cells, read: (r) => cells().find(c => c.ref === r) || null, grid: () => ({ cols: 2, rows: 2 }) } }
  const { context, refMap } = buildContext(host, { surface: 'charts', createIndicator: true })
  const accepts = refTargetsOf(refMap, ['chart', 'gridCell'], host)
  const charts = context.charts || []
  expect(charts.length).toBe(4)
  for (const c of charts) expect(accepts[c.ref], c.ref).toEqual(['chart', 'gridCell'])
  const cell = getCapability('multiChart.cell')
  expect(cell?.target).toBe('gridCell')
  for (const c of charts) expect(accepts[c.ref]).toContain(cell.target)
  // control: the same board with the grid CLOSED — gridCell takes nothing (the corpus refusal case, refuse.multiChart.cell-grid-closed)
  grid.exitGrid()
  const closed = refTargetsOf(buildContext(host, { surface: 'charts', createIndicator: true }).refMap, ['chart', 'gridCell'], host)
  for (const v of Object.values(closed).filter(v => v.includes('chart'))) expect(v).toEqual(['chart'])
}, 60000)
