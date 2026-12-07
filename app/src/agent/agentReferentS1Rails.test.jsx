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

async function run({ board = 'four', prior, text, ops, sel = null, between = null, epoch = null }) {
  const b = BOARDS[board]()
  b.host.charts.selected = () => sel
  if (epoch) b.host.epoch = () => epoch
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


// ── S1 (referentResolver.js): the `\bit\b` gate is gone — "it" / "that one" follow-ups are judged by the SAME resolver as elided ones,
// so a stale subject never skips the deictic / unnamed / spatial rails because the words happened to say "it". Each must-still-ask
// case stands beside its ACT twin. The model is scripted with the plan on the OLD subject (AUDIT R4: the browser decides).
const IT_MODEL = 'put its scale on log and make it a line chart'          // a model-path "it" follow-up (corpus A15)
const IT_PLAN = [LOG('NVDA'), LINE('NVDA')]
const untouched = (b) => !isLog(b, 'NVDA') && !isLine(b, 'NVDA')

describe('S1 ACT twins: "it" / "that one" on the live referent run there', () => {
  it.each([
    ['A15 model "it"', IT_MODEL, IT_PLAN, (b) => isLog(b, 'NVDA') && isLine(b, 'NVDA')],
    ['A7 model "it"', 'put RSI on it and switch it to a line chart', [LINE('NVDA')], (b) => isLine(b, 'NVDA')],
    ['A11 "that one"', 'make that one hourly instead', [TF('NVDA', '60')], (b) => chartOf(b, 'NVDA').tf === '60'],
    ['A3 instant "it"', 'make it log scale', [LOG('NVDA')], (b) => isLog(b, 'NVDA')],
  ])('%s', async (_, text, ops, landed) => {
    const { b, kinds } = await run({ prior: NVDA_W, text, ops })
    expect(kinds.filter(k => /^clarify/.test(k || '') || k === 'proposed'), JSON.stringify(kinds)).toEqual([])
    expect(landed(b)).toBe(true)
  }, 40000)
})

describe('S1 MUST STILL ASK with "it" (the referent chart is not written)', () => {
  it('SUBJECT CHANGE: an unrelated turn that touched nothing in between → asked, the old subject is not written (was: written via the `\bit\b` gate)', async () => {
    const { b, n0 } = await run({ prior: [...NVDA_W, ['what does RSI measure?', null]], text: IT_MODEL, ops: IT_PLAN })
    expect(untouched(b)).toBe(true)
    expect(asked(n0)).toBe(true)
  }, 40000)
  it('R1: the previous change was only PROPOSED (a card) → asked', async () => {
    const { b, n0 } = await run({ prior: [['Change NVDA to weekly please, as a suggestion', [TF('NVDA', 'W')], 'propose']], text: IT_MODEL, ops: IT_PLAN })
    expect(untouched(b)).toBe(true)
    expect(asked(n0)).toBe(true)
  }, 40000)
  it('R1: the previous turn had a FAILED step → asked', async () => {
    const { b, n0 } = await run({ prior: [['Change NVDA to weekly and add RSI to it', [TF('NVDA', 'W'), ['NVDA', 'indicator.add', { defId: 'rsi', inputs: null }]]]], text: IT_MODEL, ops: IT_PLAN })
    expect(untouched(b)).toBe(true)
    expect(asked(n0)).toBe(true)
  }, 40000)
  it('a click on ANOTHER chart → the old subject is not written', async () => {
    const { b } = await run({ prior: NVDA_W, sel: 'BR', text: IT_MODEL, ops: IT_PLAN })
    expect(untouched(b)).toBe(true)
  }, 40000)
  it('words that name ANOTHER chart beside "it" → the subject does not settle it (rails decide; NVDA not written silently)', async () => {
    const { b, n0 } = await run({ prior: NVDA_W, text: 'put its scale on log like the TSLA chart', ops: [LOG('NVDA'), LOG('TSLA')] })
    expect(isLog(b, 'TSLA') && isLog(b, 'NVDA') && !asked(n0)).toBe(false)
  }, 40000)
  // PRESENT DEFECT, pinned on purpose (it.fails; the same on #4015's head 619c55e74d3): the resolver gives `none` here (the unit test
  // 'none: a set word'), so the subject never authorises it — but the unnamed rail then reads "all of them" as a SET the member named
  // (MANY_COUNT with no count) and lets a ONE-chart plan run. A scope gap of that rail (a plan on 1 of 4 for "all"), not a referent
  // decision; reported for P4. When the rail checks the set's size this flips to a plain it.
  it.fails('PRESENT DEFECT (rail): a board-wide set word ("all of them") with a one-chart plan is not asked', async () => {
    const { b, n0 } = await run({ prior: NVDA_W, text: 'put all of them on a log scale', ops: [LOG('NVDA')] })
    expect(isLog(b, 'NVDA') && !asked(n0)).toBe(false)
  }, 40000)
  it('a count that differs from the set ("those three" after two) → asked / carded', async () => {
    const { b, n0 } = await run({ prior: [['Set NVDA and TSLA to weekly', [TF('NVDA', 'W'), TF('TSLA', 'W')]]], text: 'put those three on a log scale', ops: [LOG('NVDA'), LOG('TSLA')] })
    expect(isLog(b, 'NVDA') && isLog(b, 'TSLA') && !asked(n0)).toBe(false)
  }, 40000)
  it('a moved epoch (another layout is showing) → asked', async () => {
    // (the fixture board has no layouts, so its epoch is stood in: layout-1 for the change, layout-2 when the follow-up is asked)
    const { b, n0 } = await run({ prior: NVDA_W, epoch: 'layout-1', between: (bb) => { bb.host.epoch = () => 'layout-2' }, text: IT_MODEL, ops: IT_PLAN })
    expect(untouched(b)).toBe(true)
    expect(asked(n0)).toBe(true)
  }, 40000)
  it('the referent chart GONE (removed by hand) → nothing written on another chart; asked', async () => {
    const { b, n0 } = await run({ prior: NVDA_W, between: (bb) => { bb.state.widgets = bb.state.widgets.filter(w => w.id !== 'BL') }, text: IT_MODEL, ops: [LOG('TSLA')] })
    expect(isLog(b, 'TSLA')).toBe(false)
    expect(asked(n0)).toBe(true)
  }, 40000)
  it('NEVER BROADEN with "it": a plan on two charts after a one-chart change → the other chart is not written silently', async () => {
    const { b } = await run({ prior: NVDA_W, text: IT_MODEL, ops: [LOG('NVDA'), LOG('TSLA')] })
    expect(isLog(b, 'TSLA')).toBe(false)
  }, 40000)
})
