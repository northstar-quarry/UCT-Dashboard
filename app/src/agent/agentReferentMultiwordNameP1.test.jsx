// PHASE 1 EVIDENCE ONLY (no code): MULTI-WORD company names ("bank of america", "advanced micro devices"), the first gap family 3
// (#4015) left uncovered. Today a name is grounded one WORD at a time, so a multi-word name never identifies its chart (a needless
// "Which chart?" on a 2x2) and, on a one-chart board, nothing reads it at all (the chart shown is written, whatever it shows).
// Each case states the TARGET behaviour; the failures on this commit are the evidence. Invented ticker-search rows only.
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
const BAC = { ticker: 'BAC', name: 'Bank of America Corp' }, AMDR = { ticker: 'AMD', name: 'Advanced Micro Devices Inc' }
const ROWS = {
  // a phrase query finds the company; a single word of it finds it too, among others (a real search's shape), never an exact name
  'bank of america': [BAC], bank: [BAC, { ticker: 'BK', name: 'Bank of New York Mellon Corp' }], america: [BAC, { ticker: 'AMX', name: 'America Movil' }],
  'advanced micro devices': [AMDR], advanced: [AMDR], micro: [AMDR, { ticker: 'MCHP', name: 'Microchip Technology Inc' }], devices: [AMDR],
  'bank of zentra': [{ ticker: 'BZA', name: 'Bank of Zentra Inc' }, { ticker: 'BZB', name: 'Bank of Zentra Corp' }], zentra: [],
}
const grid = (syms) => makeBoard(Object.keys(syms).map((id, i) => ({ id, type: 'chart', x: (i % 2) * 12, y: Math.floor(i / 2) * 10, w: 12, h: 10, color: 'N' })),
  Object.fromEntries(Object.entries(syms).map(([k, v]) => [`N:${k}`, v])))
const BOARDS = {
  four: () => grid({ TL: 'SPY', TR: 'QQQ', BL: 'BAC', BR: 'AMD' }),
  bk: () => makeBoard([{ id: 'A', type: 'chart', x: 0, y: 0, w: 24, h: 20, color: 'N' }], { 'N:A': 'BK' }),
  amdOnly: () => makeBoard([{ id: 'A', type: 'chart', x: 0, y: 0, w: 24, h: 20, color: 'N' }], { 'N:A': 'AMD' }),
  twoBac: () => grid({ TL: 'BAC', TR: 'QQQ', BL: 'BAC', BR: 'AMD' }),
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

const DIRECT = (kinds) => kinds.filter(k => /^clarify/.test(k || '') || k === 'proposed')

describe('multi-word names: the name identifies its one chart (target: no "Which chart?")', () => {
  it('"make bank of america weekly" (2x2, BAC shown once) → the BAC chart weekly, nothing asked', async () => {
    const { b, kinds } = await run({ text: 'make bank of america weekly', ops: [TF('BAC', 'W')] })
    expect(DIRECT(kinds), JSON.stringify(kinds)).toEqual([])
    expect(tfOf(b, 'BAC')).toEqual(['W'])
  }, 40000)
  it('"put advanced micro devices on an hourly chart" (2x2) → the AMD chart hourly, nothing asked', async () => {
    const { b, kinds } = await run({ text: 'put advanced micro devices on an hourly chart', ops: [TF('AMD', '60')] })
    expect(DIRECT(kinds), JSON.stringify(kinds)).toEqual([])
    expect(tfOf(b, 'AMD')).toEqual(['60'])
  }, 40000)
})

describe('multi-word names MUST ASK (target: nothing written)', () => {
  it('LOOK-ALIKE: "make bank of america weekly" with only BK (Bank of New York Mellon) shown → asked, BK unchanged', async () => {
    const { b, n0 } = await run({ board: 'bk', text: 'make bank of america weekly', ops: [TF('BK', 'W')] })
    expect(tfOf(b, 'BK')).not.toEqual(['W'])
    expect(asked(n0)).toBe(true)
  }, 40000)
  it('a company NOT on the board: "make bank of america weekly" with only AMD shown → asked, AMD unchanged', async () => {
    const { b, n0 } = await run({ board: 'amdOnly', text: 'make bank of america weekly', ops: [TF('AMD', 'W')] })
    expect(tfOf(b, 'AMD')).not.toEqual(['W'])
    expect(asked(n0)).toBe(true)
  }, 40000)
  it('the ticker of the name on TWO charts → asked, neither BAC chart changed', async () => {
    const { b, n0 } = await run({ board: 'twoBac', text: 'make bank of america weekly', ops: [TF('BAC', 'W')] })
    expect(tfOf(b, 'BAC').includes('W')).toBe(false)
    expect(asked(n0)).toBe(true)
  }, 40000)
  it('an AMBIGUOUS multi-word name ("bank of zentra": two companies) with only AMD shown → asked, AMD unchanged', async () => {
    const { b, n0 } = await run({ board: 'amdOnly', text: 'make bank of zentra weekly', ops: [TF('AMD', 'W')] })
    expect(tfOf(b, 'AMD')).not.toEqual(['W'])
    expect(asked(n0)).toBe(true)
  }, 40000)
})
