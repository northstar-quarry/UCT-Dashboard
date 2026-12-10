// V2 TARGET CHECK — AUDIT-2 HOLD pins (12-08): the fail-closed paths (T7 a ticker rail that cannot be read, T8 a rail that THROWS:
// each refuses the step as HARD, never runs it), the challenge bookkeeping (T4), the one-chart (T9) and subject (T10) pass-throughs,
// a click (T12) / a subject (T13) / an exclusion place (T18) are references (SOFT, never HARD), candidates never hold a written chart
// (T17), and the config reader's on-values are exactly "apply" / "card" (T20).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, ONE, TWO, FOUR } from './testing/panelHarness'
import { installStepServer } from './testing/stepServer'
import * as agentClient from './agentClient'

const sw = vi.hoisted(() => ({ tickerThrows: false, unnamedThrows: false }))
vi.mock('./deixis', async (importOriginal) => {
  const m = await importOriginal()
  return {
    ...m,
    targetTickerConflict: (...a) => { if (sw.tickerThrows) throw new Error('ticker rail broke'); return m.targetTickerConflict(...a) },
    screenUnnamedTargets: (...a) => { if (sw.unnamedThrows) throw new Error('unnamed rail broke'); return m.screenUnnamedTargets(...a) },
  }
})
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

let p, srv
beforeEach(() => { sw.tickerThrows = false; sw.unnamedThrows = false; agentClient._resetAgentConfig(); p = setupPanel() })
afterEach(() => { srv?.uninstall?.(); vi.restoreAllMocks(); cleanup() })

const on = (mode = 'card') => vi.spyOn(agentClient, 'serverV2TargetCheck').mockImplementation(() => mode)
const refOf = (c, sym, n = 0) => c.body.context.charts.filter(x => String(x.label || '').includes(`(${sym})`))[n]?.ref
const refAt = (c, i) => c.body.context.charts[i].ref
const settled = async () => { await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 }) }
const tf = (target, timeframe = 'W') => ({ action: 'chart.setTimeframe', target, args: { timeframe } })
const statuses = () => srv.results.map(r => r.status)
const refusals = () => srv.results.map(r => r.refusal || '')
const realRef = (h, sym) => h.charts.list().find(c => String(c.symbol).toUpperCase() === sym)?.ref

describe('fail closed (BLOCKING)', () => {
  it('baseline: the click names the chart, the step on it runs', async () => {
    on()
    srv = installStepServer(p, [(c) => tf(refOf(c, 'AMD')), { reply: 'ok' }])
    const { say, h } = p.mount(...TWO())
    p.select(realRef(h, 'AMD'))
    await say('retune this panel for me')
    await settled()
    expect(statuses()).toEqual(['done'])
  }, 30000)
  it('T7: the ticker rail cannot be read → HARD refusal, the step never runs', async () => {
    on()
    srv = installStepServer(p, [(c) => tf(refOf(c, 'AMD')), (c) => tf(refOf(c, 'AMD')), { reply: 'ok' }])
    const { say, h } = p.mount(...TWO())
    p.select(realRef(h, 'AMD'))
    sw.tickerThrows = true
    await say('retune this panel for me')
    await settled()
    expect(statuses()).toEqual(['refused', 'refused'])                  // an insist is refused too: HARD
    expect(refusals()[0]).toContain('could not check which chart')
  }, 30000)
  it('T8: a rail THROWS → HARD refusal, the step never runs', async () => {
    on()
    srv = installStepServer(p, [(c) => tf(refOf(c, 'AMD')), (c) => tf(refOf(c, 'AMD')), { reply: 'ok' }])
    const { say, h } = p.mount(...TWO())
    p.select(realRef(h, 'AMD'))
    sw.unnamedThrows = true
    await say('retune this panel for me')
    await settled()
    expect(statuses()).toEqual(['refused', 'refused'])
  }, 30000)
})

