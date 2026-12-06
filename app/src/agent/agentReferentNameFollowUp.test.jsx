// REFERENT RESOLVER family 3 through the REAL panel (C:/w/NEEDLESS-ASK-INVENTORY.md #3, C:/w/REFERENT-RESOLVER.md rev 2): a company
// NAME the app's own ticker search grounds to the one chart showing that ticker identifies it ("put tesla on a weekly chart", "make
// the nvidia one hourly") with no "Which chart?". MUST ASK, nothing written: the ticker on two charts, a company not on the board,
// a look-alike ("Microsoft" with AMD shown), an ambiguous name, no ticker-search answer in time. Invented rows and symbols only.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { allCapabilityNames } from './capabilities'
import { _resetAgentConfig } from './agentClient'
import { makeBoard } from './__fixtures__/board'
import { PROD_KINDS } from './qa/capabilityRegression/testing/registry'
import { _resetGrounding } from './nl/tickers'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
import AgentPanel from './AgentPanel'
registerBuiltins()

const CFG = { stream: false, nl1: false, news: true, data: true, scan: true, planner: 'v1', coach: false, routing_v2: true, members: false, data_kinds: [...PROD_KINDS] }
let turns, plan, recs, disp, searches, searchHangs, queried
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
const env = (o = {}) => ({ conversationId: 'c1', envelope: { disposition: 'answer', reply: 'ok', question: null, ops: [], unsupported_category: null, ...o }, usage: { model_calls: 1 } })
const script = (body) => {
  if (!plan) return env()
  const ctx = body.context || {}
  const ops = plan.map(([sym, action, args]) => ({ action, target: (ctx.charts || []).find(r => r.symbol === sym)?.ref || 'c999', args }))
  return env({ disposition: disp, reply: '', ops })
}
beforeEach(() => {
  turns = []; plan = null; recs = []; disp = 'apply'; searches = 0; searchHangs = false; queried = []
  _resetGrounding()
  _resetAgentConfig()
  try { localStorage.clear() } catch { /* */ }
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    if (url === '/api/agent/turn' || url === '/api/agent/turn/stream') { turns.push(body); return json(script(body)) }
    if (url === '/api/agent/config') return json(CFG)
    if (url === '/api/agent/record') { recs.push(body); return json({ conversationId: 'c1' }) }
    if (String(url).startsWith('/api/ticker-search')) {
      searches++
      if (searchHangs) return new Promise(() => {})
      const q = decodeURIComponent(/[?&]q=([^&]*)/.exec(url)[1]).toLowerCase()
      queried.push(q)
      return json({ results: ROWS[q] || [] })
    }
    return json({ conversations: [], results: [] })
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); _resetAgentConfig() })

// the ticker search's rows: invented, the app's own /api/ticker-search shape
const ROWS = {
  tesla: [{ ticker: 'TSLA', name: 'Tesla Inc' }],
  nvidia: [{ ticker: 'NVDA', name: 'NVIDIA Corporation' }],
  netflix: [{ ticker: 'NFLX', name: 'Netflix Inc' }],
  microsoft: [{ ticker: 'MSFT', name: 'Microsoft Corporation' }],
  zentra: [{ ticker: 'ZENA', name: 'Zentra Inc' }, { ticker: 'ZENB', name: 'Zentra Corp' }],
  couple: [{ ticker: 'COUPLE' }],                          // an everyday word the search ALSO knows as a ticker (no company name)
}
const grid = (syms) => makeBoard(Object.keys(syms).map((id, i) => ({ id, type: 'chart', x: (i % 2) * 12, y: Math.floor(i / 2) * 10, w: 12, h: 10, color: 'N' })),
  Object.fromEntries(Object.entries(syms).map(([k, v]) => [`N:${k}`, v])))
