// INSTANT "it" / "them" RECENCY (references.subjectTarget / pluralTarget): a remembered subject binds a bare pronoun on the INSTANT
// path (no model in the loop) only while it is still the conversation's live subject — memory.pronounLive(): the immediately
// previous member message (or this one) committed a change or pointed back at the conversation's objects. On master the chart
// still EXISTED but had gone stale: after an unrelated turn, "put a 34 EMA on it" wrote the old chart. Through the real panel with
// a scripted model. Invented symbols only.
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
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
const env = (o = {}) => ({ conversationId: 'c1', envelope: { disposition: 'answer', reply: 'ok', question: null, ops: [], unsupported_category: null, ...o }, usage: { model_calls: 1 } })
const script = (body) => {
  if (!plan) return env()
  const ctx = body.context || {}
  return env({ disposition: 'apply', reply: '', ops: plan.map(([sym, action, args]) => ({ action, target: (ctx.charts || []).find(r => r.symbol === sym)?.ref || 'c999', args })) })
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
    // the app's own ticker search knows the invented board symbols (a created chart's symbol is checked through it)
    if (String(url).startsWith('/api/ticker-search')) {
      const q = decodeURIComponent(/[?&]q=([^&]*)/.exec(url)?.[1] || '').toUpperCase()
      return json({ results: ['AMD', 'META', 'SPY', 'QQQ', 'NVDA', 'TSLA'].includes(q) ? [{ ticker: q, name: null }] : [] })
    }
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
const chartOf = (b, sym) => b.host.charts.list().find(c => c.symbol === sym)
const isLog = (b, sym) => !!chartOf(b, sym)?.cs?.logScale
const widgetOf = (b, sym) => b.state.widgets.find(w => w.id === chartOf(b, sym)?.ref)
// (the fixture's charts already carry an EMA 20, so the pins name an EMA 34, which no chart has. The fixture host refuses indicator
// writes, so the EMA pin shows the BINDING (master aims the op at the stale chart and is refused there; now it asks), and the
// write pins use chart-level settings: log scale, line chart)
const isLine = (b, sym) => (chartOf(b, sym)?.cs?.chartType || 'candles') === 'line'
const hasEma34 = (b, sym) => /"period":34[^}]*"maType":"ema"|"maType":"ema"[^}]*"period":34/.test(JSON.stringify(widgetOf(b, sym)?.opts || {}))
const askedSince = (n0) => recs.slice(n0).some(r => /^clarify/.test(r?.outcomeData?.kind || ''))

async function run(prior, text) {
  const b = four()
  b.host.charts.selected = () => null                      // NO click anywhere
  const say = await mount(b)
  for (const [t, p] of prior) { plan = p; await say(t) }
  plan = null
  const n0 = recs.length
  await say(text)
  return { b, n0 }
}
const NVDA_W = ['Change NVDA to weekly', [TF('NVDA', 'W')]]
const UNRELATED = ['what does RSI measure?', null]       // an instant answer: commits nothing, points back at nothing

describe('a STALE subject never binds a bare pronoun on the instant path (asked instead; nothing written)', () => {
  it('chart subject → an unrelated turn → "put a 34 EMA on it" (2+ charts, no click): NO write to the old chart; asked', async () => {
    const { b, n0 } = await run([NVDA_W, UNRELATED], 'put a 34 EMA on it')
    expect(hasEma34(b, 'NVDA'), JSON.stringify(widgetOf(b, 'NVDA')?.opts)).toBe(false)
    expect(b.host.charts.list().some(c => hasEma34(b, c.symbol))).toBe(false)
    expect(askedSince(n0)).toBe(true)
  }, 40000)
  it('chart subject → an unrelated turn → "make it log scale": NO write to the old chart; asked', async () => {
    const { b, n0 } = await run([NVDA_W, UNRELATED], 'make it log scale')
    expect(isLog(b, 'NVDA')).toBe(false)
    expect(askedSince(n0)).toBe(true)
  }, 40000)
  it('a SET subject → an unrelated turn → "make them log scale": neither old chart written; asked', async () => {
    const { b, n0 } = await run([['Set NVDA and TSLA to weekly', [TF('NVDA', 'W'), TF('TSLA', 'W')]], UNRELATED], 'make them log scale')
    expect(isLog(b, 'NVDA') || isLog(b, 'TSLA')).toBe(false)
    expect(askedSince(n0)).toBe(true)
  }, 40000)
})

