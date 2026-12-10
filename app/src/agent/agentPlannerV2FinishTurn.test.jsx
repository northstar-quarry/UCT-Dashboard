// (c2) FINISH WITH THE CALLS (pl-notes V2-FINISH-TURN-DESIGN-1210; DARK: UCT_AGENT_V2_FINISH_TURN_ENABLED, default off), the
// browser's half, through the REAL panel against the SCRIPTED step server (testing/stepServer.js; no model, no network). Pins:
//   V1: a step the server marks `finish` (its response carried finish_turn) is read back from the board BEFORE its result is
//       posted: confirmed → `verified: true`; not shown → posted `failed` (`readback_miss`); a read-back that cannot decide
//       (throws) → `verified: false`. A step with no `finish` mark posts master's result (no new key).
//   V2: a reply written before the results (`finished`) is HIDDEN when the turn-end read-back misses; shown when it confirms.
//   The member reads the same Not-done line for a read-back miss with and without finish_turn (no duplicate).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, TWO } from './testing/panelHarness'
import { installStepServer } from './testing/stepServer'
import { _resetAgentConfig } from './agentClient'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
// `force.next`: what the NEXT read-back returns instead of the real one ('miss' | 'throw'); every read-back is counted
const force = vi.hoisted(() => ({ next: null, calls: 0 }))
vi.mock('./nlm1/stepPlans', async (orig) => {
  const real = await orig()
  return { ...real, readBackStepPlan: async (plan, ...a) => {
    force.calls += 1
    const f = force.next
    force.next = null
    if (f === 'throw') throw new Error('unreadable')
    if (f === 'miss') {
      const steps = plan.steps.filter(s => !s.refused)
      return { lines: [], inPlace: 0, total: steps.length, notSaved: [], notRun: [],
        missed: steps.map((s, i) => ({ index: s.index ?? i, action: s.action, title: s.action })) }
    }
    return real.readBackStepPlan(plan, ...a)
  } }
})
registerBuiltins()

let p, srv
beforeEach(() => { _resetAgentConfig(); p = setupPanel(); force.next = null; force.calls = 0 })
afterEach(() => { srv?.uninstall?.(); vi.restoreAllMocks(); cleanup() })

const chart = (c, i = 0) => c.body.context.charts[i].ref
const settled = async () => { await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 }) }
const WEEKLY = (finish) => (c) => ({ action: 'chart.setTimeframe', target: chart(c, 0), args: { timeframe: 'W' }, ...(finish ? { finish: true } : {}) })
const MISS = /Not done: .+ — the board doesn.t show it\./
const ASK = 'tune the cadence on the left panel for me'

describe('(c2) finish_turn in the browser', () => {
  it('OFF (no finish mark): the posted result is master\'s (no verified / readback_miss key)', async () => {
    srv = installStepServer(p, [WEEKLY(false), { reply: 'Weekly now.' }])
    const { say, board } = p.mount(...TWO())
    srv.board = board
    const out = await say(ASK)
    await settled()
    expect(srv.results).toHaveLength(1)
    expect(srv.results[0].status).toBe('done')
    expect('verified' in srv.results[0]).toBe(false)
    expect('readback_miss' in srv.results[0]).toBe(false)
    expect(out).toContain('Weekly now.')
  }, 30000)

  it('V1: a finish step the board shows is posted done AND verified, read back before the result', async () => {
    srv = installStepServer(p, [WEEKLY(true), { reply: 'Weekly now.', finished: true }])
    const { say, board } = p.mount(...TWO())
    srv.board = board
    const out = await say(ASK)
    await settled()
    expect(srv.results[0]).toMatchObject({ status: 'done', verified: true })
    expect(force.calls).toBeGreaterThanOrEqual(2)                    // the group's read-back, then the turn-end one
    expect(out).toContain('Weekly now.')                             // V2: confirmed, so the pre-written reply is shown
    expect(out).not.toMatch(/Not done:/)
  }, 30000)

  it('V1: a finish step the board does NOT show is posted failed (readback_miss), and its Not-done line is said once', async () => {
    force.next = 'miss'
    srv = installStepServer(p, [WEEKLY(true), (c) => {
      c.board.state.widgets.find(w => w.id === 'cl').opts.tf = 'D'      // and the board really does not show it at the turn's end
      return { reply: 'That did not take.' }
    }])
    const { say, board } = p.mount(...TWO())
    srv.board = board
    const out = await say(ASK)
    await settled()
    expect(srv.results[0]).toMatchObject({ status: 'failed', refusal: "the board doesn't show it", readback_miss: true })
    expect('verified' in srv.results[0]).toBe(false)
    expect((out.match(new RegExp(MISS.source, 'g')) || []).length).toBe(1)
  }, 30000)

  it('the same Not-done line for a read-back miss without finish_turn', async () => {
    srv = installStepServer(p, [WEEKLY(false), (c) => {
      c.board.state.widgets.find(w => w.id === 'cl').opts.tf = 'D'
      return { reply: 'That did not take.' }
    }])
    const { say, board } = p.mount(...TWO())
    srv.board = board
    const out = await say(ASK)
    await settled()
    expect(srv.results[0].status).toBe('done')
    expect((out.match(new RegExp(MISS.source, 'g')) || []).length).toBe(1)
  }, 30000)

  it('V1: a read-back that cannot decide never verifies the step', async () => {
    force.next = 'throw'
    srv = installStepServer(p, [WEEKLY(true), { reply: 'Here is what happened.' }])
    const { say, board } = p.mount(...TWO())
    srv.board = board
    await say(ASK)
    await settled()
    expect(srv.results[0]).toMatchObject({ status: 'done', verified: false })
  }, 30000)

  it('V2: a pre-written (`finished`) reply is HIDDEN when the turn-end read-back misses; the Not-done line speaks', async () => {
    srv = installStepServer(p, [WEEKLY(true), (c) => {
      c.board.state.widgets.find(w => w.id === 'cl').opts.tf = 'D'      // reverted after it was confirmed
      return { reply: 'The left panel is weekly now.', finished: true }
    }])
    const { say, board } = p.mount(...TWO())
    srv.board = board
    const out = await say(ASK)
    await settled()
    expect(srv.results[0]).toMatchObject({ status: 'done', verified: true })
    expect(out).not.toContain('The left panel is weekly now.')
    expect(out).toMatch(MISS)
  }, 30000)

  it('V2: without `finished` the same miss keeps today\'s behaviour (the reply is shown, then the line)', async () => {
    srv = installStepServer(p, [WEEKLY(false), (c) => {
      c.board.state.widgets.find(w => w.id === 'cl').opts.tf = 'D'
      return { reply: 'The left panel is weekly now.' }
    }])
    const { say, board } = p.mount(...TWO())
    srv.board = board
    const out = await say(ASK)
    await settled()
    expect(out).toContain('The left panel is weekly now.')
    expect(out).toMatch(MISS)
  }, 30000)

  it('V1: a finish plan group is read back as one: all confirmed → every member verified', async () => {
    srv = installStepServer(p, [{ group: [WEEKLY(true), (c) => ({ action: 'chart.setTimeframe', target: chart(c, 1), args: { timeframe: 'W' }, finish: true })] },
      { reply: 'Both weekly.', finished: true }])
    const { say, board } = p.mount(...TWO())
    srv.board = board
    const out = await say('make both panels weekly for me')
    await settled()
    expect(srv.results).toHaveLength(2)
    expect(srv.results.every(r => r.status === 'done' && r.verified === true)).toBe(true)
    expect(out).toContain('Both weekly.')
  }, 30000)
})
