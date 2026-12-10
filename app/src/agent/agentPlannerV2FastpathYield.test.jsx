// V2 FAST-PATH YIELD (UCT_AGENT_V2_FASTPATH_YIELD_ENABLED=1 with UCT_AGENT_V2_ASK_ENABLED=1 → config `v2_fastpath: "yield"`,
// DARK, default all). Pins: with the flag absent, today's instant readers answer exactly as before (no step request);
// with it on under planner v2, every request a reader would INTERPRET (its ops, plural / positional targets, a target
// ask, a follow-up) goes to the v2 step server instead, with no local write first; the SAFE kinds (the agent's own Undo,
// cancel / confirm with nothing waiting) still answer locally; planner v1 ignores the flag entirely.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, TWO } from './testing/panelHarness'
import { installStepServer } from './testing/stepServer'
import { _resetAgentConfig, serverV2Fastpath, loadAgentConfig } from './agentClient'
import { NL1_KEY, nl1Enabled } from './nl1/interpreter'
import { lastTurns, _resetTurns } from './trace'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

let p, srv
beforeEach(() => { _resetAgentConfig(); p = setupPanel() })
afterEach(() => { srv?.uninstall?.(); vi.restoreAllMocks(); cleanup() })
const settled = async () => { await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 }) }
const YIELD = { config: { v2_fastpath: 'yield', v2_ask: true } }
const tfOf = (board, id) => board.state.widgets.find(w => w.id === id)?.opts?.tf || 'D'
const chart = (c, i = 0) => c.body.context.charts[i].ref

// each phrasing is answered by a different reader branch today: general reader + positional target, plural target,
// a target ask, a symbol switch, a scale change
const INTERPRETED = ['make the left chart weekly', 'make both charts weekly', 'make it weekly', 'switch the left chart to AMD',
  'put the left chart on log scale',
  'make the left chart weekly then put the right chart on log scale',            // the compound planner
  'show me a 2x2 grid of SPY QQQ IWM DIA']                                       // the grid / multi-chart reader

describe('flag absent: the instant readers answer exactly as today', () => {
  it.each(INTERPRETED)('%s: no step request', async (m) => {
    srv = installStepServer(p, [{ reply: 'never reached' }])
    const { say } = p.mount(...TWO())
    await say(m)
    await settled()
    expect(srv.bodies).toHaveLength(0)
  }, 30000)
})

