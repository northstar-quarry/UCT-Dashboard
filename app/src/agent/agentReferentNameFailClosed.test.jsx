// ⛔ FAIL CLOSED (AUDIT #4015 second review): nameConflict sits on the target-ticker rail, a wrong-chart safety rail. A check that
// cannot finish must ask TARGET_CHECK_FAILED and write nothing — never fall open. Real panel; the fault is injected in one read.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { allCapabilityNames } from './capabilities'
import { _resetAgentConfig } from './agentClient'
import { makeBoard } from './__fixtures__/board'
import { PROD_KINDS } from './qa/capabilityRegression/testing/registry'
import { _resetGrounding } from './nl/tickers'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
// ⛔ the ONE fault this file injects: the name check's own read of a grounded verdict throws for one invented word (longer than 5
// letters, so the target-ticker rail's own lowercase-ticker loop never reads it) — every other path is the real one
vi.mock('./nl/tickers', async (orig) => {
  const m = await orig()
  const boom = (input) => { if (String(input || '').toLowerCase() === 'boomcorp') throw new Error('injected') }
  return {
    ...m,
    groundingOf: (input) => { boom(input); return m.groundingOf(input) },
    // (multi-word names) the in-text verdict read too
    groundingInText: (input, text) => { boom(input); return m.groundingInText(input, text) },
  }
})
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

const TFAIL = "I couldn’t check which chart you mean, so nothing has changed yet. Which chart do you mean?"

describe('family 3: nameConflict fails CLOSED', () => {
  it('the name check throws ("make boomcorp weekly", one AMD chart) → the TARGET_CHECK_FAILED question, nothing written', async () => {
    const { b, n0 } = await run({ board: 'amd', text: 'make boomcorp weekly', ops: [TF('AMD', 'W')] })
    expect(tfOf(b, 'AMD')).not.toEqual(['W'])
    expect(asked(n0)).toBe(true)
    expect(screen.getByTestId('agent-transcript').textContent).toContain(TFAIL)
  }, 40000)
})
