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
import { cleanup, screen, fireEvent, waitFor } from '@testing-library/react'
import { registerCatalog } from './qa/capabilityRegression/testing/registry'
import { pinClock } from './qa/capabilityRegression/testing/clock'
import { mountCase, faithful, refusals, resolveOps, BOARDS } from './qa/capabilityRegression/testing/harness'
import { _resetAgentConfig, loadAgentConfig, serverRevertException, serverRailRepair } from './agentClient'
import { screenModelOps } from './capabilities/indicatorAuthoring'
import { spatialConstraints } from './spatialCheck'
import { previousTurnApplied, revertOps, forStateRail, excludedLine } from './railStructure'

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
function configOn(extra) {
  const f0 = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const r = await f0(url, init)
    if (!String(url).endsWith('/api/agent/config')) return r
    const j = await r.clone().json()
    return new Response(JSON.stringify({ ...j, ...extra }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  _resetAgentConfig()
}
const railRepairOn = () => configOn({ rail_repair: true })
/** v1: each turn [words, ops (the scripted model's plan), extra plans (later answers: a challenge's second call)] */
async function playV1(board, turns, { railRepair = false, revert = false } = {}) {
  const m = mountCase(board, {})
  if (railRepair || revert) { configOn({ ...(railRepair ? { rail_repair: true } : {}), ...(revert ? { revert_exception: true } : {}) }); await loadAgentConfig() }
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
// (AUDIT-2 B1, 12-09) the stated count excuses ONLY the action it covers; the add on another chart must be identified by the words on
// its own (named / a place the readers read / the subject — useAgent.wordsIdentify). The readers read "the bottom right chart"; they
// do NOT read the reversed "right bottom" (no reader has that order: a KNOWN-GAP, pinned below — teaching it is a phrase change).
const A2 = 'set both top charts to weekly and put an RSI on the bottom right chart'
const A2_RB = 'set both top charts to weekly and put an RSI on the right bottom one'
const A2_OPS = [TF('c1', 'W'), TF('c2', 'W'), RSI('c4')]
const optsA = (m, id) => JSON.stringify(m.board.state.widgets.find(x => x.id === id)?.opts || null)
describe('A2: a plural the plan’s other chart changes cover is theirs, not the add’s or the whole plan’s', () => {
  it('v1: both top charts weekly, the RSI on the bottom right chart; no question, no card', async () => {
    const m = await playV1('FOUR', [[A2, A2_OPS]])
    const s = last(A2)
    expect(s, s).not.toMatch(/Which two charts|You said 2 charts/)
    expect([tfOf(m, 'c1'), tfOf(m, 'c2'), tfOf(m, 'c3')]).toEqual(['W', 'W', null])
    expect(optsA(m, 'c4')).not.toBe(optsA(m, 'c3'))                                       // the RSI landed on c4 (c3 untouched)
    expect(screen.queryAllByTestId('agent-proposal').length).toBe(0)
  }, 60000)
  it('v2: the same (the turn no longer ends with nothing planned)', async () => {
    const m = await playV2('FOUR', [[A2, A2_OPS]])
    expect(last(A2)).not.toMatch(/Which two charts/)
    expect([tfOf(m, 'c1'), tfOf(m, 'c2')]).toEqual(['W', 'W'])
    expect(optsA(m, 'c4')).not.toBe(optsA(m, 'c3'))
  }, 60000)
  it('KNOWN-GAP (v1 + v2): "…the RIGHT BOTTOM one" — no reader reads that order, so the add is not identified: asked, nothing written', async () => {
    for (const play of [playV1, playV2]) {
      const m = await play('FOUR', [[A2_RB, A2_OPS]])
      expect(last(A2_RB)).toMatch(/Which two charts|You said 2 charts|check this first|Which chart/)
      expect([tfOf(m, 'c1'), tfOf(m, 'c2')]).toEqual([null, null])
      expect(optsA(m, 'c4')).toBe(optsA(m, 'c3'))
      cleanup()
    }
  }, 120000)
  // (unit: a panel sentence of this shape is taken by the instant path before any plan; F5 itself is judged directly)
  const host2 = { charts: { list: () => [{ ref: 'c1', symbol: 'NVDA', label: 'Chart (NVDA)' }, { ref: 'c2', symbol: 'AMD', label: 'Chart (AMD)' }] } }
  it('SAFETY (F5 unit): "an RSI on both charts" with the add on only ONE of the charts the plan changes is still asked', () => {
    const r = screenModelOps(host2, [RSI('c1'), TF('c1', 'W'), TF('c2', 'W')], 'put an RSI on both charts and make them weekly')
    expect(r.ask?.text).toBe('Which two charts should it go on?')
    expect(r.ops).toEqual([])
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

// ── GAP 2 (AUDIT ruling 12-09, T3): the exclusion gate's NARROW revert exception (UCT_AGENT_REVERT_EXCEPTION_ENABLED, admin, OFF).
// ONE op on an excluded chart passes only if (a) the IMMEDIATELY previous turn's RECEIPT shows the agent changed it, (b) the op
// restores that receipt's before-value, (c) nothing else touches that chart, (d) that change was not itself a revert ──
const SPY_W = ['make the SPY chart weekly', null]                                  // the instant path's change: a receipt, no model call
const MEANT = 'I meant QQQ, not SPY'
const MEANT_OPS = [TF('c2', 'W'), TF('c1', 'D')]
const both = { railRepair: true, revert: true }
describe('GAP 2: "I meant QQQ, not SPY" (set QQQ, re-set SPY)', () => {
  it('flags ON: QQQ weekly, SPY back to daily; nothing left out, the revert not in the dropped list', async () => {
    const m = await playV1('FOUR', [SPY_W, [MEANT, MEANT_OPS, [MEANT_OPS]]], both)
    expect([tfOf(m, 'c1'), tfOf(m, 'c2')], last(MEANT)).toEqual(['D', 'W'])
    expect(last(MEANT)).not.toMatch(/I left part of this out/)
  }, 60000)
  it('revert flag OFF (R1 on): the exclusion gate leaves SPY out and cards the rest, as before', async () => {
    const m = await playV1('FOUR', [SPY_W, [MEANT, MEANT_OPS, [MEANT_OPS]]], { railRepair: true })
    expect(last(MEANT)).toMatch(/I left part of this out/)
    expect(tfOf(m, 'c1')).toBe('W')
  }, 60000)
  it('(d) ping-pong: reverting a change that was itself a revert stays blocked', async () => {
    const back = 'no, I meant SPY after all, not QQQ'
    const backOps = [TF('c2', 'D'), TF('c1', 'W')]
    const m = await playV1('FOUR', [SPY_W, [MEANT, MEANT_OPS, [MEANT_OPS]], [back, backOps, [backOps]]], both)
    expect(last(back)).toMatch(/I left part of this out/)
    expect(tfOf(m, 'c2')).toBe('W')
  }, 60000)
})

// GAP 2 conditions, each pinned on the ONE shared predicate (unit: the word rails before the gate would hide a panel row)
describe('GAP 2 unit: previousTurnApplied + revertOps, condition by condition', () => {
  const SPY = { ref: 'c1', kind: 'chart', before: { tf: 'D', symbol: 'SPY' }, after: { tf: 'W', symbol: 'SPY' } }
  const mem = (lastId, cur, undoIds = ['u1']) => ({ lastTurn: () => ({ id: lastId, undoIds }), currentTurn: () => cur })
  const stack = [{ id: 'u1', items: [SPY] }]
  const OPS = () => [TF('c2', 'W'), TF('c1', 'D')]
  it('positive: the exact inverse of the previous turn’s receipted change on that chart', () => {
    const ops = OPS()
    expect([...revertOps(ops, previousTurnApplied(mem(4, 5), stack))]).toEqual([ops[1]])
  })
  it('(a) only the IMMEDIATELY previous turn: a change two turns back gives nothing', () => {
    expect(previousTurnApplied(mem(3, 5), stack)).toBe(null)
    expect(revertOps(OPS(), previousTurnApplied(mem(3, 5), stack)).size).toBe(0)
  })
  it('(a) only a RECEIPTED change: the member’s own SPY (the receipt holds another chart) gives nothing', () => {
    const other = [{ id: 'u1', items: [{ ref: 'c3', kind: 'chart', before: { tf: 'D' }, after: { tf: 'W' } }] }]
    expect(revertOps(OPS(), previousTurnApplied(mem(4, 5), other)).size).toBe(0)
    expect(revertOps(OPS(), previousTurnApplied(mem(4, 5), [])).size).toBe(0)
  })
  it('(b) only the exact before-value: SPY to monthly is not a revert', () => {
    expect(revertOps([TF('c2', 'W'), TF('c1', 'M')], previousTurnApplied(mem(4, 5), stack)).size).toBe(0)
  })
  it('(c) nothing else on that chart: an RSI on SPY beside the re-set disqualifies it', () => {
    expect(revertOps([...OPS(), RSI('c1')], previousTurnApplied(mem(4, 5), stack)).size).toBe(0)
  })
  it('(d) no ping-pong: a previous turn that was itself a revert gives nothing', () => {
    expect(revertOps(OPS(), previousTurnApplied(mem(4, 5), stack, null, new Set([4]))).size).toBe(0)
  })
  it('P3 shares the predicate: only symbols the receipt shows ADDED (not ones the list already had) are the conversation’s', () => {
    const wl = { ref: 'w1', kind: 'watchlist', before: { symbols: ['NVDA', 'TSLA'] }, after: { symbols: ['NVDA', 'TSLA', 'AMD'] } }
    const prev = previousTurnApplied(mem(4, 5), [{ id: 'u1', items: [wl] }])
    const plan = { ok: true, plans: [{ ref: 'w1', kind: 'watchlist', patch: { remove: [{ sym: 'AMD' }, { sym: 'TSLA' }] } }] }
    expect(forStateRail(plan, prev).plans[0].patch.remove).toEqual([{ sym: 'TSLA' }])
  })
})

// ── AUDIT-1's change-revert pins (12-09) ──
// (a) END-TO-END at panel level: the previous turn changed the chart QQQ → SPY; "I meant QQQ, not SPY" writes QQQ back (the
// exception passes it: the receipt's before-value) — and the REFUSAL twin: the chart was AAPL, the previous turn made it SPY,
// "I meant QQQ, not SPY" is refused (QQQ is not the receipt's before-value).
// (two charts: on a ONE-chart board the v1 nothing-left sentence — "the chart you asked me to leave alone is the only chart
// here" — answers before the exclusion gate is reached; that word rail is outside this exception's scope)
BOARDS.REVERT_QQQ = () => { const [w] = BOARDS.TWO(); return [w, { 'N:c1': 'QQQ', 'N:c2': 'NVDA' }] }
BOARDS.REVERT_AAPL = () => { const [w] = BOARDS.TWO(); return [w, { 'N:c1': 'AAPL', 'N:c2': 'NVDA' }] }
const SYM = (c, s) => ({ action: 'chart.setSymbol', target: c, args: { symbol: s } })
describe('AUDIT-1 change-revert pins', () => {
  const T1 = 'switch the left chart to SPY'                  // the instant path's change: a receipt, no model call
  const T2 = 'I meant QQQ, not SPY'
  it('(a) panel: QQQ → SPY last turn; "I meant QQQ, not SPY" writes QQQ back (flags ON)', async () => {
    const m = await playV1('REVERT_QQQ', [[T1, null], [T2, [SYM('c1', 'QQQ')], [[SYM('c1', 'QQQ')]]]], both)
    expect(m.p.st.calls.filter(c => c[1] === '/api/agent/record').map(c => c[2]?.outcomeData?.kind)[0]).toBe('applied')   // turn 1 landed SPY
    expect(symOf(m, 'c1'), last(T2)).toBe('QQQ')
  }, 60000)
  it('(a) panel REFUSAL: AAPL → SPY last turn; "I meant QQQ, not SPY" is refused (QQQ is not the receipt’s before-value)', async () => {
    const m = await playV1('REVERT_AAPL', [[T1, null], [T2, [SYM('c1', 'QQQ')], [[SYM('c1', 'QQQ')]]]], both)
    expect(symOf(m, 'c1'), last(T2)).toBe('SPY')
  }, 60000)
  it('(a) panel, revert flag OFF: QQQ → SPY then "I meant QQQ, not SPY" stays blocked, as before', async () => {
    const m = await playV1('REVERT_QQQ', [[T1, null], [T2, [SYM('c1', 'QQQ')], [[SYM('c1', 'QQQ')]]]], { railRepair: true })
    expect(symOf(m, 'c1'), last(T2)).toBe('SPY')
  }, 60000)
  const mem = (lastId, cur) => ({ lastTurn: () => ({ id: lastId, undoIds: ['u1'] }), currentTurn: () => cur })
  const recv = (ref) => [{ id: 'u1', items: [{ ref, kind: 'chart', before: { symbol: 'QQQ', tf: 'D' }, after: { symbol: 'SPY', tf: 'D' } }] }]
  it('(b) unit: a change two turns back is refused', () => {
    expect(revertOps([SYM('c1', 'QQQ')], previousTurnApplied(mem(3, 5), recv('c1'))).size).toBe(0)
  })
  it('(c) unit: the previous turn changed a DIFFERENT chart than the op’s target — refused', () => {
    expect(revertOps([SYM('c1', 'QQQ')], previousTurnApplied(mem(4, 5), recv('c2'))).size).toBe(0)
    expect(revertOps([SYM('c1', 'QQQ')], previousTurnApplied(mem(4, 5), recv('c1'))).size).toBe(1)          // (same receipt, same chart: passes)
  })
})

// ── the exclusion gate's partial-drop line (a78c4 oracle finding, 12-09): it NAMES the chart left out, and stays true after the
// member applies the card (never "nothing has changed yet": Apply changes the rest) ──
describe('exclusion gate: the left-out line names the chart and survives Apply', () => {
  it('panel: SPY left out is NAMED; Apply lands QQQ weekly and the line is still true', async () => {
    const m = await playV1('FOUR', [SPY_W, [MEANT, MEANT_OPS, [MEANT_OPS]]], { railRepair: true })
    const line = last(MEANT)
    expect(line).toMatch(/I left part of this out: the change to the SPY chart/)
    expect(line).not.toMatch(/nothing has changed/i)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Apply' }).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    await waitFor(() => expect(tfOf(m, 'c2')).toBe('W'), { timeout: 4000 })
    expect(tfOf(m, 'c1')).toBe('W')                                              // SPY: as the previous turn left it
    expect(said()).not.toMatch(/nothing has changed/i)
  }, 60000)
  const C = [{ ref: 'c1', symbol: 'SPY', position: 'top-left' }, { ref: 'c2', symbol: 'QQQ', position: 'top-right' },
    { ref: 'c3', symbol: 'SPY', position: 'bottom-left' }, { ref: 'c4', symbol: 'NVDA', position: 'bottom-right' }]
  it('unit: one chart, by symbol; two, joined and plural; a shared symbol gets its place', () => {
    expect(excludedLine([TF('c2', 'W'), TF('c4', 'W')], [TF('c2', 'W')], C)).toBe('I left part of this out: the change to the NVDA chart — your request leaves it alone — so it isn’t on the card.')
    expect(excludedLine([TF('c2', 'W'), TF('c4', 'W')], [], C)).toMatch(/the changes to the QQQ chart and the NVDA chart — your request leaves them alone — so they aren’t on the card/)
    expect(excludedLine([TF('c1', 'W'), TF('c2', 'W')], [TF('c2', 'W')], C)).toMatch(/the change to the top left SPY chart —/)
  })
  it('unit: an addTo chart removed from a kept op is named; an unreadable target gets the generic clause', () => {
    const inOp = { action: 'indicator.save', target: 'x', args: { addTo: ['chart:c2', 'chart:c4'] } }
    const keptOp = { ...inOp, args: { addTo: ['chart:c2'] } }
    expect(excludedLine([inOp], [keptOp], C)).toMatch(/the change to the NVDA chart/)
    expect(excludedLine([TF('zz', 'W')], [], C)).toBe('I left part of this out: it would have changed a chart your request leaves alone, so that part isn’t on the card.')
    for (const t of [excludedLine([TF('c4', 'W')], [], C), excludedLine([TF('zz', 'W')], [], C)]) expect(t).not.toMatch(/nothing has changed/i)
  })
})

// ── AUDIT-2 B1 (12-09, NO-GO on 7cd3af04): the stated count excuses ONLY the ops it covers. "set both top charts to weekly" with a
// plan that ALSO writes a chart the words never identify (c4, bottom right) is asked or carded, and nothing is written — on v1 (the
// unnamed count card, railStructure.countCovered) and v2 (F5, indicatorAuthoring.pluralIsOthers). A2's correct plan (above) runs.
const B1 = 'set both top charts to weekly'
const SCALE = (c) => ({ action: 'chart.setScale', target: c, args: { scale: 'log' } })
const optsOf = (m, id) => JSON.stringify(m.board.state.widgets.find(x => x.id === id)?.opts || null)
const askedOrCarded = (s) => /Which two charts|You said 2 charts|check this first|Which chart do you mean|name the ones you mean/i.test(s) || screen.queryAllByTestId('agent-proposal').length > 0
const nothingWritten = (m) => {
  expect([tfOf(m, 'c1'), tfOf(m, 'c2'), tfOf(m, 'c3'), tfOf(m, 'c4')]).toEqual([null, null, null, null])
  expect(optsOf(m, 'c4')).toBe(optsOf(m, 'c3'))                                            // c4's settings: untouched (as c3's)
}
describe('AUDIT-2 B1: the count excuses only the ops it covers', () => {
  it('v1, count card (countCovered): both top weekly + a log scale on c4 the words never name → asked or carded, nothing written', async () => {
    const m = await playV1('FOUR', [[B1, [TF('c1', 'W'), TF('c2', 'W'), SCALE('c4')]]])
    expect(askedOrCarded(last(B1)), last(B1)).toBe(true)
    nothingWritten(m)
  }, 60000)
  it('v1, AUDIT-2 P1: both top weekly + an RSI on c4 → asked or carded, nothing written (c4 untouched)', async () => {
    const m = await playV1('FOUR', [[B1, [TF('c1', 'W'), TF('c2', 'W'), RSI('c4')]]])
    expect(askedOrCarded(last(B1)), last(B1)).toBe(true)
    nothingWritten(m)
  }, 60000)
  it('v2 (F5, pluralIsOthers): the same P1 plan → asked, nothing written (c4 untouched)', async () => {
    const m = await playV2('FOUR', [[B1, [TF('c1', 'W'), TF('c2', 'W'), RSI('c4')]]])
    expect(askedOrCarded(last(B1)), last(B1)).toBe(true)
    nothingWritten(m)
  }, 60000)
})

// ── AUDIT-2 hold (12-09) B10: the covering action is the one whose charts match the stated count — never the plan's FIRST action ──
const B10 = 'set both top charts to weekly and the bottom right one to log'
describe('AUDIT-2 B10: plan order never decides which action the count covers', () => {
  for (const [name, ops] of [['TF first', [TF('c1', 'W'), TF('c2', 'W'), SCALE('c4')]], ['scale first', [SCALE('c4'), TF('c1', 'W'), TF('c2', 'W')]]]) {
    it(`v1, ${name}: both top weekly + the bottom right one on log (all identified) → applied, no card`, async () => {
      const m = await playV1('FOUR', [[B10, ops]])
      expect(last(B10), last(B10)).not.toMatch(/You said 2 charts|check this first|Which/)
      expect(screen.queryAllByTestId('agent-proposal').length).toBe(0)
      expect([tfOf(m, 'c1'), tfOf(m, 'c2'), tfOf(m, 'c3'), tfOf(m, 'c4')]).toEqual(['W', 'W', null, null])
      expect(optsOf(m, 'c4')).not.toBe(optsOf(m, 'c3'))                                     // the log scale landed on c4
    }, 60000)
  }
  it('v1, scale FIRST on a chart the words never name: still asked or carded, nothing written (a first-action count would excuse it)', async () => {
    const m = await playV1('FOUR', [[B1, [SCALE('c4'), TF('c1', 'W'), TF('c2', 'W')]]])
    expect(askedOrCarded(last(B1)), last(B1)).toBe(true)
    nothingWritten(m)
  }, 60000)
})

// ── AUDIT-2 hold (12-09) GAP 2: the revert-exception config reader takes boolean true ONLY ──
describe('GAP 2 config: revert_exception is on for `true` only', () => {
  for (const v of [1, '1', 'true', 'yes', {}]) {
    it(`revert_exception: ${JSON.stringify(v)} → off`, async () => {
      mountCase('ONE', {}); configOn({ revert_exception: v }); await loadAgentConfig()
      expect(serverRevertException()).toBe(false)
    })
  }
  it('revert_exception: true → on', async () => {
    mountCase('ONE', {}); configOn({ revert_exception: true }); await loadAgentConfig()
    expect(serverRevertException()).toBe(true)
  })
})

// ── AUDIT-1 NIT (12-10, after #4416): the R1 rail-repair config reader takes boolean true ONLY, as GAP 2's does ──
describe('R1 config: rail_repair is on for `true` only', () => {
  for (const v of [1, '1', 'true', 'yes', {}]) {
    it(`rail_repair: ${JSON.stringify(v)} → off`, async () => {
      mountCase('ONE', {}); configOn({ rail_repair: v }); await loadAgentConfig()
      expect(serverRailRepair()).toBe(false)
    })
  }
  it('rail_repair: true → on', async () => {
    mountCase('ONE', {}); configOn({ rail_repair: true }); await loadAgentConfig()
    expect(serverRailRepair()).toBe(true)
  })
})