describe('flag on (planner v2): interpreted requests go to the v2 loop', () => {
  it.each(INTERPRETED)('%s: one step request, nothing written locally first', async (m) => {
    srv = installStepServer(p, [{ reply: 'Done by v2.' }], YIELD)
    const { say, board } = p.mount(...TWO())
    const before = JSON.stringify(board.state.widgets)
    const out = await say(m)
    await settled()
    expect(srv.bodies).toHaveLength(1)
    expect(srv.bodies[0]).toMatchObject({ message: m, planner: 'v2' })
    expect(JSON.stringify(board.state.widgets)).toBe(before)                 // the reader wrote nothing
    expect(p.summaries()).toHaveLength(0)
    expect(out).toContain('Done by v2.')
  }, 30000)

  it('a follow-up ("do the same on the other one") is v2\'s too, and so is the change before it', async () => {
    srv = installStepServer(p, [
      (c) => ({ action: 'chart.setTimeframe', target: chart(c, 0), args: { timeframe: 'W' } }), { reply: 'Weekly.' },
      (c) => ({ action: 'chart.setTimeframe', target: chart(c, 1), args: { timeframe: 'W' } }), { reply: 'That one too.' },
    ], YIELD)
    const { say, board } = p.mount(...TWO())
    await say('make the left chart weekly')
    await settled()
    await say('do the same on the other one')
    await settled()
    expect(srv.bodies.map(b => b.message)).toEqual(['make the left chart weekly', 'do the same on the other one'])
    expect(tfOf(board, 'cl')).toBe('W')
    expect(tfOf(board, 'cr')).toBe('W')
  }, 30000)

  it.each([
    ['a retarget ("no, the right one")', 'no, the right one', {}],
    ['a follow-up through the routing-v2 rewrite ("now the other one too")', 'now the other one too', { routing_v2: true }],
    ['a follow-up through the follow-up resolver ("same for the right one")', 'same for the right one', {}],
  ])('%s after a v2 change goes to v2 too', async (_, second, extra) => {
    srv = installStepServer(p, [
      (c) => ({ action: 'chart.setTimeframe', target: chart(c, 0), args: { timeframe: 'W' } }), { reply: 'Weekly.' },
      { reply: 'Second by v2.' },
    ], { config: { v2_fastpath: 'yield', v2_ask: true, ...extra } })
    const { say, board } = p.mount(...TWO())
    await say('make the left chart weekly')
    await settled()
    const before = JSON.stringify(board.state.widgets)
    await say(second)
    await settled()
    expect(srv.bodies.map(b => b.message)).toEqual(['make the left chart weekly', second])
    expect(JSON.stringify(board.state.widgets)).toBe(before)                 // no local write for the second message
  }, 30000)

  it("SAFE kinds stay instant: the agent's own Undo, and cancel with nothing waiting", async () => {
    srv = installStepServer(p, [(c) => ({ action: 'chart.setTimeframe', target: chart(c, 0), args: { timeframe: 'W' } }), { reply: 'Weekly.' }], YIELD)
    const { say, board } = p.mount(...TWO())
    await say('make the left chart weekly')
    await settled()
    expect(tfOf(board, 'cl')).toBe('W')
    await say('undo')
    await settled()
    expect(tfOf(board, 'cl')).toBe('D')                                       // reverted locally
    const out = await say('never mind')
    await settled()
    expect(out).toContain('Nothing is waiting')
    expect(srv.bodies).toHaveLength(1)                                        // only the first request reached the server
  }, 30000)

  // one pin per SAFE kind (v2FastpathYield.js V2_YIELD_SAFE_KINDS): with nothing waiting each answers locally, no step request
  it.each([
    ['confirm', 'do it', 'no proposal waiting'],
    ['subset', 'apply the first two', 'no proposal waiting'],
    ['dismiss', 'never mind', 'Nothing is waiting'],
  ])('SAFE kind %s ("%s") stays instant', async (_, m, said) => {
    srv = installStepServer(p, [{ reply: 'never reached' }], YIELD)
    const { say } = p.mount(...TWO())
    const out = await say(m)
    await settled()
    expect(out).toContain(said)
    expect(srv.bodies).toHaveLength(0)
  }, 30000)

  it('SAFE kind undo ("undo") stays instant with nothing to undo: no step request', async () => {
    srv = installStepServer(p, [{ reply: 'never reached' }], YIELD)
    const { say } = p.mount(...TWO())
    await say('undo')
    await settled()
    expect(srv.bodies).toHaveLength(0)
  }, 30000)
})

describe('flag turned on mid-conversation: a follow-up of a LOCAL change goes to v2 too', () => {
  // the session memory holds a change the instant reader made; the follow-up readers would resolve these locally
  it.each([
    ['make the left chart weekly', 'same for the right one'], ['make the left chart weekly', 'now the right one'],
    ['make the left chart weekly', 'the right chart as well'], ['make the left chart weekly', 'and AMD'],
    ['add the 9 and 20 ema to the left chart', 'Make the fast one green'],        // the follow-up resolver, by a cue word
    ['add the 9 and 20 ema to the left chart', 'Put the 9 above the 20'],         // the follow-up resolver, no cue word
  ])('%s, then %s', async (first, second) => {
    srv = installStepServer(p, [{ reply: 'never reached' }])
    const { say, board } = p.mount(...TWO())
    await say(first)
    await settled()
    expect(srv.bodies).toHaveLength(0)                                       // flag off: the reader made it
    srv.uninstall(); _resetAgentConfig()
    srv = installStepServer(p, [{ reply: 'Second by v2.' }], YIELD)
    await loadAgentConfig()
    const before = JSON.stringify(board.state.widgets)
    await say(second)
    await settled()
    expect(srv.bodies.map(b => b.message)).toEqual([second])
    expect(JSON.stringify(board.state.widgets)).toBe(before)
  }, 30000)
})

