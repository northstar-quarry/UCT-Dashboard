// D1 (a2x-02, 12-09): the bench's TARGET dimension reads the chart a planned op is aimed at. The real-model comparison failed
// TARGET on an indicator add in all four arms: the bench resolved only CHART refs, and indicator.add's correct target is the
// chart's indicatorEdits ref — so a correct plan could never pass. The target is now read through the PRODUCT's own board model
// (AUDIT-1 condition 3): the request's own refMap, rebuilt by the product's buildContext at send time and kept only when it
// reproduces the request's context, then the target kind's snapshot and deixis.chartRefOf. Checked on REAL panel requests
// (planner v1 and v2), with a NEGATIVE CONTROL: another chart's indicatorEdits ref resolves to THAT chart (AUDIT-1 condition 2;
// tests/test_agent_bench_target_scoped.py holds the scorer half: a wrong chart scores target FAIL).
import { it, expect, vi, afterEach, beforeEach } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { registerBuiltins } from '../../builtins'
import { setupPanel, FOUR } from '../../testing/panelHarness'
import { installStepServer } from '../../testing/stepServer'
import { _resetAgentConfig } from '../../agentClient'
import { productRefMap, targetChartOf } from './workspace'

vi.mock('../../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()
beforeEach(() => { _resetAgentConfig() })
afterEach(() => { vi.restoreAllMocks(); cleanup(); document.body.innerHTML = '' })

const SAY = 'can you throw an rsi on nvda and draw a line for me'     // a request the model reads: its context is sent
// host chart ref of the chart with this symbol (the board the member sees)
const chartWith = (h, sym) => h.charts.list().find(c => c.symbol === sym)?.ref

function checkBoard(h, body) {
  const rm = productRefMap(h, body)
  expect(rm, 'the product build reproduces the request context').not.toBeNull()
  const ctx = body.context
  expect(ctx.charts).toHaveLength(4)
  for (const c of ctx.charts) expect(targetChartOf(h, rm, c.ref)).toBe(chartWith(h, c.symbol))
  for (const table of ['indicatorEdits', 'indicators']) {
    const rows = [].concat(ctx[table] || [])
    expect(rows.length, table).toBe(4)
    for (const r of rows) expect(targetChartOf(h, rm, r.ref), `${table} ${r.ref}`).toBe(chartWith(h, r.symbol))
  }
  // NEGATIVE CONTROL: SPY's indicatorEdits ref is SPY's chart — never NVDA's, the chart the member named
  const spy = [].concat(ctx.indicatorEdits).find(r => r.symbol === 'SPY').ref
  expect(targetChartOf(h, rm, spy)).toBe(chartWith(h, 'SPY'))
  expect(targetChartOf(h, rm, spy)).not.toBe(chartWith(h, 'NVDA'))
  // on no chart (the workspace), and an unknown ref: unresolved
  expect(targetChartOf(h, rm, [].concat(ctx.workspace)[0].ref)).toBeNull()
  expect(targetChartOf(h, rm, 'zz9')).toBeNull()
}

it('planner v1: the real request — every chart and chart-scoped ref resolves to ITS chart through the product refMap', async () => {
  const p = setupPanel()
  const m = p.mount(...FOUR())
  await m.say(SAY)
  checkBoard(m.h, p.lastTurnBody())
}, 60000)

it('planner v2: the same on the v2 step request', async () => {
  const p = setupPanel()
  const srv = installStepServer(p, [{ reply: 'ok' }])
  const m = p.mount(...FOUR())
  await m.say(SAY)
  await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 15000 })
  expect(srv.bodies).toHaveLength(1)
  checkBoard(m.h, srv.bodies[0])
  srv.uninstall()
}, 60000)

it('a context the product build does not reproduce resolves NOTHING (never a guess)', async () => {
  const p = setupPanel()
  const m = p.mount(...FOUR())
  await m.say(SAY)
  const body = p.lastTurnBody()
  const moved = { ...body, context: { ...body.context, charts: [...body.context.charts].reverse() } }
  expect(productRefMap(m.h, moved)).toBeNull()
  expect(targetChartOf(m.h, null, body.context.charts[0].ref)).toBeNull()
  expect(productRefMap(m.h, null)).toBeNull()
}, 60000)

it('a later turn (its context carries conversation_memory) still reproduces: the memory is UCT\'s, not the board build', async () => {
  const p = setupPanel()
  const m = p.mount(...FOUR())
  await m.say('make the NVDA chart weekly')                 // a change the session memory records
  await m.say(SAY)
  const body = p.lastTurnBody()
  expect(body.context.conversation_memory, 'the second request carries session memory').toBeTruthy()
  checkBoard(m.h, body)
}, 60000)
