// ONE QUESTION A TURN (V2-FUNDAMENTALS double-question gap; dark with UCT_AGENT_V2_ASK_ENABLED): a browser screen in steps.js asks
// the member a question (here: a new indicator draft with no chart on a board of several — "Which chart is this indicator for?")
// and refuses the step. The step result now says `asked`, and the server (with ask_member offered) ends the turn there, so the
// model never adds a second question in the same turn. Scenario: the step server plays turn_v2 (`askEndsTurn`); the model's
// would-be second question is scripted after the step and must NOT reach the member.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { waitFor, screen, cleanup } from '@testing-library/react'
import { registerCatalog } from './qa/capabilityRegression/testing/registry'
import { mountCase, resolveTarget } from './qa/capabilityRegression/testing/harness'
import * as agentClient from './agentClient'
import { _resetAgentConfig, loadAgentConfig } from './agentClient'
import { installStepServer } from './testing/stepServer'
import { setupPanel, TWO } from './testing/panelHarness'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await registerCatalog()
afterEach(() => { vi.restoreAllMocks(); cleanup() })

const MSG = 'Create a custom indicator: the 9 ema minus the 20 ema as a percentage, in its own pane.'
const draft = (c) => ({ action: 'indicator.draft', target: resolveTarget('$indicatorDrafts{new}', c.body), args: { message: MSG, chart: null, edit: null }, mode: 'apply' })
const SECOND = { ask: { text: 'Which chart should the indicator go on?', choices: ['Left', 'Right'] } }

describe('one question a turn', () => {
  it('a screen asks → the step result says `asked`, the turn ends, the member sees ONE question', async () => {
    const m = mountCase('AUTHOR_TWO', { stepScript: [draft, SECOND] })
    _resetAgentConfig()
    await loadAgentConfig()
    vi.spyOn(agentClient, 'serverV2Ask').mockImplementation(() => true)       // the served config says `v2_ask` (AUDIT B1)
    // the case's step server, replaced by one that plays turn_v2 with ask_member offered
    m.srv.uninstall?.()
    const srv = installStepServer(m.p, [draft, SECOND], { askEndsTurn: true })
    await m.say(MSG)
    await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 15000 })
    expect(srv.results.map(r => [r.status, r.asked])).toEqual([['refused', true]])
    expect(srv.endedByAsk).toBe(1)
    expect(screen.getAllByTestId('agent-question')).toHaveLength(1)
    expect(m.p.transcript()).toMatch(/Which chart is this indicator for\?/)
    expect(m.p.transcript()).not.toMatch(/Which chart should the indicator go on\?/)
    srv.uninstall?.()
  }, 30000)

  it('a step no screen asked about is never marked `asked`', async () => {
    _resetAgentConfig()
    const p = setupPanel()
    const srv = installStepServer(p, [(c) => ({ action: 'chart.setTimeframe', target: c.body.context.charts[0].ref, args: { timeframe: 'W' } }), { reply: 'Done.' }], { askEndsTurn: true })
    const { say } = p.mount(...TWO())
    await say('tune the cadence on the left panel')
    await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 15000 })
    expect(srv.results.map(r => r.asked)).toEqual([undefined])
    expect(srv.endedByAsk).toBeUndefined()
    srv.uninstall?.()
  }, 30000)

  // AUDIT-2 B3 (12-09): only a QUESTION to the member ends the turn — never a refusal. A v2 target-check refusal (kind `refused`)
  // must reach the model so it can re-aim or ask (ask_member); it carries no `asked`, and the turn goes on
  it('a TARGET-CHECK refusal (ask and target check on, two charts) carries NO `asked`: the turn continues to the model', async () => {
    _resetAgentConfig()
    vi.spyOn(agentClient, 'serverV2TargetCheck').mockImplementation(() => 'card')
    vi.spyOn(agentClient, 'serverV2Ask').mockImplementation(() => true)
    const p = setupPanel()
    const srv = installStepServer(p, [(c) => ({ action: 'chart.setTimeframe', target: c.body.context.charts[1].ref, args: { timeframe: 'W' } }),
      { reply: 'Which chart do you mean, NVDA or AMD?' }], { askEndsTurn: true })
    const { say } = p.mount(...TWO())
    await say('tune the cadence for me')
    await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 15000 })
    expect(srv.results).toHaveLength(1)
    expect(srv.results[0].status).toBe('refused')
    expect(srv.results[0].refusal).toMatch(/^Target check: /)
    expect(srv.results[0].asked).toBeUndefined()
    expect(srv.endedByAsk).toBeUndefined()
    expect(p.transcript()).toContain('Which chart do you mean, NVDA or AMD?')     // the model's next round was reached
    srv.uninstall?.()
  }, 30000)

  // ⛔ AUDIT B1 (#4368): with the ask OFF (no `v2_ask` in the served config — every flag off) the v2 step-result body is master's:
  // the SAME clarify screen sends NO `asked` key. CONTROL in the same test: the same clarify with the ask on → `asked: true`, and
  // otherwise the identical body. (Dropping the `serverV2Ask()` gate in steps.js turns the OFF half red.)
  it("B1: ask OFF → the same clarify sends a body with NO `asked` key (master's); control: ask ON → identical body + asked", async () => {
    const turnOf = async (askOn) => {
      const m = mountCase('AUTHOR_TWO', { stepScript: [draft, { reply: 'Done.' }] })
      _resetAgentConfig()
      await loadAgentConfig()
      const spy = askOn ? vi.spyOn(agentClient, 'serverV2Ask').mockImplementation(() => true) : null
      expect(agentClient.serverV2Ask()).toBe(askOn)
      m.srv.uninstall?.()
      const srv = installStepServer(m.p, [draft, { reply: 'Done.' }])
      await m.say(MSG)
      await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 15000 })
      const bodies = srv.results.map(r => ({ ...r }))
      srv.uninstall?.(); spy?.mockRestore(); cleanup()
      return bodies
    }
    const off = await turnOf(false)
    expect(off).toHaveLength(1)
    expect(off[0].status).toBe('refused')
    expect(Object.keys(off[0])).not.toContain('asked')
    const on = await turnOf(true)
    expect(on.map(r => r.asked)).toEqual([true])
    const bare = ({ turnId, id, ...r }) => r                                 // (per-turn ids differ between the two turns)
    const { asked, ...rest } = on[0]
    expect(bare(rest)).toEqual(bare(off[0]))
  }, 60000)
})

describe('B1: the config reader turns the ask on ONLY for the boolean true (absent = off)', () => {
  it.each([[true, true], ['1', false], ['yes', false], ['true', false], [1, false], [null, false]])('v2_ask = %j → %j', async (val, want) => {
    _resetAgentConfig()
    const prev = globalThis.fetch
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(val === null ? {} : { v2_ask: val }), { status: 200, headers: { 'content-type': 'application/json' } }))
    try { await loadAgentConfig() } finally { globalThis.fetch = prev }
    expect(agentClient.serverV2Ask()).toBe(want)
  })
})