const BOARDS = {
  four: () => grid({ TL: 'SPY', TR: 'QQQ', BL: 'NVDA', BR: 'TSLA' }),
  two: () => makeBoard([{ id: 'L', type: 'chart', x: 0, y: 0, w: 12, h: 20, color: 'N' }, { id: 'R', type: 'chart', x: 12, y: 0, w: 12, h: 20, color: 'N' }], { 'N:L': 'NVDA', 'N:R': 'TSLA' }),
  twoTesla: () => grid({ TL: 'TSLA', TR: 'QQQ', BL: 'NVDA', BR: 'TSLA' }),
  amd: () => makeBoard([{ id: 'A', type: 'chart', x: 0, y: 0, w: 24, h: 20, color: 'N' }], { 'N:A': 'AMD' }),
  zentra: () => makeBoard([{ id: 'A', type: 'chart', x: 0, y: 0, w: 24, h: 20, color: 'N' }], { 'N:A': 'ZENA' }),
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
const chartOf = (b, sym) => b.host.charts.list().find(c => c.symbol === sym)
const isLog = (b, sym) => !!chartOf(b, sym)?.cs?.logScale
const asked = (from) => recs.slice(from).some(r => /^clarify/.test(r?.outcomeData?.kind || '') || r?.outcomeData?.kind === 'proposed')

const tfOf = (b, sym) => b.host.charts.list().filter(c => c.symbol === sym).map(c => c.tf)
async function run({ board = 'four', text, ops }) {
  const b = BOARDS[board]()
  b.host.charts.selected = () => null
  const say = await mount(b)
  disp = 'apply'; plan = ops
  const n0 = recs.length
  await say(text)
  return { b, n0, kinds: recs.slice(n0).map(r => r?.outcomeData?.kind) }
}

describe('family 3: a company name identifies its one chart (no "Which chart?")', () => {
  it('B4 "put tesla on a weekly chart" (2x2) → the TSLA chart weekly, nothing asked', async () => {
    const { b, kinds } = await run({ text: 'put tesla on a weekly chart', ops: [TF('TSLA', 'W')] })
    expect(kinds.filter(k => /^clarify/.test(k || '') || k === 'proposed'), JSON.stringify(kinds)).toEqual([])
    expect(tfOf(b, 'TSLA')).toEqual(['W'])
  }, 40000)
  it('B5 "make the nvidia one hourly" (two charts) → the NVDA chart hourly, nothing asked', async () => {
    const { b, kinds } = await run({ board: 'two', text: 'make the nvidia one hourly', ops: [TF('NVDA', '60')] })
    expect(kinds.filter(k => /^clarify/.test(k || '') || k === 'proposed'), JSON.stringify(kinds)).toEqual([])
    expect(tfOf(b, 'NVDA')).toEqual(['60'])
  }, 40000)
  it('"add RSI to tesla" (2x2) → RSI on the TSLA chart, nothing asked', async () => {
    const { b, kinds } = await run({ text: 'add RSI to tesla', ops: [['TSLA', 'indicator.add', { defId: 'rsi', inputs: null }]] })
    expect(kinds.filter(k => /^clarify/.test(k || '') || k === 'proposed'), JSON.stringify(kinds)).toEqual([])
    expect(JSON.stringify(b.host.charts.read(chartOf(b, 'TSLA').ref)).toLowerCase()).toContain('rsi')
  }, 40000)
  it('"switch nvidia to log" (2x2) → the NVDA chart on log, nothing asked', async () => {
    const { b, kinds } = await run({ text: 'switch nvidia to log', ops: [LOG('NVDA')] })
    expect(kinds.filter(k => /^clarify/.test(k || '') || k === 'proposed'), JSON.stringify(kinds)).toEqual([])
    expect(isLog(b, 'NVDA')).toBe(true)
  }, 40000)
})

describe('family 3 MUST ASK (nothing written; never a guess)', () => {
  it('the name\'s ticker on TWO charts → asked, neither TSLA chart changed', async () => {
    const { b, n0 } = await run({ board: 'twoTesla', text: 'make tesla weekly', ops: [TF('TSLA', 'W')] })
    expect(tfOf(b, 'TSLA').includes('W')).toBe(false)
    expect(asked(n0)).toBe(true)
  }, 40000)
  it('a company NOT on the board ("make netflix weekly", the model guessing NVDA) → asked, nothing changed', async () => {
    const { b, n0 } = await run({ text: 'make netflix weekly', ops: [TF('NVDA', 'W')] })
    expect(tfOf(b, 'NVDA')).not.toEqual(['W'])
    expect(asked(n0)).toBe(true)
  }, 40000)
  it('a LOOK-ALIKE: "make Microsoft weekly" with only AMD shown → asked, the AMD chart unchanged', async () => {
    const { b, n0 } = await run({ board: 'amd', text: 'make Microsoft weekly', ops: [TF('AMD', 'W')] })
    expect(tfOf(b, 'AMD')).not.toEqual(['W'])
    expect(asked(n0)).toBe(true)
  }, 40000)
  it('an AMBIGUOUS name ("zentra": two companies) → asked, nothing changed', async () => {
    const { b, n0 } = await run({ board: 'zentra', text: 'make zentra weekly', ops: [TF('ZENA', 'W')] })
    expect(tfOf(b, 'ZENA')).not.toEqual(['W'])
    expect(asked(n0)).toBe(true)
  }, 40000)
  it('NO ticker-search answer in time → asked as today, nothing changed', async () => {
    searchHangs = true
    const { b, n0 } = await run({ text: 'make tesla weekly', ops: [TF('TSLA', 'W')] })
    expect(tfOf(b, 'TSLA')).not.toEqual(['W'])
    expect(asked(n0)).toBe(true)
  }, 40000)
  it('AUDIT R3: more than 3 words that could be names → none of them is grounded for the resolver; asked, nothing changed', async () => {
    const { b, n0 } = await run({ text: 'make tesla zorbly quandix frimple weekly', ops: [TF('TSLA', 'W')] })
    expect(queried.length).toBeLessThanOrEqual(3)
    expect(queried.filter(q => ['quandix', 'frimple'].includes(q))).toEqual([])
    expect(tfOf(b, 'TSLA')).not.toEqual(['W'])
    expect(asked(n0)).toBe(true)
  }, 40000)
  it('a chart-writing plan whose words name NO company triggers zero ticker searches (no name lookup is added to the turn)', async () => {
    for (const text of ['make the chart weekly', 'switch it to weekly', 'weekly please']) {
      queried = []
      const { b } = await run({ board: 'amd', text, ops: [TF('AMD', 'W')] })
      expect(queried, text).toEqual([])
      expect(tfOf(b, 'AMD'), text).toEqual(['W'])
      cleanup()
    }
  }, 60000)
  it('AUDIT-2 #4015: an everyday word the search knows only as a TICKER ("couple") is no company name — the unnamed 2-chart plan is still PROPOSED, never "You named couple"', async () => {
    const { b, n0, kinds } = await run({ text: 'could you make a couple of these a bit slower for me', ops: [TF('SPY', 'W'), TF('QQQ', 'W')] })
    expect(kinds, JSON.stringify(kinds)).not.toContain('clarify-target-ticker')
    expect(screen.getByTestId('agent-transcript').textContent).not.toMatch(/You named couple/)
    expect(asked(n0)).toBe(true)
    expect(tfOf(b, 'SPY')).not.toEqual(['W'])
  }, 40000)
})