describe('ACT twins: the legitimate follow-up RIGHT after the subject-setting turn still acts', () => {
  it('"make it a line chart" right after the change → that chart, no question', async () => {
    const { b, n0 } = await run([NVDA_W], 'make it a line chart')
    expect(isLine(b, 'NVDA')).toBe(true)
    expect(askedSince(n0)).toBe(false)
  }, 40000)
  it('"make it log scale" right after the change → that chart', async () => {
    const { b, n0 } = await run([NVDA_W], 'make it log scale')
    expect(isLog(b, 'NVDA')).toBe(true)
    expect(askedSince(n0)).toBe(false)
  }, 40000)
  it('"make them log scale" right after a two-chart change → both', async () => {
    const { b } = await run([['Set NVDA and TSLA to weekly', [TF('NVDA', 'W'), TF('TSLA', 'W')]]], 'make them log scale')
    expect(isLog(b, 'NVDA') && isLog(b, 'TSLA')).toBe(true)
  }, 40000)
  it('a chain of follow-ups keeps the thread: "make it log scale" → "make it a line chart" (both on that chart)', async () => {
    const { b, n0 } = await run([NVDA_W, ['make it log scale', null]], 'make it a line chart')
    expect(isLog(b, 'NVDA') && isLine(b, 'NVDA')).toBe(true)
    expect(askedSince(n0)).toBe(false)
  }, 40000)
})

describe('a SUBJECT CHANGE via a different chart moves "it" there (the old chart is never written)', () => {
  it('NVDA weekly → TSLA weekly → "make it log scale": TSLA, not NVDA', async () => {
    const { b, n0 } = await run([NVDA_W, ['Change TSLA to weekly', [TF('TSLA', 'W')]]], 'make it log scale')
    expect(isLog(b, 'TSLA')).toBe(true)
    expect(isLog(b, 'NVDA')).toBe(false)
    expect(askedSince(n0)).toBe(false)
  }, 40000)
  it('NVDA weekly → "Change TSLA to daily" (already daily: a no-op that commits nothing) → "make it log scale": NOT NVDA; asked', async () => {
    // master wrote NVDA here: the member's last words were about TSLA, but the no-op left NVDA as the remembered subject
    const { b, n0 } = await run([NVDA_W, ['Change TSLA to daily', [TF('TSLA', 'D')]]], 'make it log scale')
    expect(isLog(b, 'NVDA')).toBe(false)
    expect(askedSince(n0)).toBe(true)
  }, 40000)
})