describe('routing v2 on (NLM-1): its rewrites, ordinals and follow-up ops yield too, and v2 gets the TYPED words', () => {
  // the referent tracker holds a change NLM-1 can read a follow-up against; flag off, NLM-1 / the readers make it locally
  it.each([
    ['make the left chart weekly', 'now the right one too'],
    ['add a chart for TSLA', 'same but weekly'],
    ['put TSLA on the right chart', 'same on the left but weekly'],
    ['add charts for AMD and QQQ', 'make all of them weekly'],
    ['make the right chart weekly', 'and the other one monthly'],
    ['add the 9 and 21 ema to the left chart', 'put those on the other chart too'],
    ['make the left chart weekly', 'same on the right but monthly'],
  ])('%s, then %s', async (first, second) => {
    srv = installStepServer(p, [{ reply: 'never reached' }], { config: { routing_v2: true } })
    const { say, board } = p.mount(...TWO())
    await say(first)
    await settled()
    expect(srv.bodies).toHaveLength(0)
    srv.uninstall(); _resetAgentConfig()
    srv = installStepServer(p, [{ reply: 'Second by v2.' }], { config: { routing_v2: true, v2_fastpath: 'yield', v2_ask: true } })
    await loadAgentConfig()
    const before = JSON.stringify(board.state.widgets)
    await say(second)
    await settled()
    expect(srv.bodies.map(b => b.message)).toEqual([second])                 // the member's typed words, never a rewrite
    expect(JSON.stringify(board.state.widgets)).toBe(before)
  }, 30000)
})

describe('only the exact value yields', () => {
  it.each([['all'], ['yes'], [true], ['YIELD']])('config v2_fastpath %s: the reader answers', async (v) => {
    srv = installStepServer(p, [{ reply: 'never reached' }], { config: { v2_fastpath: v, v2_ask: true } })
    const { say } = p.mount(...TWO())
    await say('make the left chart weekly')
    await settled()
    expect(srv.bodies).toHaveLength(0)
    expect(serverV2Fastpath()).toBe('all')
  }, 30000)
})

describe('arming precondition: no structured ask, no yield', () => {
  // the yield drops the readers' local asks; without v2_ask the model has no structured ask, so the readers keep answering
  it.each([['v2_ask absent', {}], ['v2_ask false', { v2_ask: false }], ['v2_ask "1"', { v2_ask: '1' }]])('%s: the reader answers', async (_, ask) => {
    srv = installStepServer(p, [{ reply: 'never reached' }], { config: { v2_fastpath: 'yield', ...ask } })
    const { say, board } = p.mount(...TWO())
    await say('make the left chart weekly')
    await settled()
    expect(srv.bodies).toHaveLength(0)
    expect(tfOf(board, 'cl')).toBe('W')
    expect(serverV2Fastpath()).toBe('all')
  }, 30000)
})

describe('planner v1 ignores the flag', () => {
  it('the config may say yield: the v1 fast path still answers, no v2 request', async () => {
    srv = installStepServer(p, [{ reply: 'never reached' }], { planner: 'v1', config: { v2_fastpath: 'yield', v2_ask: true } })
    const { say, board } = p.mount(...TWO())
    await say('make the left chart weekly')
    await settled()
    expect(srv.bodies).toHaveLength(0)
    expect(p.turns()).toBe(0)
    expect(tfOf(board, 'cl')).toBe('W')
    await loadAgentConfig()
    expect(serverV2Fastpath()).toBe('all')
  }, 30000)
})

describe('NL-1 opted in (server nl1 + the browser key): the yield never arms', () => {
  // v2Owns requires !nl1Enabled(): with NL-1 on, the message takes today's NL-1 route (a v1 turn), never the v2 loop,
  // and nothing is marked v2-yield
  afterEach(() => { try { globalThis.localStorage?.removeItem(NL1_KEY) } catch { /* */ } })
  it.each(['make the left chart weekly', 'show me a 2x2 grid of SPY QQQ IWM DIA'])("%s: today's NL-1 turn, no v2 request, no v2-yield mark", async (m) => {
    srv = installStepServer(p, [{ reply: 'never reached' }], { config: { v2_fastpath: 'yield', v2_ask: true, nl1: true } })
    globalThis.localStorage.setItem(NL1_KEY, '1')
    const { say } = p.mount(...TWO())
    _resetTurns()
    await say(m)
    await settled()
    expect(nl1Enabled()).toBe(true)
    expect(serverV2Fastpath()).toBe('yield')
    expect(srv.bodies).toHaveLength(0)
    const marks = lastTurns().flatMap(t => t.marks)
    expect(marks.some(x => x[0] === 'turn:sent')).toBe(true)                 // today's (non-v2) turn
    expect(JSON.stringify(marks)).not.toContain('v2-yield')
  }, 30000)
})