describe('bookkeeping and pass-throughs', () => {
  it('T4: an INSISTED step does not use up a challenge — a new objection after it gets its own challenge, not the cap', async () => {
    on('apply')
    srv = installStepServer(p, [(c) => tf(refAt(c, 0)), (c) => tf(refAt(c, 0)), (c) => tf(refAt(c, 1)), { reply: 'ok' }])
    const { say } = p.mount(...TWO('NVDA', 'NVDA'))
    await say('retune the NVDA panel for me')
    await settled()
    expect(statuses()).toEqual(['refused', 'done', 'refused'])
    expect(refusals()[2]).not.toContain('no more target retries')
    expect(refusals()[2]).toContain('Calling this same step again')
  }, 30000)
  it('T4b: a HARD objection insisted on does not use up a challenge either — a SOFT one after it gets its own challenge', async () => {
    on()
    srv = installStepServer(p, [(c) => tf(refOf(c, 'QQQ')), (c) => tf(refOf(c, 'QQQ')),
      (c) => ({ group: [tf(refOf(c, 'SPY')), tf(refOf(c, 'QQQ'))] }), { reply: 'ok' }])
    const { say } = p.mount(...FOUR())
    await say('retune the SPY panel for me')
    await settled()
    expect(statuses().slice(0, 2)).toEqual(['refused', 'refused'])
    expect(refusals()[0]).toContain('the member named')                 // HARD (unique ticker on another chart)
    expect(refusals()[2]).not.toContain('no more target retries')       // the soft group still gets its own challenge
    expect(refusals()[2]).toContain('Calling this same step again')
  }, 30000)
  it('T9: a one-chart board with words naming nothing → no objection, the step runs', async () => {
    on()
    srv = installStepServer(p, [(c) => tf(refAt(c, 0)), { reply: 'ok' }])
    const { say } = p.mount(...ONE())
    await say('tune the cadence for me')
    await settled()
    expect(statuses()).toEqual(['done'])
  }, 30000)
  it('T9b: a one-chart board, the words name ANOTHER ticker ("the AAPL panel" on a QQQ board) → refused (HARD), as v1 asks', async () => {
    on()
    srv = installStepServer(p, [(c) => tf(refAt(c, 0)), (c) => tf(refAt(c, 0)), { reply: 'ok' }])
    const { say } = p.mount(...ONE('QQQ'))
    await say('retune the AAPL panel for me')
    await settled()
    expect(statuses()).toEqual(['refused', 'refused'])
  }, 30000)
  it('T10: the conversation subject with words that only point back ("make it …") → passes, runs', async () => {
    on()
    srv = installStepServer(p, [(c) => tf(refOf(c, 'AMD')), { reply: 'ok' }, (c) => tf(refOf(c, 'AMD'), 'M'), { reply: 'ok' }])
    const { say } = p.mount(...TWO())
    await say('retune the AMD panel for me')
    await settled()
    await say('retune it to a slower cadence please')
    await settled()
    expect(statuses()).toEqual(['done', 'done'])
  }, 30000)
})

describe('a reference that is not a named chart is SOFT, never HARD', () => {
  it('T12: a clicked chart, words naming nothing, the step on the OTHER chart → SOFT', async () => {
    on()
    srv = installStepServer(p, [(c) => tf(refOf(c, 'NVDA')), { reply: 'ok' }])
    const { say, h } = p.mount(...TWO())
    p.select(realRef(h, 'AMD'))
    await say('tune the cadence for me')
    await settled()
    expect(statuses()).toEqual(['refused'])
    expect(refusals()[0]).not.toContain('did not refer')
  }, 30000)
  it('T13: a conversation subject, words naming nothing, the step on the OTHER chart → SOFT', async () => {
    on()
    srv = installStepServer(p, [(c) => tf(refOf(c, 'AMD')), { reply: 'ok' }, (c) => tf(refOf(c, 'NVDA'), 'M'), { reply: 'ok' }])
    const { say } = p.mount(...TWO())
    await say('retune the AMD panel for me')
    await settled()
    await say('tune the cadence for me')
    await settled()
    expect(statuses()[1]).toBe('refused')
    expect(refusals()[1]).not.toContain('did not refer')
  }, 30000)
  it('T18: an EXCLUSION place ("every panel except the top left one"), the step on the excluded chart → SOFT', async () => {
    on()
    srv = installStepServer(p, [(c) => tf(refAt(c, 0)), { reply: 'ok' }])
    const { say } = p.mount(...FOUR())
    await say('retune every panel except the top left one')
    await settled()
    expect(statuses()[0]).toBe('refused')
    expect(refusals()[0]).not.toContain('did not refer')
  }, 30000)
})

describe('T14: the pass-through is EXACT — words that ground the write AND name another chart are checked', () => {
  it('"retune the left panel and the AMD panel", one step on the left chart only → challenged (SOFT), not passed through', async () => {
    on()
    srv = installStepServer(p, [(c) => tf(refOf(c, 'NVDA')), { reply: 'ok' }])
    const { say } = p.mount(...TWO())
    await say('retune the left panel and the AMD panel')
    await settled()
    expect(statuses()).toEqual(['refused'])
    expect(refusals()[0]).not.toContain('did not refer')
    // SOFT (a chart the words name IS written): never the HARD unique-ticker refusal
    expect(refusals()[0]).not.toContain('will not run')
    expect(refusals()[0]).toContain('Calling this same step again')
  }, 30000)
})