// ── blind-review pins (#4171 R3/R4/R5): the word-bound subjects stay live, and a pronoun the instant path bound keeps the thread ──
const chartsAll = (b) => b.host.charts.list()
// two charts on the top half of the board: room below for the charts a creating request adds
const roomy = () => makeBoard([{ id: 'L', type: 'chart', x: 0, y: 0, w: 12, h: 10, color: 'N' }, { id: 'R', type: 'chart', x: 12, y: 0, w: 12, h: 10, color: 'N' }], { 'N:L': 'NVDA', 'N:R': 'TSLA' })
describe('word-bound subjects are not bare pronouns: they bind after an unrelated turn, WITHOUT asking (R4 / R5)', () => {
  it('"make the new one weekly" after an unrelated turn → the chart just created (withSubject reports live)', async () => {
    const b = roomy(); b.host.charts.selected = () => null
    const say = await mount(b)
    const before = new Set(chartsAll(b).map(c => c.ref))
    await say('add a chart for AMD')
    const made = chartsAll(b).filter(c => !before.has(c.ref))
    expect(made.length, JSON.stringify([chartsAll(b).map(c => c.symbol), recs.map(r => [r.outcomeData?.kind, r.outcome])])).toBe(1)
    await say(UNRELATED[0])
    const n0 = recs.length
    await say('make the new one weekly')
    expect(b.host.charts.read(made[0].ref).tf).toBe('W')
    expect(askedSince(n0)).toBe(false)
  }, 40000)
  it('"make the new charts weekly" after an unrelated turn → exactly the charts just created (withCreatedSet reports live)', async () => {
    const b = roomy(); b.host.charts.selected = () => null
    const say = await mount(b)
    const before = new Set(chartsAll(b).map(c => c.ref))
    await say('add charts for AMD and META')
    const made = chartsAll(b).filter(c => !before.has(c.ref))
    expect(made.length, JSON.stringify([chartsAll(b).map(c => c.symbol), recs.map(r => [r.outcomeData?.kind, r.outcome])])).toBe(2)
    await say(UNRELATED[0])
    const n0 = recs.length
    await say('make the new charts weekly')
    for (const c of made) expect(b.host.charts.read(c.ref).tf).toBe('W')
    for (const c of chartsAll(b).filter(x => before.has(x.ref))) expect(c.tf).not.toBe('W')
    expect(askedSince(n0)).toBe(false)
  }, 40000)
})

describe('a pronoun the instant path BOUND keeps the thread live even when its turn commits nothing (R3: noteEngaged)', () => {
  it('"make it weekly" while already weekly (a no-op) → "make it log scale" binds the same chart', async () => {
    const { b, n0 } = await run([NVDA_W, ['make it weekly', null]], 'make it log scale')
    expect(recs.some(r => r?.outcomeData?.kind === 'noop')).toBe(true)
    expect(isLog(b, 'NVDA')).toBe(true)
    expect(askedSince(n0)).toBe(false)
  }, 40000)
  it('"put a 34 EMA on it" refused on the chart → "make it log scale" binds the same chart', async () => {
    const { b, n0 } = await run([NVDA_W, ['put a 34 EMA on it', null]], 'make it log scale')
    expect(recs.some(r => /refused/.test(r?.outcomeData?.kind || ''))).toBe(true)
    expect(isLog(b, 'NVDA')).toBe(true)
    expect(askedSince(n0)).toBe(false)
  }, 40000)
})

describe('a "them" the instant path BOUND keeps the thread live even when its turn commits nothing (R7 / R8: pluralTarget → noteEngaged)', () => {
  it('2+ touched charts: "make them weekly" (already weekly, a no-op) → "make them log scale" binds both, no question', async () => {
    const { b, n0 } = await run([['Set NVDA and TSLA to weekly', [TF('NVDA', 'W'), TF('TSLA', 'W')]], ['make them weekly', null]], 'make them log scale')
    expect(recs.some(r => r?.outcomeData?.kind === 'noop')).toBe(true)
    expect(isLog(b, 'NVDA') && isLog(b, 'TSLA')).toBe(true)
    expect(isLog(b, 'SPY') || isLog(b, 'QQQ')).toBe(false)
    expect(askedSince(n0)).toBe(false)
  }, 40000)
  it('ONE touched chart on a board of 4: "make them weekly" (a no-op) → "make them log scale" binds that chart, no question', async () => {
    const { b, n0 } = await run([NVDA_W, ['make them weekly', null]], 'make them log scale')
    expect(recs.some(r => r?.outcomeData?.kind === 'noop')).toBe(true)
    expect(isLog(b, 'NVDA')).toBe(true)
    expect(isLog(b, 'SPY') || isLog(b, 'QQQ') || isLog(b, 'TSLA')).toBe(false)
    expect(askedSince(n0)).toBe(false)
  }, 40000)
})
