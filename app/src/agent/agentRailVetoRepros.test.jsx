// ⛔ RAIL VETOES OF A CORRECT PLAN (AUDIT correct-plan replays 12-08; synthetic repros: the sealed items are never copied). Each
// row plays the CORRECT plan through the real panel (scripted model, no paid call) and asserts what landed; each fix is a CLASS
// (its comment says which), with a safety row beside it that the same rail still stops.
//   A1 (v1+v2) the board-coverage check (chartRail D23) reads tickers going into a LIST as chart requests → railStructure.listedTickers
//   A2 (v1+v2) "both top charts … and an RSI on the right bottom one": F5 (authoring, both planners) and the unnamed count card
//              (v1) read the plural as the add's / the whole plan's → the plan's own targets decide (structural)
//   P3 (v1+v2) removing what the PREVIOUS turn added is refused as destroying member state → railStructure.forStateRail
//   A3 / P1 (v1) word-reading rails (deictic, unnamed, unplaced position, a correction of the previous turn) ask over a fully
//              targeted plan → R1 "challenge, don't veto" (UCT_AGENT_RAIL_REPAIR_ENABLED, admin, default OFF): ONE reroute with
//              the rail's finding; the model re-sending the same targets runs; anything else keeps today's ask
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, screen } from '@testing-library/react'
import { registerCatalog } from './qa/capabilityRegression/testing/registry'
import { pinClock } from './qa/capabilityRegression/testing/clock'
import { mountCase, faithful, refusals, resolveOps } from './qa/capabilityRegression/testing/harness'
import { _resetAgentConfig, loadAgentConfig } from './agentClient'
import { screenModelOps } from './capabilities/indicatorAuthoring'
import { spatialConstraints } from './spatialCheck'

pinClock()
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await registerCatalog()
afterEach(() => { vi.restoreAllMocks(); cleanup() })

const said = () => { try { return screen.getByTestId('agent-transcript').textContent.replace(/\s+/g, ' ') } catch { return '' } }
const last = (words) => { const s = said(); const at = s.lastIndexOf(words); return at >= 0 ? s.slice(at + words.length) : s.slice(-300) }
const listSyms = (m, name) => (m.board.state.server?.lists || []).find(l => l.name === name)?.items?.map(i => i.sym) || []
const symOf = (m, id) => m.board.state.groupSyms?.[`N:${id}`]
const tfOf = (m, id) => m.board.state.widgets.find(x => x.id === id)?.opts?.tf ?? null
const rsiOn = (m, id) => JSON.stringify(m.board.state.widgets.find(x => x.id === id)?.opts?.settings || '').includes('rsi')
const turnsOf = (m) => m.p.st.calls.filter(c => c[1] === '/api/agent/turn')
const TF = (c, tf) => ({ action: 'chart.setTimeframe', target: c, args: { timeframe: tf } })
const RSI = (c) => ({ action: 'indicator.add', target: `ixe:${c}`, args: { defId: 'rsi', inputs: null } })
const WL_ADD = (syms) => ({ action: 'watchlist.add', target: '$watchlists[0]', args: { symbols: syms } })
const WL_REMOVE = (syms) => ({ action: 'watchlist.remove', target: '$watchlists[0]', args: { symbols: syms } })

