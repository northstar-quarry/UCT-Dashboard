// P0 OBSERVABILITY (contextDigest.js; C:/w/DESIGN-CONVERSATIONAL-CONTEXT-1207.md §4 P0): every turn records, as CODES only, what
// context it started with and who asked — through the REAL panel, with a scripted model. Nothing reaches the model, and nothing a
// member typed, no ticker, label or ref appears in the codes. Invented symbols only.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { allCapabilityNames } from './capabilities'
import { _resetAgentConfig } from './agentClient'
import { makeBoard } from './__fixtures__/board'
import { PROD_KINDS } from './qa/capabilityRegression/testing/registry'
import { createMemory } from './memory'
import { contextDigest, askCode, outsideCounts } from './contextDigest'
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

describe('contextDigest / askCode / outsideCounts (unit)', () => {
  it('a fresh conversation: no previous change, no subject, no click', () => {
    const b = four(); const m = createMemory(); m.beginTurn()
    b.host.charts.selected = () => null
    expect(contextDigest({ memory: m, host: b.host })).toMatchObject({ prev: 'none', prevCharts: 0, subject: false, sel: false, charts: 4, sets: 0, mem: [] })
  })
  it('right after a one-chart change: previous, 1 chart, subject, memory keys by NAME', () => {
    const b = four(); const m = createMemory()
    m.beginTurn(); m.noteChange({ ops: [{ action: 'chart.setTimeframe', target: 'BL', args: { timeframe: 'W' } }], chartSymbol: 'NVDA' })
    m.beginTurn()
    b.host.charts.selected = () => 'TR'
    const d = contextDigest({ memory: m, host: b.host })
    expect(d).toMatchObject({ prev: 'previous', prevCharts: 1, pronounLive: true, subject: true, sel: true, charts: 4 })
    expect(d.mem).toEqual(['last_change', 'subject_chart'])
    expect(codesOnly(b, d)).toEqual([])
  })
  it('an unrelated turn since: older, pronoun not live', () => {
    const m = createMemory()
    m.beginTurn(); m.noteChange({ ops: [{ action: 'chart.setTimeframe', target: 'BL', args: { timeframe: 'W' } }] })
    m.beginTurn(); m.beginTurn()
    expect(contextDigest({ memory: m, host: four().host })).toMatchObject({ prev: 'older', pronounLive: false })
  })
  it('askCode: rail kinds and cards are codes; anything else is no ask', () => {
    expect(askCode('clarify-unnamed-chart')).toBe('rail:clarify-unnamed-chart')
    expect(askCode('clarify-target')).toBe('rail:clarify-target')
    expect(askCode('proposed')).toBe('card')
    expect(askCode('applied')).toBeNull()
    expect(askCode('clarify-<b>')).toBeNull()
  })
  it('outsideCounts: offered vs dropped for size', () => {
    expect(outsideCounts([{ name: 'a' }, { name: 'study.run' }], [{ name: 'study.run' }, { name: 'study.catalog' }])).toEqual({ offered: 1, dropped: 1 })
    expect(outsideCounts([{ name: 'a' }], [])).toEqual({ offered: 0, dropped: 0 })
  })
})

describe('P0 through the real panel: codes on the turn trace and on the record telemetry; nothing sent to the model', () => {
  it('a rail ask (fast "Which chart?") records who asked and the context the turn had', async () => {
    const b = four(); b.host.charts.selected = () => null
    const say = await mount(b)
    await say('make it weekly')
    const t = sendTurns().at(-1)
    expect(t.ctx).toMatchObject({ prev: 'none', sel: false, charts: 4, ask: 'rail:clarify-target' })
    const r = recs.find(x => x?.outcomeData?.kind === 'clarify-target')
    expect(r?.telemetry?.ctx).toMatchObject({ ask: 'rail:clarify-target', prev: 'none' })
    expect(codesOnly(b, t.ctx)).toEqual([])
  }, 40000)
  it('a MODEL question records ask=model, and a follow-up turn sees the previous change', async () => {
    const b = four(); b.host.charts.selected = () => null
    const say = await mount(b)
    plan = [TF('NVDA', 'W')]
    await say('Change NVDA to weekly')
    disp = 'clarify'
    await say('and also the scale, how about it?')
    const t = sendTurns().at(-1)
    expect(t.ctx).toMatchObject({ prev: 'previous', prevCharts: 1, subject: true, ask: 'model' })
    expect(t.ctx.outside).toEqual(expect.objectContaining({ offered: expect.any(Number), dropped: expect.any(Number) }))
    expect(codesOnly(b, t.ctx)).toEqual([])
  }, 40000)
  it('the model request carries no `ctx` (prompt bytes unchanged)', async () => {
    const b = four(); b.host.charts.selected = () => null
    const say = await mount(b)
    disp = 'clarify'
    await say('and also the scale, how about it?')
    expect(turns.length).toBeGreaterThan(0)
    for (const body of turns) expect(JSON.stringify(body)).not.toMatch(/"ctx"|"pronounLive"|"prevCharts"/)
  }, 40000)
})