describe('T17: the candidates the model reads never hold a chart the step wrote', () => {
  it('TWO_SAME: the step on one NVDA chart → the candidates name only the other', async () => {
    on()
    let wroteRef = null
    srv = installStepServer(p, [(c) => { wroteRef = refAt(c, 0); return tf(wroteRef) }, { reply: 'ok' }])
    const { say } = p.mount(...TWO('NVDA', 'NVDA'))
    await say('retune the NVDA panel for me')
    await settled()
    const r = refusals()[0]
    // (V2-GAPS-1210 (iii), 12-10: "the NVDA panel" names a ticker BOTH charts show, so no rail LOCATES a chart: only the rail that
    // asks fires, and its choices are options, not candidates. The objection says the words do not say which chart, and it never
    // offers the written chart as the one meant. Before 12-10 it said "point at <the other NVDA chart>", which the words never did)
    expect(r.startsWith("Target check: the member's words do not say which chart to change, and this step changes ")).toBe(true)
    expect(r).not.toContain('point at')
    const pointAt = (/point at (.*?), not /.exec(r) || [])[1] || ''
    expect(pointAt.split(', ').map(x => x.split(' ')[0])).not.toContain(wroteRef)
  }, 30000)
})

describe('T20: the config reader turns the check on ONLY for "apply" / "card" (the server sends the mode string)', () => {
  it.each([['apply', 'apply'], ['card', 'card'], ['yes', null], ['1', null], ['true', null], [true, null], [1, null], ['APPLY', null], [null, null]])('v2_target_check = %j → %j', async (val, want) => {
    agentClient._resetAgentConfig()
    const prev = globalThis.fetch
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ planner: 'v2', ...(val === null ? {} : { v2_target_check: val }) }), { status: 200, headers: { 'content-type': 'application/json' } }))
    try { await agentClient.loadAgentConfig() } finally { globalThis.fetch = prev }
    expect(agentClient.serverV2TargetCheck()).toBe(want)
  })
})

describe('T24: a step that writes NO chart never meets the chart rails', () => {
  it('FOUR board, a watchlist add with words naming no chart → runs, no challenge', async () => {
    on()
    srv = installStepServer(p, [(c) => ({ action: 'watchlist.add', target: (c.body.context.watchlists || [])[0]?.ref, args: { symbols: ['AAPL'] } }),
      (c) => tf(refAt(c, 0)), { reply: 'ok' }])
    const { say } = p.mount(...FOUR(), { watchlists: [{ id: 'wl1', name: 'Swing', symbols: ['MSFT'] }] })
    await say('tune my swing list for me')
    await settled()
    expect(statuses()[0]).toBe('done')
    // …and it used up no challenge: the chart step after it still gets the FIRST challenge's sentence, not the cap
    expect(refusals()[1]).not.toContain('no more target retries')
  }, 30000)
})

describe('T24b: words that point ("this stock") with a step that writes NO chart → the chart rails never judge it', () => {
  it('FOUR board, no click, "add this stock to my swing list", a watchlist add → runs (the chart check has nothing to check)', async () => {
    on()
    srv = installStepServer(p, [(c) => ({ action: 'watchlist.add', target: (c.body.context.watchlists || [])[0]?.ref, args: { symbols: ['SPY'] } }), { reply: 'ok' }])
    const { say } = p.mount(...FOUR(), { watchlists: [{ id: 'wl1', name: 'Swing', symbols: ['MSFT'] }] })
    await say('add this stock to my swing list')
    await settled()
    expect(statuses()).toEqual(['done'])
  }, 30000)
})

describe('a symbol the step WRITES is a destination, never a reference to a chart (AUDIT-2 12-08)', () => {
  const sym = (target, symbol) => ({ action: 'chart.setSymbol', target, args: { symbol } })
  it.each([
    ['switch to AAPL'], ['show me AAPL'], ['flip the panel over to AAPL for me'], ['retune this panel onto AAPL please'],
  ])('ONE (QQQ): "%s", setSymbol AAPL on the only chart → runs', async (msg) => {
    on()
    srv = installStepServer(p, [(c) => sym(refAt(c, 0), 'AAPL'), { reply: 'ok' }])
    const { say, board } = p.mount(...ONE('QQQ'))
    await say(msg)
    await settled()
    expect(srv.results.every(r => r.status === 'done')).toBe(true)
    expect(Object.values(board.state.groupSyms)).toContain('AAPL')
  }, 30000)
  it.each([
    ['change the QQQ chart to AAPL'], ['flip the QQQ panel over to AAPL for me'],
  ])('TWO (QQQ, AMD): "%s", setSymbol AAPL on the QQQ chart → runs', async (msg) => {
    on()
    srv = installStepServer(p, [(c) => sym(refOf(c, 'QQQ'), 'AAPL'), { reply: 'ok' }])
    const { say, board } = p.mount(...TWO('QQQ', 'AMD'))
    await say(msg)
    await settled()
    expect(srv.results.every(r => r.status === 'done')).toBe(true)
    expect(Object.values(board.state.groupSyms)).toContain('AAPL')
  }, 30000)
})
