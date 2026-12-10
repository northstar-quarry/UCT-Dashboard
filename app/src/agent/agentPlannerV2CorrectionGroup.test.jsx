// ── AUDIT-2 P2 (12-09): A CORRECTION'S PLAN GROUP NEVER LOSES A STEP SILENTLY — planner v2 ─────────────────────────────────
//
// "I meant A, not B" after the Agent changed B: the correct plan is TWO ops in one model response (set A, put B back), so v2
// sends them as ONE plan group (turn_v2._send_group) and the browser runs them as one plan (steps.runGroup). The executor's
// excluded-chart gate (#988: the member's words leave B alone) left the B op out and carded the rest — a ONE-op card — but
// runGroup told the server BOTH steps were `proposed`, and on Apply both were settled `done`: the revert of B was dropped and
// reported as made. Now the gate tells the caller which ops it left out (execute's onExcluded, by identity) and each of those
// steps is told it did not run (EXCLUDED_NOT_RUN); the card's outcome settles only the steps it holds.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, TWO } from './testing/panelHarness'
import { installStepServer } from './testing/stepServer'
import { _resetAgentConfig } from './agentClient'
import { EXCLUDED_NOT_RUN } from './steps'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

let p, srv
beforeEach(() => { _resetAgentConfig(); p = setupPanel() })
afterEach(() => { srv?.uninstall?.(); vi.restoreAllMocks(); cleanup(); document.body.innerHTML = '' })

const settled = async () => { await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 15000 }) }
const chart = (c, i) => c.body.context.charts[i].ref
const widget = (board, id) => board.state.widgets.find(w => w.id === id)
const tf = (board, id) => widget(board, id).opts?.tf ?? 'D'
const symOf = (board, id) => board.state.groupSyms[`${widget(board, id).color}:${id}`]
const statuses = () => srv.results.map(r => [r.id, r.status])

