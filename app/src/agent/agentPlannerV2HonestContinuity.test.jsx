// PLANNER v2 — honest completion and continuity in the browser (C:/w/pl-notes/V2-FUNDAMENTALS-1208.md gaps 1/2), through the
// REAL panel against the SCRIPTED step server (testing/stepServer.js; no model, no network). Pins:
//   CONTINUITY: on a NEW chat the receipts a step records while the turn runs land in the turn's own chat (the server names it
//               on every step event), so the next turn's history has them;
//   NOT DONE:   the server's envelope.not_done lines are shown after the reply and recorded (kind not-done), and v1's fixed
//               notDoneLines ("Not done: I can't send email …") apply on v2 too.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, TWO } from './testing/panelHarness'
import { installStepServer } from './testing/stepServer'
import { _resetAgentConfig } from './agentClient'
import { resumedTurn } from './steps'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
// the transcript as it was when the board was read back, after a pause long enough for anything already pushed to render
// (VERIFIED COMPLETION: the read-back runs BEFORE the reply is shown)
const atReadBack = vi.hoisted(() => [])
vi.mock('./nlm1/stepPlans', async (orig) => {
  const real = await orig()
  return { ...real, readBackStepPlan: async (...a) => { await new Promise(r => setTimeout(r, 60)); atReadBack.push(document.querySelector('[data-testid="agent-transcript"]')?.textContent || ''); return real.readBackStepPlan(...a) } }
})
registerBuiltins()

let p, srv, recs, unwrap
beforeEach(() => { _resetAgentConfig(); p = setupPanel() })
afterEach(() => { unwrap?.(); srv?.uninstall?.(); vi.restoreAllMocks(); cleanup() })

