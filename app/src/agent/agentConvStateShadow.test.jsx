// P1 SHADOW CONVERSATION STATE (convState.js; C:/w/DESIGN-CONVERSATIONAL-CONTEXT-1207.md §4 P1): the per-turn state, its stable ids and
// its own account of R1, run through S1's rules by the adapter, with a CODES-ONLY diff against the live referent on the trace. Through
// the real panel with a scripted model: nothing reaches the model, and the same conversation is BYTE-IDENTICAL with the shadow off.
// Invented symbols only.
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { allCapabilityNames } from './capabilities'
import { _resetAgentConfig } from './agentClient'
import { makeBoard } from './__fixtures__/board'
import { PROD_KINDS } from './qa/capabilityRegression/testing/registry'
import { lastTurns, _resetTurns } from './trace'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
import AgentPanel from './AgentPanel'
registerBuiltins()

const CFG = { stream: false, nl1: false, news: true, data: true, scan: true, planner: 'v1', coach: false, routing_v2: true, members: false, data_kinds: [...PROD_KINDS] }
let turns, plan, recs, disp
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
const env = (o = {}) => ({ conversationId: 'c1', envelope: { disposition: 'answer', reply: 'ok', question: null, ops: [], unsupported_category: null, ...o }, usage: { model_calls: 1 } })
const script = (body) => {
  if (disp === 'clarify') return env({ disposition: 'clarify', reply: '', question: { text: 'Which one?', choices: [] } })
  if (!plan) return env()
  const ctx = body.context || {}
  return env({ disposition: disp, reply: '', ops: plan.map(([sym, action, args]) => ({ action, target: (ctx.charts || []).find(r => r.symbol === sym)?.ref || 'c999', args })) })
}
beforeEach(() => {
  turns = []; plan = null; recs = []; disp = 'apply'
  _resetAgentConfig(); _resetTurns()
  try { localStorage.clear() } catch { /* */ }
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    if (url === '/api/agent/turn' || url === '/api/agent/turn/stream') { turns.push(body); return json(script(body)) }
    if (url === '/api/agent/config') return json(CFG)
    if (url === '/api/agent/record') { recs.push(body); return json({ conversationId: 'c1' }) }
    return json({ conversations: [], results: [] })
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); _resetAgentConfig() })

