// P8 SLICE 1 — THE WIDGET REFERENT, through the REAL panel (model scripted with the CORRECT plan). Needless-ask probe 2 (2026-12-07):
// after a turn on ONE Watchlist widget, "put it back on its list picker" / "turn off the flash in it" asked "which one?" every time
// (M9 5/5, X4 8/8). whichWidget now lets the PLAN's widget stand when it is the one the previous turn changed, the words point back
// by the chart path's own reader ("it", "that one") and nothing makes it stale. Pins: red on master 73763502c14. Twins: asked
// before and after — no prior turn, a prior turn on a chart, "the other one", an unrelated message between, a prior turn on both
// widgets, and a plan aimed at a different widget (never re-aimed). Evidence: LOCAL native Windows Node, jsdom, SIMULATED model.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { allCapabilityNames } from './capabilities'
import { _resetAgentConfig } from './agentClient'
import { makeBoard } from './__fixtures__/board'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
import AgentPanel from './AgentPanel'
import { recentWidget } from './useAgent'
import { createMemory } from './memory'
registerBuiltins()

const CFG = { stream: false, nl1: false, news: false, data: false, scan: false, planner: 'v1', coach: false, routing_v2: true, members: false }
let plan, recs
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
const show = (widget, source) => ({ action: 'watchlist.showList', target: 'board', args: { widget, source, name: null } })
const opt = (widget, key, value) => ({ action: 'widget.setOption', target: 'board', args: { widget, key, value } })
beforeEach(() => {
  plan = null; recs = []
  _resetAgentConfig()
  try { localStorage.clear() } catch { /* */ }
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    if (url === '/api/agent/turn' || url === '/api/agent/turn/stream') {
      return json({ conversationId: 'c1', envelope: { disposition: plan ? 'apply' : 'answer', reply: plan ? '' : 'Here is an answer.', question: null, ops: plan || [], unsupported_category: null }, usage: { model_calls: 1 } })
    }
    if (url === '/api/agent/config') return json(CFG)
    if (url === '/api/agent/record') { recs.push(body); return json({ conversationId: 'c1' }) }
    return json({ conversations: [] })
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); _resetAgentConfig() })

