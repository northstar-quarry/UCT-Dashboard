// PLANNER v2 — a refused step aimed at a ref of the WRONG KIND says the kind its action needs and the refs of that kind
// (C:/w/pl-notes/MODEL-FACING-1209.md (c); steps.js kindHint), through the REAL panel against the SCRIPTED step server
// (testing/stepServer.js; no model, no network). Error path only: a refusal for any other reason, and every step that ran,
// reach the server exactly as before. DARK (AUDIT-2 HOLD 12-09): only while /api/agent/config says `v2_targeting_rule: true`
// (UCT_AGENT_V2_TARGETING_RULE_ENABLED); absent or anything but boolean true, every step result is master's byte for byte.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, TWO } from './testing/panelHarness'
import { installStepServer } from './testing/stepServer'
import { _resetAgentConfig } from './agentClient'
import { kindHint, MAX_KIND_REFS } from './steps'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

let p, srv
beforeEach(() => { _resetAgentConfig(); p = setupPanel() })
afterEach(() => { srv?.uninstall?.(); vi.restoreAllMocks(); cleanup() })

const settled = async () => { await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 }) }
const chartRef = (c, i = 0) => c.body.context.charts[i].ref
const editRefs = (c) => (c.body.context.indicatorEdits || []).map(e => e.ref)
const ON = { config: { v2_targeting_rule: true } }
const MASTER_WRONG_KIND_RESULT = JSON.stringify({ turnId: 'v2_test1', id: 's1', status: 'refused',
  refusal: "I didn't change anything: for the change to “Chart (NVDA)”, That target is not on the workspace." })
const wrongKind = async (opts) => {
  let edits = []
  srv = installStepServer(p, [
    (c) => { edits = editRefs(c); return { action: 'indicator.add', target: chartRef(c, 0), args: { defId: 'rsi', inputs: null } } },
    { reply: 'Tried.' },
  ], opts)
  const { say } = p.mount(...TWO())
  await say('put an rsi on the left panel')
  await settled()
  return { r: srv.results[0], edits, target: srv.events.find(e => e.t === 'step').target }
}

describe('planner v2: a wrong-kind target is told which kind it needs', () => {
  it('indicator.add on a CHART ref: refused, and the refusal names `indicatorEdits` and the indicatorEdits refs', async () => {
    const { r, edits, target } = await wrongKind(ON)
    expect(edits.length).toBeGreaterThan(0)
    expect(r.status).toBe('refused')
    expect(r.refusal).toContain('indicator.add takes a `indicatorEdits` target;')
    expect(r.refusal).toContain(`${target} is not one`)
    for (const ref of edits.slice(0, MAX_KIND_REFS)) expect(r.refusal).toContain(ref)
  }, 30000)

  it('FLAG OFF (config key absent): the same wrong-kind refusal reaches the server with NO hint; ON is exactly OFF plus the hint', async () => {
    const off = await wrongKind()
    // master's (f434547f) step result body for this step, byte for byte (steps.js sent {turnId, id, ...outcome} then too)
    expect(JSON.stringify(off.r)).toBe(MASTER_WRONG_KIND_RESULT)
    expect(off.r.status).toBe('refused')
    expect(off.r.refusal).not.toContain('takes a `')
    srv.uninstall(); cleanup(); _resetAgentConfig(); p = setupPanel()
    const on = await wrongKind(ON)
    const hint = on.r.refusal.slice(off.r.refusal.length)
    expect(on.r.refusal.startsWith(off.r.refusal)).toBe(true)
    expect(hint.startsWith(' indicator.add takes a `indicatorEdits` target;')).toBe(true)
    // the rest of the step result body is master's: only `refusal` differs
    expect(JSON.stringify({ ...on.r, refusal: null })).toBe(JSON.stringify({ ...off.r, refusal: null }))
  }, 60000)

  it.each([['the string "true"', 'true'], ['1', 1], ['"1"', '1']])('config v2_targeting_rule = %s (not boolean true): no hint', async (_, v) => {
    const { r } = await wrongKind({ config: { v2_targeting_rule: v } })
    expect(r.status).toBe('refused')
    expect(r.refusal).not.toContain('takes a `')
  }, 30000)

  it('the RIGHT kind: a step that runs reaches the server with no hint (done), byte for byte as before', async () => {
    srv = installStepServer(p, [
      (c) => ({ action: 'chart.setTimeframe', target: chartRef(c, 0), args: { timeframe: 'W' } }),
      { reply: 'Weekly.' },
    ], ON)
    const { say } = p.mount(...TWO())
    await say('make the left panel weekly')
    await settled()
    expect(srv.results[0].status).toBe('done')
    expect(JSON.stringify(srv.results[0])).not.toContain('takes a `')
  }, 30000)

  it('the RIGHT kind refused for another reason (an option the chart lacks): the refusal reaches the server with NO kind hint', async () => {
    srv = installStepServer(p, [
      (c) => ({ action: 'chart.setTimeframe', target: chartRef(c, 0), args: { timeframe: '7' } }),
      { reply: 'Tried.' },
    ], ON)
    const { say } = p.mount(...TWO())
    await say('make the left panel seven minute')
    await settled()
    expect(srv.results[0].status).toBe('refused')
    expect(srv.results[0].refusal).not.toContain('takes a `')
  }, 30000)
})

describe('kindHint (unit)', () => {
  const host = null
  it('says nothing for an alias, an unknown ref, an action with no kind, or no refMap', () => {
    expect(kindHint({ action: 'indicator.add', target: 'new1' }, { c1: { kind: 'chart', ref: 'x' } }, host)).toBe('')
    expect(kindHint({ action: 'no.such', target: 'c1' }, { c1: { kind: 'chart', ref: 'x' } }, host)).toBe('')
    expect(kindHint({ action: 'indicator.add', target: 'c1' }, null, host)).toBe('')
    expect(kindHint({ action: 'indicator.add', target: 7 }, { c1: { kind: 'chart', ref: 'x' } }, host)).toBe('')
  })
})
