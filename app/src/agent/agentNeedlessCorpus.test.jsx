// THE NEEDLESS-ASK CORPUS through the REAL panel (C:/w/INVESTIGATION-NEEDLESS-ASK-ROOT-1207.md §2; cases from the 12-05 probe,
// C:/w/PREMUTANT-needless/cases*.json, all labelled ACT). The model is scripted with the CORRECT plan, so any question or card is
// UCT's own. On master d1aab8fc4b6 the investigation measured 12 asks (unnamed-chart 8, fast clarify-target 4) + 5 needless proposal
// cards; S1 (#4006 → #4010 → #4015 + the shared resolver API) must leave NONE. Invented symbols only.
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
let plan, recs
const NAMES = { tesla: [{ ticker: 'TSLA', name: 'Tesla Inc' }], nvidia: [{ ticker: 'NVDA', name: 'NVIDIA Corporation' }] }
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
const env = (o = {}) => ({ conversationId: 'c1', envelope: { disposition: 'answer', reply: 'ok', question: null, ops: [], unsupported_category: null, ...o }, usage: { model_calls: 1 } })
const script = (body) => {
  if (!plan) return env()
  const ctx = body.context || {}
  const refOf = (sym, action) => {
    const sec = action.startsWith('indicator.') ? (ctx.indicatorEdits || ctx.charts || []) : (ctx.charts || [])
    return sec.find(r => r.symbol === sym || String(r.label || '').includes(`(${sym})`))?.ref || 'c999'
  }
  return env({ disposition: 'apply', reply: '', ops: plan.map(([sym, action, args]) => ({ action, target: refOf(sym, action), args })) })
}
beforeEach(() => {
  plan = null; recs = []
  _resetAgentConfig()
  try { localStorage.clear() } catch { /* */ }
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    if (url === '/api/agent/turn' || url === '/api/agent/turn/stream') return json(script(body))
    if (url === '/api/agent/config') return json(CFG)
    if (url === '/api/agent/record') { recs.push(body); return json({ conversationId: 'c1' }) }
    // the app's own ticker search (family 3 grounds company names through it): invented rows, the /api/ticker-search shape
    if (String(url).startsWith('/api/ticker-search')) {
      const q = decodeURIComponent(/[?&]q=([^&]*)/.exec(url)?.[1] || '').toLowerCase()
      return json({ results: NAMES[q] || [] })
    }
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
const OP = {
  TF: (sym, tf) => [sym, 'chart.setTimeframe', { timeframe: tf }],
  LOG: (sym) => [sym, 'chart.setScale', { scale: 'log' }],
  LINE: (sym) => [sym, 'chart.setType', { type: 'line' }],
  RSI: (sym) => [sym, 'indicator.add', { defId: 'rsi', inputs: null }],
  SYM: (sym, to) => [sym, 'chart.setSymbol', { symbol: to }],
}
const ops = (p) => p.map(([k, ...a]) => OP[k](...a))
const NVDA_W = [['Change NVDA to weekly', [['TF', 'NVDA', 'W']]]]
const NT_W = [['Set NVDA and TSLA to weekly', [['TF', 'NVDA', 'W'], ['TF', 'TSLA', 'W']]]]

// [id, board, prior, text, plan, sel]
export const CORPUS = [
  ['A1', 'four', NVDA_W, 'now log scale', [['LOG', 'NVDA']]],
  ['A2', 'four', NVDA_W, 'also switch to a line chart please', [['LINE', 'NVDA']]],
  ['A3', 'four', NVDA_W, 'make it log scale', [['LOG', 'NVDA']]],
  ['A4', 'two', [['Change TSLA to hourly', [['TF', 'TSLA', '60']]]], 'and put the log scale on too', [['LOG', 'TSLA']]],
  ['A5', 'four', NVDA_W, 'add RSI as well', [['RSI', 'NVDA']]],
  ['A6', 'four', NVDA_W, 'actually make that daily again and use a line chart', [['TF', 'NVDA', 'D'], ['LINE', 'NVDA']]],
  ['A7', 'four', NVDA_W, 'put RSI on it and switch it to a line chart', [['RSI', 'NVDA'], ['LINE', 'NVDA']]],
  ['A8', 'two', NVDA_W, 'now log scale', [['LOG', 'NVDA']]],
  ['A9', 'three', [['Change QQQ to weekly', [['TF', 'QQQ', 'W']]]], 'line chart too', [['LINE', 'QQQ']]],
  ['A10', 'four', NVDA_W, 'switch that to log', [['LOG', 'NVDA']]],
  ['A11', 'four', NVDA_W, 'make that one hourly instead', [['TF', 'NVDA', '60']]],
  ['A12', 'four', NVDA_W, 'hmm, go back to daily and add a log scale', [['TF', 'NVDA', 'D'], ['LOG', 'NVDA']]],
  ['A13', 'four', [['Switch NVDA to a line chart and set it to weekly', [['LINE', 'NVDA'], ['TF', 'NVDA', 'W']]]], 'now log scale too', [['LOG', 'NVDA']]],
  ['A14', 'four', [['Put the bottom left chart on a log scale', [['LOG', 'NVDA']]]], 'and weekly', [['TF', 'NVDA', 'W']]],
  ['A15', 'four', NVDA_W, 'put its scale on log and make it a line chart', [['LOG', 'NVDA'], ['LINE', 'NVDA']]],
  ['N1', 'four', NT_W, 'now put them on a log scale', [['LOG', 'NVDA'], ['LOG', 'TSLA']]],
  ['N2', 'four', NT_W, 'switch both of those to line charts', [['LINE', 'NVDA'], ['LINE', 'TSLA']]],
  ['N3', 'four', NT_W, 'add RSI to those two', [['RSI', 'NVDA'], ['RSI', 'TSLA']]],
  ['N3b', 'four', NT_W, 'put those two on a log scale', [['LOG', 'NVDA'], ['LOG', 'TSLA']]],
  ['N4', 'four', NT_W, 'now make the two of them line charts and log scale', [['LINE', 'NVDA'], ['LINE', 'TSLA'], ['LOG', 'NVDA'], ['LOG', 'TSLA']]],
  ['N5', 'four', NT_W, 'log scale as well', [['LOG', 'NVDA'], ['LOG', 'TSLA']]],
  ['N6', 'four', NT_W, 'switch them to line charts and hourly', [['LINE', 'NVDA'], ['LINE', 'TSLA'], ['TF', 'NVDA', '60'], ['TF', 'TSLA', '60']]],
  ['B1', 'four', [], 'make the nvda chart weekly', [['TF', 'NVDA', 'W']]],
  ['B2', 'four', [], 'put tsla on a log scale and make it a line chart', [['LOG', 'TSLA'], ['LINE', 'TSLA']]],
  ['B3', 'four', [], 'switch the nvidia chart to log scale', [['LOG', 'NVDA']]],
  ['B4', 'four', [], 'put tesla on a weekly chart', [['TF', 'TSLA', 'W']]],
  ['B5', 'two', [], 'make the nvidia one hourly', [['TF', 'NVDA', '60']]],
  ['C1', 'four', [], 'Change TSLA to a log scale', [['LOG', 'TSLA']]],
  ['C2', 'four', [], 'Set NVDA and TSLA to weekly', [['TF', 'NVDA', 'W'], ['TF', 'TSLA', 'W']]],
  ['D1', 'four', [], 'Change SPY to weekly and put QQQ on a log scale', [['TF', 'SPY', 'W'], ['LOG', 'QQQ']]],
  ['D2', 'four', [], 'Make SPY weekly and QQQ hourly, and leave NVDA and TSLA alone', [['TF', 'SPY', 'W'], ['TF', 'QQQ', '60']]],
  ['D3', 'four', [], "Switch NVDA to a line chart and set TSLA to log scale; don't touch the others", [['LINE', 'NVDA'], ['LOG', 'TSLA']]],
  ['D4', 'four', [], 'Add RSI to NVDA and TSLA and change SPY to weekly', [['RSI', 'NVDA'], ['RSI', 'TSLA'], ['TF', 'SPY', 'W']]],
  ['D5', 'four', [], 'Put SPY on weekly, QQQ on daily, NVDA on hourly and TSLA on a 15 minute chart', [['TF', 'SPY', 'W'], ['TF', 'QQQ', 'D'], ['TF', 'NVDA', '60'], ['TF', 'TSLA', '15']]],
  ['E1', 'four', [], 'Put the top left chart on a log scale', [['LOG', 'SPY']]],
  ['E2', 'four', [], 'Change the bottom right one to hourly', [['TF', 'TSLA', '60']]],
  ['E3', 'three', [], 'make the middle chart weekly', [['TF', 'QQQ', 'W']]],
  ['E4', 'two', [], 'set the right chart to weekly and the left one to hourly', [['TF', 'TSLA', 'W'], ['TF', 'NVDA', '60']]],
  ['E5', 'four', [], 'make the top left chart weekly and add RSI to the bottom right one', [['TF', 'SPY', 'W'], ['RSI', 'TSLA']]],
  ['F1', 'four', [], 'Put every chart on a log scale', [['LOG', 'SPY'], ['LOG', 'QQQ'], ['LOG', 'NVDA'], ['LOG', 'TSLA']]],
  ['F2', 'four', [], 'set all four charts to weekly', [['TF', 'SPY', 'W'], ['TF', 'QQQ', 'W'], ['TF', 'NVDA', 'W'], ['TF', 'TSLA', 'W']]],
  ['F3', 'two', [], 'make both charts hourly', [['TF', 'NVDA', '60'], ['TF', 'TSLA', '60']]],
  ['J1', 'four', [], 'Set every chart to weekly except TSLA', [['TF', 'SPY', 'W'], ['TF', 'QQQ', 'W'], ['TF', 'NVDA', 'W']]],
  ['J2', 'four', [], 'Change all the charts to hourly but leave SPY alone', [['TF', 'QQQ', '60'], ['TF', 'NVDA', '60'], ['TF', 'TSLA', '60']]],
  ['G1', 'four', [], 'make this weekly', [['TF', 'NVDA', 'W']], 'BL'],
  ['G2', 'four', [], 'switch to log scale and a line chart', [['LOG', 'NVDA'], ['LINE', 'NVDA']], 'BL'],
  ['G3', 'four', [], 'add RSI to this chart', [['RSI', 'NVDA']], 'BL'],
  ['G4', 'four', [], 'put TSLA on a log scale', [['LOG', 'TSLA']], 'BL'],
  ['P1', 'four', NVDA_W, 'do the same for TSLA', [['TF', 'TSLA', 'W']]],
  ['P2', 'two', NVDA_W, 'now the other one too', [['TF', 'TSLA', 'W']]],
  ['S1', 'four', [], 'Change the NVDA chart to AMD', [['SYM', 'NVDA', 'AMD']]],
]

const ASK = (k) => /^clarify/.test(k || '') || k === 'proposed'
async function runCase([, board, prior, text, p, sel = null]) {
  const b = BOARDS[board]()
  b.host.charts.selected = () => sel
  const say = await mount(b)
  for (const [t, pp] of prior) { plan = ops(pp); await say(t) }
  plan = ops(p)
  const n0 = recs.length
  await say(text)
  return recs.slice(n0).map(r => r?.outcomeData?.kind)
}

describe('the needless-ask corpus: every ACT case acts (no question, no "I wasn\'t sure" card)', () => {
  const seen = []
  it.each(CORPUS.map(c => [c[0], c]))('%s', async (_, c) => {
    const kinds = await runCase(c)
    seen.push([c[0], kinds.filter(ASK)])
    expect(kinds.filter(ASK), `${c[0]} ${JSON.stringify(kinds)}`).toEqual([])
  }, 60000)
  it('summary (the PR body counts)', () => {
    const asks = seen.filter(([, a]) => a.some(k => k !== 'proposed'))
    const cards = seen.filter(([, a]) => a.includes('proposed'))
    // eslint-disable-next-line no-console
    console.log(`[needless-corpus] cases=${seen.length} asks=${asks.length} [${asks.map(x => `${x[0]}:${x[1].join('+')}`).join(' ')}] proposals=${cards.length} [${cards.map(x => x[0]).join(' ')}]`)
    expect(seen.length).toBe(CORPUS.length)
  })
})