const WL = (id, x) => ({ id, type: 'watchlist', x, y: 0, w: 4, h: 20, color: 'N', opts: { watchKey: `user:${id}`, watchName: 'Momentum', watchTab: 'mine' } })
async function mount() {
  const b = makeBoard([{ id: 'C', type: 'chart', x: 0, y: 0, w: 16, h: 20, color: 'N' }, WL('WL', 16), WL('WR', 20)], { 'N:C': 'NVDA', 'N:WL': 'NVDA', 'N:WR': 'NVDA' })
  render(<AgentPanel host={b.host} onClose={() => {}} />)
  await waitFor(() => expect(allCapabilityNames().includes('watchlist.showList')).toBe(true), { timeout: 8000 })
  const box = screen.getByLabelText('Message UCT Agent')
  const say = async (t, p) => {
    await waitFor(() => { expect(box.disabled).toBe(false); expect(document.querySelector('[data-testid=agent-typing]')).toBeNull() }, { timeout: 8000 })
    plan = p
    const n0 = recs.length
    fireEvent.change(box, { target: { value: t } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(box.value).toBe(''), { timeout: 4000 })
    await waitFor(() => expect(document.querySelector('[data-testid=agent-typing]')).toBeNull(), { timeout: 8000 })
    await new Promise(r => setTimeout(r, 200))
    return recs.slice(n0).map(r => r?.outcomeData?.kind)
  }
  const keys = () => Object.fromEntries(b.state.widgets.filter(w => w.type === 'watchlist').map(w => [w.id, w.opts?.watchKey ?? null]))
  return { say, keys, b }
}
const asked = (kinds) => kinds.some(k => /^clarify/.test(String(k)))
const FLAG_LEFT = ['show Flagged in the left watchlist', [show('WL', 'flagged')]]
const FLAG_RIGHT = ['show Flagged in the right watchlist', [show('WR', 'flagged')]]

describe('pins: the previous turn\'s widget is the one meant (asked on master)', () => {
  it('"now put it back on its list picker" after the left widget changed → the left widget, no question', async () => {
    const { say, keys } = await mount()
    await say(...FLAG_LEFT)
    expect(keys()).toEqual({ WL: 'flagged', WR: 'user:WR' })
    const kinds = await say('now put it back on its list picker', [show('WL', 'picker')])
    expect(asked(kinds), kinds.join()).toBe(false)
    expect(keys()).toEqual({ WL: null, WR: 'user:WR' })
  }, 30000)
  it('"put that one back on its picker" after the right widget changed → the right widget', async () => {
    const { say, keys } = await mount()
    await say(...FLAG_RIGHT)
    const kinds = await say('put that one back on its picker', [show('WR', 'picker')])
    expect(asked(kinds), kinds.join()).toBe(false)
    expect(keys()).toEqual({ WL: 'user:WL', WR: null })
  }, 30000)
  it('a widget option ("turn off the flash in it too") is not asked about either (execute path, resolveArgs)', async () => {
    const { say, keys } = await mount()
    await say(...FLAG_LEFT)
    const kinds = await say('and turn off the flash in it too', [opt('WL', 'tint', false)])
    expect(kinds, 'not asked which Watchlist').not.toContain('clarify-arg')
    expect(keys().WR, 'the right widget untouched').toBe('user:WR')
  }, 30000)
})

describe('twins: still asked (before and after)', () => {
  it('no previous turn: "put it back on its list picker" → asked', async () => {
    const { say, keys } = await mount()
    expect(asked(await say('put it back on its list picker', [show('WL', 'picker')]))).toBe(true)
    expect(keys()).toEqual({ WL: 'user:WL', WR: 'user:WR' })
  }, 30000)
  it('the previous turn was on a chart: "show Flagged in it" → asked', async () => {
    const { say } = await mount()
    await say('Change NVDA to weekly', [{ action: 'chart.setTimeframe', target: 'C', args: { timeframe: 'W' } }])
    expect(asked(await say('show Flagged in it', [show('WL', 'flagged')]))).toBe(true)
  }, 30000)
  it('"put the other one back on its picker" with the plan on the previous widget → asked, never that widget', async () => {
    const { say, keys } = await mount()
    await say(...FLAG_LEFT)
    expect(asked(await say('put it in the other one instead, back on its picker', [show('WL', 'picker')]))).toBe(true)
    expect(keys()).toEqual({ WL: 'flagged', WR: 'user:WR' })
  }, 30000)
  it('an unrelated message in between (nothing committed): "put it back on its picker" → asked', async () => {
    const { say, keys } = await mount()
    await say(...FLAG_LEFT)
    await say('what does the Momentum list track?', null)
    expect(asked(await say('put it back on its picker', [show('WL', 'picker')]))).toBe(true)
    expect(keys()).toEqual({ WL: 'flagged', WR: 'user:WR' })
  }, 30000)
  it('a plan aimed at the OTHER widget is never re-aimed onto the previous one → asked', async () => {
    const { say, keys } = await mount()
    await say(...FLAG_LEFT)
    expect(asked(await say('put it back on its picker', [show('WR', 'picker')]))).toBe(true)
    expect(keys()).toEqual({ WL: 'flagged', WR: 'user:WR' })
  }, 30000)
})

// recentWidget (useAgent): the referent the panel passes to whichWidget — the cases a single panel turn cannot set up
describe('recentWidget: live only for ONE widget of the previous turn, on this board, with words that point back', () => {
  const host = (epoch) => ({ epoch: () => epoch })
  const after = (ops, epoch = 'e1') => {
    const m = createMemory()
    m.beginTurn()
    m.noteChange({ ops, epoch })
    m.beginTurn()
    return m
  }
  const SHOW = (w) => ({ action: 'watchlist.showList', target: 'board', args: { widget: w, source: 'flagged', name: null } })
  it('one widget, "it" → that widget; "that one" → that widget', () => {
    expect(recentWidget(after([SHOW('WL')]), host('e1'), 'put it back on its picker')).toBe('WL')
    expect(recentWidget(after([SHOW('WL')]), host('e1'), 'put that one back on its picker')).toBe('WL')
  })
  it('the previous turn changed BOTH widgets → none', () => {
    expect(recentWidget(after([SHOW('WL'), SHOW('WR')]), host('e1'), 'put it back on its picker')).toBe(null)
  })
  it('another layout since (epoch) → none', () => {
    expect(recentWidget(after([SHOW('WL')], 'e1'), host('e2'), 'put it back on its picker')).toBe(null)
  })
  it('words that do not point back, or say "the other one" → none', () => {
    expect(recentWidget(after([SHOW('WL')]), host('e1'), 'show Flagged in the watchlist')).toBe(null)
    expect(recentWidget(after([SHOW('WL')]), host('e1'), 'put it on the other one')).toBe(null)
  })
  it('a message in between that committed nothing (pronounLive) → none', () => {
    const m = after([SHOW('WL')])
    m.beginTurn()
    expect(recentWidget(m, host('e1'), 'put it back on its picker')).toBe(null)
  })
  it('a previous turn on a chart only → none', () => {
    expect(recentWidget(after([{ action: 'chart.setTimeframe', target: 'C', args: { timeframe: 'W' } }]), host('e1'), 'show Flagged in it')).toBe(null)
  })
})