const LISTS = [{ id: 'wl1', name: 'Swing', symbols: ['AAPL'] }]
const chart = (c, i = 0) => c.body.context.charts[i].ref
const settled = async () => { await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 }) }
// /api/agent/record as the REAL server answers it: a record with no conversation id opens a NEW chat
// (store.ensure_conversation(uid, None, …)); the harness default answers the turn's own id, which would hide where rows land
function captureRecords() {
  recs = []
  const prev = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    if (String(url) === '/api/agent/record') {
      const b = JSON.parse(init.body)
      recs.push(b)
      return new Response(JSON.stringify({ conversationId: b.conversationId || `ac_orphan${recs.length}` }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return prev(url, init)
  }
  unwrap = () => { globalThis.fetch = prev }
}
const EMAIL = /Not done: I can.t send email/

describe('planner v2: honest completion and continuity', () => {
  it('CONTINUITY: on a NEW chat every receipt of turn 1 is recorded into the turn\'s own chat, which turn 2 continues', async () => {
    srv = installStepServer(p, [
      (c) => ({ action: 'chart.setTimeframe', target: chart(c, 0), args: { timeframe: 'W' } }),
      { reply: 'Weekly.' },
      (c) => ({ action: 'chart.setTimeframe', target: chart(c, 1), args: { timeframe: 'W' } }),
      { reply: 'Same on the right.' },
    ])
    captureRecords()
    const { say } = p.mount(...TWO(), { watchlists: LISTS })
    await say('tune the cadence on the left panel for me')
    await settled()
    const outcomes1 = recs.filter(r => r.outcome)
    expect(srv.bodies[0].conversationId ?? null).toBeNull()                       // a new chat: the browser had no id
    expect(outcomes1.length).toBeGreaterThan(0)
    expect(outcomes1.map(r => r.conversationId)).toEqual(outcomes1.map(() => 'ac_1'))   // the step event named it
    await say('give the other panel that same cadence')
    await settled()
    expect(srv.bodies[1].conversationId).toBe('ac_1')
    expect(recs.every(r => r.conversationId === 'ac_1')).toBe(true)
  }, 30000)

  it('FALSE SUCCESS: the server\'s Not-done line for a refused step follows the model\'s reply and is recorded', async () => {
    srv = installStepServer(p, [
      (c) => ({ action: 'chart.setTimeframe', target: chart(c, 0), args: { timeframe: 'W' } }),
      (c) => ({ action: 'chart.setTimeframe', target: chart(c, 1), args: { timeframe: '7' } }),
      (c) => ({ reply: 'Both charts are now weekly and 7-minute.', not_done: [`Not done: Change one chart's timeframe — ${c.results[1].refusal}`] }),
    ])
    captureRecords()
    const { say } = p.mount(...TWO(), { watchlists: LISTS })
    const out = await say('retune the cadence on both panels for me')
    await settled()
    expect(srv.results.map(r => r.status)).toEqual(['done', 'refused'])
    const line = `Not done: Change one chart's timeframe — ${srv.results[1].refusal}`
    expect(out).toContain('Both charts are now weekly and 7-minute.')
    expect(out).toContain(line)
    expect(out.indexOf(line)).toBeGreaterThan(out.indexOf('Both charts are now weekly and 7-minute.'))
    expect(recs.filter(r => r.outcomeData?.kind === 'not-done').map(r => r.outcome)).toEqual([line])
  }, 30000)

  it('NOT DONE: v1\'s fixed "Not done: I can\'t send email" line is added on v2 and recorded; a plain request gets none', async () => {
    srv = installStepServer(p, [
      (c) => ({ action: 'chart.setTimeframe', target: chart(c, 0), args: { timeframe: 'W' } }),
      { reply: 'Weekly.' },
      (c) => ({ action: 'chart.setTimeframe', target: chart(c, 1), args: { timeframe: 'W' } }),
      { reply: 'Weekly too.' },
      { reply: 'Cadence notes stay in UCT.' },
    ])
    captureRecords()
    const { say } = p.mount(...TWO(), { watchlists: LISTS })
    const out = await say('tune the cadence on the left panel and email me a screenshot of it')
    await settled()
    expect(out).toContain('Weekly.')
    expect(out).toMatch(EMAIL)
    expect(recs.filter(r => r.outcomeData?.kind === 'not-done')).toHaveLength(1)
    const out2 = await say('give the other panel that same cadence')
    await settled()
    expect(out2).toContain('Weekly too.')
    expect(out2).not.toMatch(/Not done:/)
    expect(recs.filter(r => r.outcomeData?.kind === 'not-done')).toHaveLength(1)
    // a2x-08 (12-09, rule changed by the coordinator; was "an answer-only turn gets no fixed line"): a turn that planned
    // NOTHING is v1's 'answer' — its prose is kept, and the part its words ask for that no action can do still gets the fixed
    // line after it, recorded (strict parity with v1; agentTradeRefusal.test.jsx holds the parity table)
    const out3 = await say('could you email me the cadence notes for that panel')
    await settled()
    expect(out3).toContain('Cadence notes stay in UCT.')
    expect(out3).toMatch(EMAIL)
    expect(out3.search(EMAIL)).toBeGreaterThan(out3.indexOf('Cadence notes stay in UCT.'))
    expect(recs.filter(r => r.outcomeData?.kind === 'not-done')).toHaveLength(2)
  }, 30000)

  it('VERIFIED COMPLETION: a step reported done whose change the board does not show gets a Not-done line before the turn ends', async () => {
    srv = installStepServer(p, [
      (c) => ({ action: 'chart.setTimeframe', target: chart(c, 0), args: { timeframe: 'W' } }),
      (c) => {
        // the change did not stick (the chart reverted after its receipt): the board no longer shows what the step claimed
        c.board.state.widgets.find(w => w.id === 'cl').opts.tf = 'D'
        return { reply: 'The left panel is weekly now.' }
      },
      (c) => ({ action: 'chart.setTimeframe', target: chart(c, 1), args: { timeframe: 'W' } }),
      { reply: 'The right panel is weekly now.' },
    ])
    captureRecords()
    const { say, board } = p.mount(...TWO(), { watchlists: LISTS })
    srv.board = board
    const out = await say('tune the cadence on the left panel for me')
    await settled()
    expect(srv.results.map(r => r.status)).toEqual(['done'])
    expect(out).toContain('The left panel is weekly now.')
    expect(atReadBack.length).toBeGreaterThan(0)
    expect(atReadBack[atReadBack.length - 1]).not.toContain('The left panel is weekly now.')   // read back before the reply
    const miss = /Not done: .+ — the board doesn.t show it\./
    expect(out).toMatch(miss)
    expect(out.search(miss)).toBeGreaterThan(out.indexOf('The left panel is weekly now.'))
    expect(recs.filter(r => r.outcomeData?.kind === 'not-done').map(r => r.outcome).join(' ')).toMatch(miss)
    // a step whose change IS on the board: no line
    const out2 = await say('give the other panel that same cadence')
    await settled()
    expect(out2).toContain('The right panel is weekly now.')
    expect(out2).not.toMatch(/Not done:/)
  }, 30000)

  it('VERIFIED COMPLETION (coverage): a scale change the board does not show is a Not-done line; one it shows is not', async () => {
    let saved = null
    srv = installStepServer(p, [
      (c) => { saved = JSON.parse(JSON.stringify(c.board.state.widgets.find(w => w.id === 'cl').opts.settings || null)); return { action: 'chart.setScale', target: chart(c, 0), args: { scale: 'log' } } },
      (c) => { c.board.state.widgets.find(w => w.id === 'cl').opts.settings = saved; return { reply: 'Log scale on the left.' } },   // reverted
      (c) => ({ action: 'chart.setScale', target: chart(c, 1), args: { scale: 'log' } }),
      { reply: 'Log scale on the right.' },                                                                                          // stuck
    ])
    const { say, board } = p.mount(...TWO(), { watchlists: LISTS })
    srv.board = board
    const out = await say('give the left panel a logarithmic price axis for me')
    await settled()
    expect(srv.results.map(r => r.status)).toEqual(['done'])
    expect(out).toMatch(/Not done: .+ — the board doesn.t show it\./)
    const out2 = await say('give the right panel a logarithmic price axis for me')
    await settled()
    expect(out2).toContain('Log scale on the right.')
    expect(out2).not.toMatch(/Not done:/)
  }, 30000)

  it('VERIFIED COMPLETION (coverage): a chart grid that landed gets no Not-done line; one the board lost gets one', async () => {
    const boardRef = (c) => [].concat(c.body.context.board || [])[0]?.ref
    const args = { symbols: ['SPY', 'QQQ'], timeframe: null, layout: null, new_charts: null, watchlist: null, replace: null }
    let saved = null
    srv = installStepServer(p, [
      (c) => ({ action: 'chartGrid.set', target: boardRef(c), args }),
      { reply: 'SPY and QQQ side by side.' },                                                                                  // stuck
      (c) => { saved = JSON.parse(JSON.stringify({ widgets: c.board.state.widgets, groupSyms: c.board.state.groupSyms })); return { action: 'chartGrid.set', target: boardRef(c), args: { ...args, symbols: ['IWM', 'DIA'] } } },
      (c) => { Object.assign(c.board.state, saved); return { reply: 'IWM and DIA side by side.' } },                                 // reverted
    ])
    const { say, board } = p.mount(...TWO(), { watchlists: LISTS })
    srv.board = board
    const out = await say('replace both charts with the index pair for me')
    await settled()
    expect(srv.results.map(r => [r.status, r.refusal || null])).toEqual([['done', null]])
    expect(out).toContain('SPY and QQQ side by side.')
    expect(out).not.toMatch(/Not done:/)
    const out2 = await say('now replace both charts with the small and blue chip pair')
    await settled()
    expect(srv.results.map(r => r.status)).toEqual(['done', 'done'])
    expect(out2).toMatch(/Not done: .+ — the board doesn.t show it\./)
  }, 30000)

  describe('VERIFIED COMPLETION: an APPROVED card is read back; a declined one never is', () => {
    const boardRef = (c) => [].concat(c.body.context.board || [])[0]?.ref
    const gridStep = (symbols) => (c) => ({ action: 'chartGrid.set', target: boardRef(c), mode: 'propose',
      args: { symbols, timeframe: null, layout: null, new_charts: null, watchlist: null, replace: 'charts' } })
    const MISS = /Not done: .+ — the board doesn.t show it\./

    it('approved and STUCK: no line; approved and REVERTED before the reply: a Not-done line, read back before the reply', async () => {
      let saved = null
      srv = installStepServer(p, [
        gridStep(['SPY', 'QQQ']),
        { reply: 'SPY and QQQ are up.' },                                                                  // stuck
        (c) => { saved = JSON.parse(JSON.stringify({ widgets: c.board.state.widgets, groupSyms: c.board.state.groupSyms })); return gridStep(['IWM', 'DIA'])(c) },
        (c) => { Object.assign(c.board.state, saved); return { reply: 'IWM and DIA are up.' } },          // reverted after the card ran
      ])
      const { say, board } = p.mount(...TWO(), { watchlists: LISTS })
      srv.board = board
      await say('replace both charts with the index pair for me')
      await settled()
      expect(p.proposals()).toHaveLength(1)
      const n0 = atReadBack.length
      const out = await say('do it')
      await settled()
      expect(srv.resumes.map(r => r.status)).toEqual(['done'])
      expect(atReadBack.length).toBeGreaterThan(n0)                                                       // the approved card was read back
      expect(out).toContain('SPY and QQQ are up.')
      expect(out).not.toMatch(/Not done:/)
      await say('now replace both charts with the small and blue chip pair')
      await settled()
      const n1 = atReadBack.length
      const out2 = await say('do it')
      await settled()
      expect(srv.resumes.map(r => r.status)).toEqual(['done', 'done'])
      expect(atReadBack.length).toBeGreaterThan(n1)
      expect(atReadBack[atReadBack.length - 1]).not.toContain('IWM and DIA are up.')                   // before the reply
      expect(out2).toMatch(MISS)
    }, 40000)

    it('the paused stream ended in an error (the runner dropped the turn): the approved card is still read back', async () => {
      let saved = null
      srv = installStepServer(p, [
        (c) => { saved = JSON.parse(JSON.stringify({ widgets: c.board.state.widgets, groupSyms: c.board.state.groupSyms })); return gridStep(['SPY', 'QQQ'])(c) },
        (c) => { Object.assign(c.board.state, saved); return { reply: 'SPY and QQQ are up.' } },          // reverted after the card ran
      ], { pauseError: true })
      const { say, board } = p.mount(...TWO(), { watchlists: LISTS })
      srv.board = board
      await say('replace both charts with the index pair for me')
      await settled()
      expect(p.proposals()).toHaveLength(1)
      const out = await say('do it')
      await settled()
      expect(srv.resumes.map(r => r.status)).toEqual(['done'])
      expect(out).toMatch(MISS)
    }, 40000)

    it('DECLINED: the card is never read back or listed', async () => {
      srv = installStepServer(p, [
        gridStep(['SPY', 'QQQ']),
        { reply: 'Left as it was.' },
      ])
      const { say, board } = p.mount(...TWO(), { watchlists: LISTS })
      srv.board = board
      await say('replace both charts with the index pair for me')
      await settled()
      expect(p.proposals()).toHaveLength(1)
      const n0 = atReadBack.length
      const out = await say('no')
      await settled()
      expect(srv.resumes.map(r => r.status)).toEqual(['refused'])
      expect(atReadBack.length).toBe(n0)
      expect(out).toContain('Left as it was.')
      expect(out).not.toMatch(/Not done:/)
    }, 30000)
  })

  it('a card resumed by a runner that no longer holds the turn keeps its step log and board snapshot (resumedTurn)', () => {
    const log = [{ action: 'chart.setScale', target: 'c1', args: { scale: 'log' } }]
    const before = new Map([['c1', new Set()]])
    const t = resumedTurn({ turnId: 'v2_x', changeSteps: 1, undoBefore: [], stepLog: log, before }, {})
    expect(t.stepLog).toBe(log)
    expect(t.before).toBe(before)
    expect(resumedTurn({ turnId: 'v2_y', changeSteps: 1, undoBefore: [] }, {}).stepLog).toBeUndefined()
  })
})