const four = () => makeBoard([
  { id: 'TL', type: 'chart', x: 0, y: 0, w: 12, h: 10, color: 'N' }, { id: 'TR', type: 'chart', x: 12, y: 0, w: 12, h: 10, color: 'N' },
  { id: 'BL', type: 'chart', x: 0, y: 10, w: 12, h: 10, color: 'N' }, { id: 'BR', type: 'chart', x: 12, y: 10, w: 12, h: 10, color: 'N' },
], { 'N:TL': 'SPY', 'N:TR': 'QQQ', 'N:BL': 'NVDA', 'N:BR': 'TSLA' })
async function mount(b) {
  render(<AgentPanel host={b.host} onClose={() => {}} />)
  await waitFor(() => expect(allCapabilityNames().includes('chart.setScale')).toBe(true), { timeout: 8000 })
  const box = screen.getByLabelText('Message UCT Agent')
  return async (t) => {
    await waitFor(() => { expect(box.disabled).toBe(false); expect(document.querySelector('[data-testid=agent-typing]')).toBeNull() }, { timeout: 8000 })
    fireEvent.change(box, { target: { value: t } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(box.value).toBe(''), { timeout: 4000 })
    await waitFor(() => expect(document.querySelector('[data-testid=agent-typing]')).toBeNull(), { timeout: 8000 })
    await new Promise(r => setTimeout(r, 200))
  }
}
const TF = (sym, tf) => [sym, 'chart.setTimeframe', { timeframe: tf }]
const sendTurns = () => lastTurns().filter(t => t.kind === 'send')
// every string the board could leak: tickers, labels, refs, ids
const leaks = (b) => b.host.charts.list().flatMap(c => [c.symbol, c.label, c.ref]).filter(Boolean).map(String)
const codesOnly = (b, o) => { const s = JSON.stringify(o); return leaks(b).filter(x => s.includes(JSON.stringify(x)) || s.includes(x)) }
import { createMemory } from './memory'
import { createIdRegistry, createTurnLog, buildConversationState, turnStatus, stateMemory, referentDiff, planDiff, _setShadow, FOCUS_MAX } from './convState'

const LOGSC = (sym) => [sym, 'chart.setScale', { scale: 'log' }]
afterEach(() => { _setShadow(true) })

describe('convState (unit): the state, its stable ids and its own account of R1', () => {
  const setup = (outcomes = [['applied', 'fast']], { between = false } = {}) => {
    const b = four(); b.host.charts.selected = () => null
    const m = createMemory(); const log = createTurnLog(); const reg = createIdRegistry()
    const refs = b.host.charts.list().map(c => c.ref)
    m.beginTurn()
    m.noteChange({ ops: [{ action: 'chart.setTimeframe', target: 'BL', args: { timeframe: 'W' } }], chartSymbol: 'NVDA', undoId: 'u1', board: refs, symbols: { BL: 'NVDA' } })
    for (const [kind, path] of outcomes) { m.noteOutcome({ kind, path }); log.note(m.currentTurn(), { kind, path }) }
    if (between) { m.beginTurn(); m.noteOutcome({ kind: 'answered', path: 'model' }); log.note(m.currentTurn(), { kind: 'answered', path: 'model' }) }
    m.beginTurn()
    return { b, m, log, reg, cs: buildConversationState({ memory: m, host: b.host, log, registry: reg }) }
  }
  it('last turn: steps with targets as STABLE ids and the outcome; selection; focus ranked; ids never reused', () => {
    const { cs, reg } = setup()
    expect(cs.last).toMatchObject({ turn: 1, status: 'landed', charts: ['c1'] })
    expect(cs.last.steps).toEqual([{ action: 'chart.setTimeframe', kind: 'chart', targets: ['c1'], outcome: 'landed' }])
    expect(cs.focus[0]).toMatchObject({ id: 'c1', kind: 'chart', role: 'written', score: 1 })
    expect(cs.focus.length).toBeLessThanOrEqual(FOCUS_MAX)
    expect(reg.idOf('chart', 'BL')).toBe('c1')
    expect(reg.idOf('chart', 'TR')).toBe('c2')
    expect(reg.idOf('chart', 'BL')).toBe('c1')
    expect(JSON.stringify(cs)).not.toMatch(/"BL"|NVDA/)              // ids, never real refs or tickers, in the state's own fields
  })
  it('salience decays per member turn', () => {
    const { cs } = setup([['applied', 'fast']], { between: true })
    expect(cs.focus[0].score).toBe(0.5)
  })
  it.each([
    [[['applied', 'fast']], 'landed'], [[['applied', 'card']], 'partial'], [[['proposed', 'model']], 'proposed'],
    [[['applied', 'model'], ['failed', 'model']], 'partial'], [[['clarify-target', 'fast']], 'asked'], [[], 'answered'],
  ])('turnStatus %j → %s', (rows, want) => { expect(turnStatus(rows.map(([kind, path]) => ({ kind, path })))).toBe(want) })
  it('the adapter: S1\'s rules on the state agree with the live path (landed, previous turn)', () => {
    const { b, m, cs } = setup()
    expect(referentDiff({ cs, memory: m, host: b.host })).toMatchObject({ agree: true, live: 'chart', shadow: 'chart', status: 'landed' })
    expect(stateMemory(cs).turnLanded(1)).toBe(true)
    expect(planDiff({ cs, memory: m, host: b.host, words: 'now log scale', ops: [{ action: 'chart.setScale', target: 'BL', args: { scale: 'log' } }] })).toEqual({ agree: true, live: 'referent', shadow: 'referent' })
  })
  it('a DISAGREEMENT is recorded as codes (memory says landed, the state\'s own log says a card)', () => {
    const b = four(); b.host.charts.selected = () => null
    const m = createMemory(); const log = createTurnLog(); const reg = createIdRegistry()
    m.beginTurn()
    m.noteChange({ ops: [{ action: 'chart.setTimeframe', target: 'BL', args: { timeframe: 'W' } }], chartSymbol: 'NVDA', undoId: 'u1', board: b.host.charts.list().map(c => c.ref), symbols: { BL: 'NVDA' } })
    m.noteOutcome({ kind: 'applied', path: 'fast' }); log.note(1, { kind: 'proposed', path: 'model' })
    m.beginTurn()
    const d = referentDiff({ cs: buildConversationState({ memory: m, host: b.host, log, registry: reg }), memory: m, host: b.host })
    expect(d).toMatchObject({ agree: false, live: 'chart', shadow: 'none', shadowWhy: 'not-landed', status: 'proposed' })
    expect(JSON.stringify(d)).not.toMatch(/BL|NVDA|c1/)
  })
})

describe('P1 SHADOW through the real panel: codes on the trace, and behaviour BYTE-IDENTICAL with the shadow off', () => {
  // the same scripted conversation: a change, a follow-up the referent settles, an unrelated question, a fast "Which chart?"
  async function conversation() {
    try { localStorage.clear(); sessionStorage.clear() } catch { /* */ }
    _resetAgentConfig()
    const b = four(); b.host.charts.selected = () => null
    const say = await mount(b)
    plan = [TF('NVDA', 'W')]; disp = 'apply'
    await say('Change NVDA to weekly')
    plan = [LOGSC('NVDA')]
    await say('and put the log scale on too')
    plan = null
    await say('what does RSI measure?')
    await say('make it weekly')
    const strip = (r) => { const t = r?.telemetry ? { ...r.telemetry } : undefined; if (t) { delete t.ctx; delete t.latency_ms; delete t.visible_ms; delete t.verified_ms } return { ...r, ...(t ? { telemetry: t } : {}) } }
    return { b, turnBodies: JSON.stringify(turns), recBodies: JSON.stringify(recs.map(strip)), board: JSON.stringify(b.host.charts.list().map(c => [c.symbol, c.tf, c.cs?.logScale])), transcript: screen.getByTestId('agent-transcript').textContent }
  }
  it('the shadow records codes each turn (agreement on this conversation) and the model never sees the state', async () => {
    const on = await conversation()
    const st = sendTurns()
    expect(st.length).toBe(4)
    for (const t of st) expect(t.ctx.cs).toEqual(expect.objectContaining({ agree: expect.any(Boolean), live: expect.any(String), shadow: expect.any(String) }))
    expect(st.map(t => t.ctx.cs.agree)).toEqual([true, true, true, true])
    expect(st[1].ctx.cs).toMatchObject({ live: 'chart', shadow: 'chart', status: 'landed' })
    expect(st[1].ctx.csPlan).toEqual({ agree: true, live: 'referent', shadow: 'referent' })
    expect(on.turnBodies).not.toMatch(/"cs"|"csPlan"|"focus"|"open_question"/)
    for (const t of st) expect(codesOnly(on.b, t.ctx)).toEqual([])
  }, 60000)
  it('BYTE-IDENTICAL: requests to the model, records (minus timings and ctx), the board and the transcript are the same with the shadow off', async () => {
    const on = await conversation()
    cleanup(); turns = []; recs = []; _resetTurns()
    _setShadow(false)
    const off = await conversation()
    expect(off.turnBodies).toBe(on.turnBodies)
    expect(off.recBodies).toBe(on.recBodies)
    expect(off.board).toBe(on.board)
    expect(off.transcript).toBe(on.transcript)
    expect(sendTurns().every(t => !t.ctx?.cs)).toBe(true)
  }, 90000)
})
