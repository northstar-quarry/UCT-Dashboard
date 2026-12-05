// REFERENT RESOLVER family 2 through the REAL panel (C:/w/NEEDLESS-ASK-INVENTORY.md #2, C:/w/REFERENT-RESOLVER.md rev 2): a
// follow-up on the SET the previous change wrote ("put those two on a log scale", "log scale as well") runs on exactly that set,
// with no "I wasn't sure you meant…" card; `conversation_memory.subject_charts` reaches the model only while that set is valid,
// and a plan the browser does not identify is still carded / asked whatever the model wrote (AUDIT R4). Invented symbols only.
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
const SET_W = [['Set NVDA and TSLA to weekly', [TF('NVDA', 'W'), TF('TSLA', 'W')]]]
const RSI = (sym) => [sym, 'indicator.add', { defId: 'rsi', inputs: null }]
const lastMem = () => turns[turns.length - 1]?.context?.conversation_memory || null
const refOfSym = (sym) => (turns[turns.length - 1]?.context?.charts || []).find(c => c.symbol === sym)?.ref

describe('family 2: a follow-up on the set just changed runs on exactly that set (no card, no question)', () => {
  it.each([
    ['N3 those two', 'put those two on a log scale', [LOG('NVDA'), LOG('TSLA')], (b) => isLog(b, 'NVDA') && isLog(b, 'TSLA')],
    ['N4 the two of them', 'now make the two of them line charts and log scale', [LINE('NVDA'), LINE('TSLA'), LOG('NVDA'), LOG('TSLA')], (b) => isLine(b, 'NVDA') && isLine(b, 'TSLA') && isLog(b, 'TSLA')],
    ['N5 elided', 'log scale as well', [LOG('NVDA'), LOG('TSLA')], (b) => isLog(b, 'NVDA') && isLog(b, 'TSLA')],
    ['N6 them + two intents', 'switch them to line charts and hourly', [LINE('NVDA'), LINE('TSLA'), TF('NVDA', '60'), TF('TSLA', '60')], (b) => isLine(b, 'TSLA') && chartOf(b, 'NVDA').tf === '60'],
  ])('%s', async (_, text, ops, landed) => {
    const { b, kinds } = await run({ prior: SET_W, text, ops })
    expect(kinds.filter(k => /^clarify/.test(k || '') || k === 'proposed'), JSON.stringify(kinds)).toEqual([])
    expect(landed(b), JSON.stringify(b.host.charts.list().map(c => [c.symbol, c.tf, c.cs?.logScale, c.cs?.chartType]))).toBe(true)
  }, 40000)
  it('the model is told the set: subject_charts = the refs of NVDA and TSLA', async () => {
    await run({ prior: SET_W, text: 'log scale as well', ops: [LOG('NVDA'), LOG('TSLA')] })
    expect([...(lastMem()?.subject_charts || [])].sort()).toEqual([refOfSym('NVDA'), refOfSym('TSLA')].sort())
  }, 40000)
  it('after a ONE-chart change the model is told that one chart', async () => {
    await run({ prior: [['Change NVDA to weekly', [TF('NVDA', 'W')]]], text: 'log scale as well', ops: [LOG('NVDA')] })
    expect(lastMem()?.subject_charts).toEqual([refOfSym('NVDA')])
  }, 40000)
})

describe('family 2 SAFETY (the set is not written silently by any of these)', () => {
  // (AUDIT #4010 F7) "both" says TWO: after a THREE-chart change it never authorises a plan on all three (never broadened to 3)
  it('"put both on a log scale" after a THREE-chart change → not the set; nothing written silently', async () => {
    const { b, n0 } = await run({ prior: [['Set SPY, QQQ and NVDA to weekly', [TF('SPY', 'W'), TF('QQQ', 'W'), TF('NVDA', 'W')]]], text: 'put both on a log scale', ops: [LOG('SPY'), LOG('QQQ'), LOG('NVDA')] })
    expect(isLog(b, 'SPY') && isLog(b, 'QQQ') && isLog(b, 'NVDA')).toBe(false)
    expect(asked(n0)).toBe(true)
  }, 40000)
  // (coordinator, #4010) a plan on BOTH charts equals the set, so without this rule it would write the chart the member set aside
  it.each(['log on those but leave the first one', 'log on those except the first', 'log on those, not the top one', 'log on those but leave the first'])(
    'an exclusion or keep cue ("%s") → the set does not authorise a plan on both; nothing written silently', async (text) => {
      const { b, n0 } = await run({ prior: SET_W, text, ops: [LOG('NVDA'), LOG('TSLA')] })
      expect(isLog(b, 'NVDA') && isLog(b, 'TSLA')).toBe(false)
      expect(asked(n0)).toBe(true)
    }, 40000)
  it('a count that differs ("those three" after two) → carded or asked, nothing applied', async () => {
    const { b, n0 } = await run({ prior: SET_W, text: 'put those three on a log scale', ops: [LOG('NVDA'), LOG('TSLA')] })
    expect(isLog(b, 'NVDA') || isLog(b, 'TSLA')).toBe(false)
    expect(asked(n0)).toBe(true)
  }, 40000)
  it('NEVER BROADEN: a plan on a third chart beside the set → not applied silently', async () => {
    const { b } = await run({ prior: SET_W, text: 'put those two on a log scale', ops: [LOG('NVDA'), LOG('TSLA'), LOG('SPY')] })
    expect(isLog(b, 'SPY')).toBe(false)
  }, 40000)
  it('R4: an unrelated message in between → subject_charts is NOT sent, and the model\'s plan on the old set is still carded / asked', async () => {
    const { b, n0 } = await run({ prior: [...SET_W, ['what does RSI measure?', null]], text: 'put those two on a log scale', ops: [LOG('NVDA'), LOG('TSLA')] })
    expect(lastMem()?.subject_charts).toBeUndefined()
    expect(isLog(b, 'NVDA') || isLog(b, 'TSLA')).toBe(false)
    expect(asked(n0)).toBe(true)
  }, 40000)
  it('R2: one chart of the set re-symboled BY HAND → subject_charts not sent; carded / asked', async () => {
    const { b, n0 } = await run({ prior: SET_W, between: (bb) => { bb.host.charts.commit('BR', { symbol: 'AMD' }) }, text: 'put those two on a log scale', ops: [LOG('NVDA'), LOG('AMD')] })
    expect(lastMem()?.subject_charts).toBeUndefined()
    expect(isLog(b, 'NVDA') || isLog(b, 'AMD')).toBe(false)
    expect(asked(n0)).toBe(true)
  }, 40000)
  it('R1: the set change applied then a step FAILED → not landed; carded / asked', async () => {
    const { b, n0 } = await run({ prior: [['Set NVDA and TSLA to weekly and add RSI to both', [TF('NVDA', 'W'), TF('TSLA', 'W'), RSI('NVDA')]]], text: 'put those two on a log scale', ops: [LOG('NVDA'), LOG('TSLA')] })
    expect(isLog(b, 'NVDA') || isLog(b, 'TSLA')).toBe(false)
    expect(asked(n0)).toBe(true)
  }, 40000)
})