/** the R1 flag as the server serves it to an admin (rail_repair: true); the harness's own config otherwise */
function railRepairOn() {
  const f0 = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const r = await f0(url, init)
    if (!String(url).endsWith('/api/agent/config')) return r
    const j = await r.clone().json()
    return new Response(JSON.stringify({ ...j, rail_repair: true }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  _resetAgentConfig()
}
/** v1: each turn [words, ops (the scripted model's plan), extra plans (later answers: a challenge's second call)] */
async function playV1(board, turns, { railRepair = false } = {}) {
  const m = mountCase(board, {})
  if (railRepair) { railRepairOn(); await loadAgentConfig() }
  for (const [words, ops, extra = []] of turns) {
    if (ops) m.p.st.envelopes.push(faithful(m.p, { ops }))
    for (const e of extra) m.p.st.envelopes.push(faithful(m.p, { ops: e }))
    await m.say(words)
    await m.p.idle()
  }
  return m
}
// planner v2 (the scripted STEP-1 server, as agentPlannerV2Parity): one response per turn, its steps' modes from the manifest
const v2Mode = (e) => (e.query ? 'query' : (e.risk === 'confirm' || e.reversible === false) ? 'propose' : 'apply')
function v2Items(ops) {
  return [(c) => {
    const offered = new Map((c.body?.capabilities || []).map(e => [e.name, e]))
    const steps = ops.map(o => { const [r] = resolveOps([{ ...o, args: o.args || {} }], c.body); const e = offered.get(o.action); return e ? { action: o.action, target: r.target, args: r.args, mode: v2Mode(e) } : null })
    if (steps.some(x => !x)) return { reply: '«not offered»' }
    return steps.length > 1 && steps.every(x => x.mode === 'apply') ? { group: steps } : steps[0]
  }, { reply: '' }]
}
async function playV2(board, turns) {
  const script = turns.flatMap(([, ops]) => v2Items(ops))
  const m = mountCase(board, { stepScript: Array.from({ length: 64 }, (_, i) => script[i] || { reply: '' }) })
  _resetAgentConfig(); await loadAgentConfig()
  for (const [words] of turns) { await m.say(words); await m.p.idle() }
  return m
}

// ── A1 ──
const A1 = 'put AAPL and AMD on my Momentum list and show AAPL on the chart'
const A1_OPS = [WL_ADD(['AAPL', 'AMD']), { action: 'chart.setSymbol', target: '$charts[0]', args: { symbol: 'AAPL' } }]
describe('A1: tickers the plan puts into a LIST the words name are a list request, never a chart request', () => {
  it('v1: both listed, AAPL charted, nothing refused', async () => {
    const m = await playV1('WATCH', [[A1, A1_OPS]])
    expect(last(A1)).not.toMatch(/off your board/)
    expect(listSyms(m, 'Momentum')).toEqual(expect.arrayContaining(['AAPL', 'AMD']))
    expect(symOf(m, 'c1')).toBe('AAPL')
    expect(refusals().length).toBe(0)
  }, 60000)
  it('v2: the same', async () => {
    const m = await playV2('WATCH', [[A1, A1_OPS]])
    expect(last(A1)).not.toMatch(/off your board/)
    expect(listSyms(m, 'Momentum')).toEqual(expect.arrayContaining(['AAPL', 'AMD']))
    expect(symOf(m, 'c1')).toBe('AAPL')
  }, 60000)
  it('SAFETY: a ticker put on a list the words never name still counts as asked for on the board', async () => {
    const w = 'show me AAPL and AMD'
    const m = await playV1('WATCH', [[w, [WL_ADD(['AMD']), { action: 'chart.setSymbol', target: '$charts[0]', args: { symbol: 'AAPL' } }]]])
    expect(last(w)).toMatch(/off your board/)
    expect(listSyms(m, 'Momentum')).not.toContain('AMD')
  }, 60000)
})

// ── A2 ──
const A2 = 'set both top charts to weekly and put an RSI on the right bottom one'
const A2_OPS = [TF('c1', 'W'), TF('c2', 'W'), RSI('c4')]
describe('A2: a plural the plan\'s other chart changes cover is theirs, not the add\'s or the whole plan\'s', () => {
  it('v1: both top charts weekly, the RSI on the right bottom one; no question, no card', async () => {
    const m = await playV1('FOUR', [[A2, A2_OPS]])
    const s = last(A2)
    expect(s, s).not.toMatch(/Which two charts|You said 2 charts/)
    expect([tfOf(m, 'c1'), tfOf(m, 'c2'), tfOf(m, 'c3')]).toEqual(['W', 'W', null])
    expect(rsiOn(m, 'c4')).toBe(true)
    expect(screen.queryAllByTestId('agent-proposal').length).toBe(0)
  }, 60000)
  it('v2: the same (the turn no longer ends with nothing planned)', async () => {
    const m = await playV2('FOUR', [[A2, A2_OPS]])
    expect(last(A2)).not.toMatch(/Which two charts/)
    expect([tfOf(m, 'c1'), tfOf(m, 'c2')]).toEqual(['W', 'W'])
    expect(rsiOn(m, 'c4')).toBe(true)
  }, 60000)
  // (unit: a panel sentence of this shape is taken by the instant path before any plan; F5 itself is judged directly)
  const host2 = { charts: { list: () => [{ ref: 'c1', symbol: 'NVDA', label: 'Chart (NVDA)' }, { ref: 'c2', symbol: 'AMD', label: 'Chart (AMD)' }] } }
  it('SAFETY (F5 unit): "an RSI on both charts" with the add on only ONE of the charts the plan changes is still asked', () => {
    const r = screenModelOps(host2, [RSI('c1'), TF('c1', 'W'), TF('c2', 'W')], 'put an RSI on both charts and make them weekly')
    expect(r.ask?.text).toBe('Which two charts should it go on?')
    expect(r.ops).toEqual([])
  })
  it('F5 unit: the plural the OTHER changes cover is theirs (A2 shape on two charts + a third)', () => {
    const host4 = { charts: { list: () => ['c1', 'c2', 'c3', 'c4'].map(ref => ({ ref, symbol: ref, label: ref })) } }
    const r = screenModelOps(host4, A2_OPS, A2)
    expect(r.ask).toBeUndefined()
    expect(r.ops.length).toBe(3)
  })
})

// ── P3 ──
const P3 = [['please put Advanced Micro Devices into the Momentum watchlist for me', [WL_ADD(['AMD'])]],
  ['actually I changed my mind about that one, drop it from there again', [WL_REMOVE(['AMD'])]]]
describe('P3: removing what the PREVIOUS turn itself added destroys nothing the member had', () => {
  it('v1: AMD added, then removed again', async () => {
    const m = await playV1('WATCH', P3)
    expect(last(P3[1][0])).toMatch(/Removed AMD/)
    expect(listSyms(m, 'Momentum')).toEqual(['NVDA', 'TSLA'])
  }, 60000)
  it('v2: the same', async () => {
    const m = await playV2('WATCH', P3)
    expect(listSyms(m, 'Momentum')).toEqual(['NVDA', 'TSLA'])
  }, 60000)
  it('SAFETY: a symbol the member already had (TSLA) is still protected after the previous turn added another', async () => {
    const w = 'actually I changed my mind, drop that from there again'
    const m = await playV1('WATCH', [P3[0], [w, [WL_REMOVE(['TSLA'])]]])
    expect(last(w)).toMatch(/you didn’t ask for that/)
    expect(listSyms(m, 'Momentum')).toContain('TSLA')
  }, 60000)
})

// ── A3 / P1: R1 challenge ──
const R1_ROWS = [
  ['A3 diagonal', 'FOUR', [['make the chart across from the SPY chart weekly', [TF('c4', 'W')]]], (m) => tfOf(m, 'c4') === 'W' && tfOf(m, 'c1') === null],
  ['A3 ordinals', 'FOUR', [['set the first chart to weekly and the second chart to hourly', [TF('c1', 'W'), TF('c2', '60')]]], (m) => tfOf(m, 'c1') === 'W' && tfOf(m, 'c2') === '60'],
  ['P1 to-its-right', 'FOUR', [['make the SPY chart weekly', null], ['and the one to its right too', [TF('c2', 'W')]]], (m) => tfOf(m, 'c1') === 'W' && tfOf(m, 'c2') === 'W'],
]
const challenged = (rows) => rows.map(([w, ops], i) => [w, ops, i === rows.length - 1 ? [ops] : []])
describe('A3 / P1 (v1): R1 "challenge, don\'t veto" (UCT_AGENT_RAIL_REPAIR_ENABLED)', () => {
  for (const [id, board, turns, landed] of R1_ROWS) {
    it(`${id} · flag OFF: today's question or card, nothing written, no extra call`, async () => {
      const m = await playV1(board, turns)
      expect(landed(m), last(turns[turns.length - 1][0])).toBe(false)
      expect(turnsOf(m).length).toBe(turns.filter(t => t[1]).length)       // (the first P1 turn is the instant path's: no model call)
    }, 60000)
    it(`${id} · flag ON: ONE challenge (a reroute carrying the rail's finding), the model keeps its targets, the plan runs`, async () => {
      const m = await playV1(board, challenged(turns), { railRepair: true })
      const ch = turnsOf(m).filter(c => c[2]?.repair)
      expect(ch.length, last(turns[turns.length - 1][0])).toBe(1)
      expect(ch[0][2].reroute).toBe(true)
      expect(ch[0][2].repair.errors[0]).toMatch(/^(UCT could not|Several charts|The request names)/)
      expect(landed(m), last(turns[turns.length - 1][0])).toBe(true)
    }, 60000)
  }
  it('flag ON · the model CHANGES its plan when challenged: today\'s question stands, nothing written', async () => {
    const w = 'make the chart across from the SPY chart weekly'
    const m = await playV1('FOUR', [[w, [TF('c4', 'W')], [[TF('c3', 'W')]]]], { railRepair: true })
    expect(turnsOf(m).filter(c => c[2]?.repair).length).toBe(1)
    expect([tfOf(m, 'c3'), tfOf(m, 'c4')]).toEqual([null, null])
  }, 60000)
  it('SAFETY · flag ON: a PLACED position the plan violates (not a chart the previous turn changed) is asked, never challenged', async () => {
    const w = 'change the bottom two charts to hourly'
    const m = await playV1('FOUR', [[w, [TF('c1', '60'), TF('c2', '60')], [[TF('c1', '60'), TF('c2', '60')]]]], { railRepair: true })
    expect(turnsOf(m).filter(c => c[2]?.repair).length).toBe(0)
    expect([tfOf(m, 'c1'), tfOf(m, 'c2')]).toEqual([null, null])
  }, 60000)
})

// ── KNOWN GAPS (reported, not fixed here; each fails in its recorded way, so a fix turns it red) ──
describe('KNOWN GAPS', () => {
  it('P1 "I meant QQQ, not SPY" (set QQQ, re-set SPY): with the flag ON the word rails let it through, but the EXCLUSION gate (a safety rail: "not SPY" placed) leaves SPY out and cards the rest', async () => {
    const m = await playV1('FOUR', [['make the SPY chart weekly', null], ['I meant QQQ, not SPY', [TF('c2', 'W'), TF('c1', 'D')], [[TF('c2', 'W'), TF('c1', 'D')]]]], { railRepair: true })
    expect(turnsOf(m).filter(c => c[2]?.repair).length).toBe(1)
    expect(last('I meant QQQ, not SPY')).toMatch(/I left part of this out/)
    expect(tfOf(m, 'c1')).toBe('W')
  }, 60000)
})

// ── GAP 1 (AUDIT ruling 12-09): the position reader read "<scope word> but ONLY …" as an exclusion ("these charts but only make
// the left one weekly" → the LEFT chart ruled out). spatialCheck.exceptForm no longer turns a "but" followed by "only" into
// "except"; every real exclusion ("except / but not / all … but the left one") still rules the left chart OUT ──
describe('GAP 1: "<scope> but only …" is a restriction of one clause, never an exclusion', () => {
  const two = [{ ref: 'c1', symbol: 'NVDA', label: 'Chart (NVDA)', cell: { x: 0, y: 0, w: 12, h: 20 } }, { ref: 'c2', symbol: 'AMD', label: 'Chart (AMD)', cell: { x: 12, y: 0, w: 12, h: 20 } }]
  const excluded = (t) => [...spatialConstraints(t, two, null, {}).excluded]
  it('the construction excludes nothing', () => {
    expect(excluded('put an RSI on both of these charts but only make the left one weekly')).toEqual([])
    expect(excluded('add an RSI to these charts but only switch the left one to weekly')).toEqual([])
  })
  it('PINNED: the real exclusions still rule the left chart OUT', () => {
    for (const t of ['make every chart weekly except the left one', 'make both charts weekly but not the left one',
      'put an RSI on all charts but the left one', 'make these charts weekly but not the left one']) expect(excluded(t), t).toEqual(['c1'])
  })
  it('panel (v1, flag ON): the RSI on both, the left one weekly — the plan runs (challenged at most once, never refused)', async () => {
    const w = 'put an RSI on both of these charts but only make the left one weekly'
    const ops = [RSI('c1'), RSI('c2'), TF('c1', 'W')]
    const m = await playV1('TWO', [[w, ops, [ops]]], { railRepair: true })
    expect(rsiOn(m, 'c1') && rsiOn(m, 'c2') && tfOf(m, 'c1') === 'W' && tfOf(m, 'c2') === null, last(w)).toBe(true)
  }, 60000)
})
