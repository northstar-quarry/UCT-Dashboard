// REFERENT RESOLVER family 1 through the REAL panel (C:/w/NEEDLESS-ASK-INVENTORY.md #1, C:/w/REFERENT-RESOLVER.md rev 2):
// a follow-up whose words pick no chart, right after a change that landed on ONE chart, runs on that chart — on the instant
// path and on the model path (the model is scripted with the CORRECT plan, so any question is UCT's own). Every mandatory
// safety boundary is a negative case: the referent chart is never written by them. Invented symbols only.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { allCapabilityNames } from './capabilities'
import { _resetAgentConfig } from './agentClient'
import { makeBoard } from './__fixtures__/board'
import { PROD_KINDS } from './qa/capabilityRegression/testing/registry'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
import AgentPanel from './AgentPanel'
registerBuiltins()

const CFG = { stream: false, nl1: false, news: true, data: true, scan: true, planner: 'v1', coach: false, routing_v2: true, members: false, data_kinds: [...PROD_KINDS] }
let turns, plan, recs, disp
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
const env = (o = {}) => ({ conversationId: 'c1', envelope: { disposition: 'answer', reply: 'ok', question: null, ops: [], unsupported_category: null, ...o }, usage: { model_calls: 1 } })
const script = (body) => {
  if (!plan) return env()
  const ctx = body.context || {}
  const ops = plan.map(([sym, action, args]) => ({ action, target: (ctx.charts || []).find(r => r.symbol === sym)?.ref || 'c999', args }))
  return env({ disposition: disp, reply: '', ops })
}
beforeEach(() => {
  turns = []; plan = null; recs = []; disp = 'apply'
  _resetAgentConfig()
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

const BOARDS = {
  two: () => makeBoard([{ id: 'L', type: 'chart', x: 0, y: 0, w: 12, h: 20, color: 'N' }, { id: 'R', type: 'chart', x: 12, y: 0, w: 12, h: 20, color: 'N' }], { 'N:L': 'NVDA', 'N:R': 'TSLA' }),
  three: () => makeBoard([{ id: 'A', type: 'chart', x: 0, y: 0, w: 8, h: 20, color: 'N' }, { id: 'B', type: 'chart', x: 8, y: 0, w: 8, h: 20, color: 'N' }, { id: 'C', type: 'chart', x: 16, y: 0, w: 8, h: 20, color: 'N' }], { 'N:A': 'SPY', 'N:B': 'QQQ', 'N:C': 'NVDA' }),
  four: () => makeBoard([
    { id: 'TL', type: 'chart', x: 0, y: 0, w: 12, h: 10, color: 'N' }, { id: 'TR', type: 'chart', x: 12, y: 0, w: 12, h: 10, color: 'N' },
    { id: 'BL', type: 'chart', x: 0, y: 10, w: 12, h: 10, color: 'N' }, { id: 'BR', type: 'chart', x: 12, y: 10, w: 12, h: 10, color: 'N' },
  ], { 'N:TL': 'SPY', 'N:TR': 'QQQ', 'N:BL': 'NVDA', 'N:BR': 'TSLA' }),
}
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
const LOG = (sym) => [sym, 'chart.setScale', { scale: 'log' }]
const LINE = (sym) => [sym, 'chart.setType', { type: 'line' }]
const chartOf = (b, sym) => b.host.charts.list().find(c => c.symbol === sym)
const isLog = (b, sym) => !!chartOf(b, sym)?.cs?.logScale
const isLine = (b, sym) => (chartOf(b, sym)?.cs?.chartType || 'candles') === 'line'
const asked = (from) => recs.slice(from).some(r => /^clarify/.test(r?.outcomeData?.kind || '') || r?.outcomeData?.kind === 'proposed')

async function run({ board = 'four', prior, text, ops, sel = null, between = null }) {
  const b = BOARDS[board]()
  b.host.charts.selected = () => sel
  const say = await mount(b)
  for (const [t, p, d = 'apply'] of prior) { plan = p; disp = d; await say(t) }
  if (between) await between(b, say)
  disp = 'apply'; plan = ops
  const n0 = recs.length
  await say(text)
  return { b, n0, kinds: recs.slice(n0).map(r => r?.outcomeData?.kind) }
}
const NVDA_W = [['Change NVDA to weekly', [TF('NVDA', 'W')]]]

describe('family 1: a follow-up on the chart just changed runs there (no "Which chart?")', () => {
  it.each([
    ['A1 instant', 'four', NVDA_W, 'now log scale', [LOG('NVDA')], (b) => isLog(b, 'NVDA')],
    ['A2 instant', 'four', NVDA_W, 'also switch to a line chart please', [LINE('NVDA')], (b) => isLine(b, 'NVDA')],
    ['A8 instant, two charts', 'two', NVDA_W, 'now log scale', [LOG('NVDA')], (b) => isLog(b, 'NVDA')],
    ['A14 instant, after a place-named change', 'four', [['Put the bottom left chart on a log scale', [LOG('NVDA')]]], 'and weekly', [TF('NVDA', 'W')], (b) => chartOf(b, 'NVDA').tf === 'W'],
    ['A4 model, two charts', 'two', [['Change TSLA to hourly', [TF('TSLA', '60')]]], 'and put the log scale on too', [LOG('TSLA')], (b) => isLog(b, 'TSLA')],
    ['A6 model', 'four', NVDA_W, 'actually make that daily again and use a line chart', [TF('NVDA', 'D'), LINE('NVDA')], (b) => isLine(b, 'NVDA') && chartOf(b, 'NVDA').tf === 'D'],
    ['A9 model, three charts', 'three', [['Change QQQ to weekly', [TF('QQQ', 'W')]]], 'line chart too', [LINE('QQQ')], (b) => isLine(b, 'QQQ')],
    ['A12 model', 'four', NVDA_W, 'hmm, go back to daily and add a log scale', [TF('NVDA', 'D'), LOG('NVDA')], (b) => isLog(b, 'NVDA') && chartOf(b, 'NVDA').tf === 'D'],
  ])('%s', async (_, board, prior, text, ops, landed) => {
    const { b, kinds } = await run({ board, prior, text, ops })
    expect(kinds.filter(k => /^clarify/.test(k || '')), JSON.stringify(kinds)).toEqual([])
    expect(landed(b), JSON.stringify(b.host.charts.list().map(c => [c.symbol, c.tf, c.cs?.logScale, c.cs?.chartType]))).toBe(true)
  }, 40000)
})

describe('family 1: the receipt SAYS which chart an implicit follow-up used', () => {
  it('a bare follow-up on the instant path states the chart it chose: "the chart you just changed"', async () => {
    const { b } = await run({ prior: NVDA_W, text: 'now log scale', ops: [LOG('NVDA')] })
    expect(isLog(b, 'NVDA')).toBe(true)
    const t = screen.getByTestId('agent-transcript').textContent
    expect(t).toMatch(/Chart BL[^.]*the chart you just changed/)
  }, 40000)
  it('control: a follow-up that NAMES its chart gets no such line (the words already said which)', async () => {
    const { b } = await run({ prior: NVDA_W, text: 'now TSLA on a log scale', ops: [LOG('TSLA')] })
    expect(isLog(b, 'TSLA')).toBe(true)
    expect(screen.getByTestId('agent-transcript').textContent).not.toMatch(/the chart you just changed/)
  }, 40000)
})

describe('family 1 SAFETY: the referent never decides these (the referent chart is not written; asked / carded as before)', () => {
  it('an unrelated message in between → asked (and R4: the model targeting the old subject is still asked)', async () => {
    const { b, n0 } = await run({ prior: [...NVDA_W, ['what does RSI measure?', null]], text: 'now log scale', ops: [LOG('NVDA')] })
    expect(isLog(b, 'NVDA')).toBe(false)
    expect(asked(n0)).toBe(true)
  }, 40000)
  it('R4 pin: the model plans on the old subject while the resolver says none (a proposed card before) → asked, not applied', async () => {
    const { b, n0 } = await run({ prior: [['Change NVDA to weekly please, as a suggestion', [TF('NVDA', 'W')], 'propose']], text: 'and put the log scale on too', ops: [LOG('NVDA')] })
    expect(isLog(b, 'NVDA')).toBe(false)
    expect(asked(n0)).toBe(true)
  }, 40000)
  it('R1: a turn whose change applied but whose next step FAILED did not land → asked', async () => {
    const { b, n0 } = await run({ prior: [['Change NVDA to weekly and add RSI to it', [TF('NVDA', 'W'), ['NVDA', 'indicator.add', { defId: 'rsi', inputs: null }]]]], text: 'and put the log scale on too', ops: [LOG('NVDA')] })
    expect(isLog(b, 'NVDA')).toBe(false)
    expect(asked(n0)).toBe(true)
  }, 40000)
  it('R2: the referent chart re-symboled BY HAND between turns → asked', async () => {
    const { b, n0 } = await run({ prior: NVDA_W, between: (bb) => { bb.host.charts.commit('BL', { symbol: 'AMD' }) }, text: 'and put the log scale on too', ops: [LOG('AMD')] })
    expect(isLog(b, 'AMD')).toBe(false)
    expect(asked(n0)).toBe(true)
  }, 40000)
  it('R2: a chart removed BY HAND between turns → asked', async () => {
    const { b, n0 } = await run({ prior: NVDA_W, between: (bb) => { bb.state.widgets = bb.state.widgets.filter(w => w.id !== 'TR') }, text: 'and put the log scale on too', ops: [LOG('NVDA')] })
    expect(isLog(b, 'NVDA')).toBe(false)
    expect(asked(n0)).toBe(true)
  }, 40000)
  it('a click on another chart → the referent is not used for the click\'s rival', async () => {
    const { b } = await run({ prior: NVDA_W, sel: 'BR', text: 'and put the log scale on too', ops: [LOG('NVDA')] })
    expect(isLog(b, 'NVDA')).toBe(false)
  }, 40000)
  it('NEVER BROADEN: a plan on two charts after a one-chart change → not applied silently to the other', async () => {
    const { b } = await run({ prior: NVDA_W, text: 'and put the log scale on too', ops: [LOG('NVDA'), LOG('TSLA')] })
    expect(isLog(b, 'TSLA')).toBe(false)
  }, 40000)
  it('two subjects (the previous turn changed two charts) → asked / carded, not run', async () => {
    const { b, n0 } = await run({ prior: [['Set NVDA and TSLA to weekly', [TF('NVDA', 'W'), TF('TSLA', 'W')]]], text: 'and put the log scale on too', ops: [LOG('NVDA')] })
    expect(isLog(b, 'NVDA')).toBe(false)
    expect(asked(n0)).toBe(true)
  }, 40000)
  // PRESENT DEFECT, pinned on purpose (it.fails): on master a7b40d942ec WITHOUT this change the same plan writes NVDA (the exclusion
  // gates do not read "the one that isn't NVDA"; reported to the Charts worker). The referent never consults these words
  // (agentReferentResolver.test.js: 'named'). When the gates are fixed this flips to a plain it.
  it.fails('PRESENT DEFECT (master): a chart named only inside an exclusion ("the one that isn\'t NVDA") is still written', async () => {
    const { b } = await run({ prior: NVDA_W, text: 'put the one that isn\'t NVDA on a log scale', ops: [LOG('NVDA')] })
    expect(isLog(b, 'NVDA')).toBe(false)
  }, 40000)
  it.each(['put a chart on a log scale', 'make another one log scale'])('an INDEFINITE chart object: "%s" → the referent chart is not written', async (t) => {
    const { b } = await run({ prior: NVDA_W, text: t, ops: [LOG('NVDA')] })
    expect(isLog(b, 'NVDA')).toBe(false)
  }, 40000)
})