describe('a correction group: set A, put B back (B excluded by the words)', () => {
  it('timeframe: the B step is told it did not run; the card holds A only; Apply settles A alone — never B as done', async () => {
    srv = installStepServer(p, [
      (c) => ({ group: [{ action: 'chart.setTimeframe', target: chart(c, 1), args: { timeframe: 'W' } }, { action: 'chart.setTimeframe', target: chart(c, 0), args: { timeframe: 'D' } }] }),
      { reply: 'AMD is on weekly now; NVDA was left as it is.' },
    ])
    const m = p.mount(...TWO())
    await m.say('make the NVDA chart weekly')                 // the Agent's own change on B (the fast path; no model)
    expect(srv.bodies).toHaveLength(0)
    expect(tf(m.board, 'cl')).toBe('W')
    await m.say('sorry I meant AMD, not NVDA')
    await settled()
    expect(srv.events.filter(e => e.t === 'step').map(e => e.group?.size)).toEqual([2, 2])
    expect(statuses()).toEqual([['s1', 'proposed'], ['s2', 'refused']])
    expect(srv.results[1].refusal).toBe(EXCLUDED_NOT_RUN)
    expect(p.proposals()).toHaveLength(1)
    expect(p.proposals()[0].textContent).toMatch(/Chart \(AMD\)/)
    expect(p.proposals()[0].textContent).not.toMatch(/Chart \(NVDA\)/)
    expect(p.transcript()).toMatch(/I left part of this out/)    // the member is told, in the panel
    await m.click('Apply')
    await settled()
    // the card's outcome settles the step it holds — s1 — and nothing else
    expect(srv.resumes.map(r => [r.id, r.status])).toEqual([['s1', 'done']])
    expect(tf(m.board, 'cr')).toBe('W')
    expect(tf(m.board, 'cl')).toBe('W')                       // B was not put back: said, never claimed
  }, 60000)

  it('symbol: the same — B\'s step refused as not run, the card A only', async () => {
    srv = installStepServer(p, [
      (c) => ({ group: [{ action: 'chart.setSymbol', target: chart(c, 1), args: { symbol: 'TSLA' } }, { action: 'chart.setSymbol', target: chart(c, 0), args: { symbol: 'NVDA' } }] }),
      { reply: 'ok' },
    ])
    const m = p.mount(...TWO())
    await m.say('switch the left chart to TSLA')
    expect(symOf(m.board, 'cl')).toBe('TSLA')
    await m.say('I meant the right chart, not the left one')
    await settled()
    expect(statuses()).toEqual([['s1', 'proposed'], ['s2', 'refused']])
    expect(srv.results[1].refusal).toBe(EXCLUDED_NOT_RUN)
    expect(p.proposals()).toHaveLength(1)
    expect(p.proposals()[0].textContent).toMatch(/Chart \(AMD\)/)
  }, 60000)

  it('the left-out member may come FIRST in the group: it is the one refused, and the card waits on the other', async () => {
    srv = installStepServer(p, [
      (c) => ({ group: [{ action: 'chart.setTimeframe', target: chart(c, 0), args: { timeframe: 'D' } }, { action: 'chart.setTimeframe', target: chart(c, 1), args: { timeframe: 'W' } }] }),
      { reply: 'ok' }, { reply: 'after the card' },
    ])
    const m = p.mount(...TWO())
    await m.say('make the NVDA chart weekly')
    await m.say('sorry I meant AMD, not NVDA')
    await settled()
    expect(statuses()).toEqual([['s1', 'refused'], ['s2', 'proposed']])
    expect(srv.results[0].refusal).toBe(EXCLUDED_NOT_RUN)
    await m.click('Apply')
    await settled()
    expect(srv.resumes.map(r => [r.id, r.status])).toEqual([['s2', 'done']])
  }, 60000)

  // AUDIT-2 E3 (12-09): the kept members are credited op by op AMONG THEMSELVES (groupOutcomes over the kept ops only) — with
  // the left-out member FIRST and a DIFFERENT action, crediting over every op would hand the kept member the left-out op's
  // outcome. Here the kept op changes nothing (AMD is already daily), so the plan applies at once and its outcome is `done`.
  it('the left-out member FIRST with another action: the kept member is credited by its OWN op (done), the left-out one refused', async () => {
    srv = installStepServer(p, [
      (c) => ({ group: [{ action: 'chart.setType', target: chart(c, 0), args: { type: 'line' } }, { action: 'chart.setTimeframe', target: chart(c, 1), args: { timeframe: 'D' } }] }),
      { reply: 'ok' },
    ])
    const m = p.mount(...TWO())
    await m.say('make the NVDA chart weekly')
    await m.say('sorry I meant AMD, not NVDA')
    await settled()
    expect(statuses()).toEqual([['s1', 'refused'], ['s2', 'done']])
    expect(srv.results[0].refusal).toBe(EXCLUDED_NOT_RUN)
    expect(srv.results[0].excluded).toBe(true)
    expect(srv.results[1].refusal).toBeUndefined()
    expect(srv.results[1].excluded).toBeUndefined()
    expect(p.proposals()).toHaveLength(0)
  }, 60000)

  it('control: a group no words exclude runs as one plan, every step done (unchanged)', async () => {
    srv = installStepServer(p, [
      (c) => ({ group: [{ action: 'chart.setTimeframe', target: chart(c, 1), args: { timeframe: 'W' } }, { action: 'chart.setTimeframe', target: chart(c, 0), args: { timeframe: 'W' } }] }),
      { reply: 'Both weekly.' },
    ])
    const m = p.mount(...TWO())
    await m.say('make both of my charts weekly please, thanks')
    await settled()
    expect(statuses()).toEqual([['s1', 'done'], ['s2', 'done']])
    expect(tf(m.board, 'cl')).toBe('W')
    expect(tf(m.board, 'cr')).toBe('W')
  }, 60000)
})
