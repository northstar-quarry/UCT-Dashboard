// Through the REAL panel (model scripted with the CORRECT plan): "show Flagged in the other one" after the left Watchlist widget
// was put on Flagged. On master 73763502c14 the requested list name "Flagged" named the LEFT widget, the plan was re-aimed there
// and the reply was "Nothing to change — It already shows “Flagged”." (the request not done, said as if it were). Now: never a
// silent no-op on the widget already showing it — the member is asked which widget ("the other one" names none), nothing changed.
// Also: "…in the right watchlist" acts on the right widget (master asked: two names). Safety: "the other one" is asked, never picked
// by elimination (AUDIT #1027 (b)). Evidence: LOCAL native Windows Node, jsdom, SIMULATED model.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { allCapabilityNames, getCapability } from './capabilities'
import { _resetAgentConfig } from './agentClient'
import { makeBoard } from './__fixtures__/board'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
import AgentPanel from './AgentPanel'
registerBuiltins()

const CFG = { stream: false, nl1: false, news: false, data: false, scan: false, planner: 'v1', coach: false, routing_v2: true, members: false }
let plan, recs
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
const show = (widget, source) => ({ action: 'watchlist.showList', target: 'board', args: { widget, source, name: null } })
beforeEach(() => {
  plan = null; recs = []
  _resetAgentConfig()
  try { localStorage.clear() } catch { /* */ }
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    if (url === '/api/agent/turn' || url === '/api/agent/turn/stream') {
      return json({ conversationId: 'c1', envelope: { disposition: plan ? 'apply' : 'answer', reply: plan ? '' : 'ok', question: null, ops: plan || [], unsupported_category: null }, usage: { model_calls: 1 } })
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
    fireEvent.change(box, { target: { value: t } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(box.value).toBe(''), { timeout: 4000 })
    await waitFor(() => expect(document.querySelector('[data-testid=agent-typing]')).toBeNull(), { timeout: 8000 })
    await new Promise(r => setTimeout(r, 200))
  }
  const shows = () => Object.fromEntries(b.state.widgets.filter(w => w.type === 'watchlist').map(w => [w.id, w.opts?.watchName]))
  return { say, shows }
}
const transcript = () => screen.getByTestId('agent-transcript').textContent

describe('the execute path: the registered capability\'s resolveArgs', () => {
  it('watchlist.showList resolveArgs passes the requested list: "show Flagged in the other one" is asked, never the left widget', () => {
    const b = makeBoard([{ id: 'C', type: 'chart', x: 0, y: 0, w: 16, h: 20, color: 'N' }, { ...WL('WL', 16), opts: { watchKey: 'flagged', watchName: 'Flagged', watchTab: 'mine' } }, WL('WR', 20)], { 'N:C': 'NVDA', 'N:WL': 'NVDA', 'N:WR': 'NVDA' })
    const r = getCapability('watchlist.showList').resolveArgs({ widget: 'WR', source: 'flagged', name: null }, b.host, 'show Flagged in the other one', { approved: false })
    expect(r?.args?.widget).not.toBe('WL')
    expect(r?.ask).toBeTruthy()
  })
})

describe('the requested list is no name for the widget already showing it (panel)', () => {
  it('"show Flagged in the other one": asked which widget, never a silent no-op on the left one', async () => {
    const { say, shows } = await mount()
    await say('show Flagged in the left watchlist', [show('WL', 'flagged')])
    expect(shows()).toEqual({ WL: 'Flagged', WR: 'Momentum' })
    const n0 = recs.length
    await say('show Flagged in the other one', [show('WR', 'flagged')])
    const kinds = recs.slice(n0).map(r => r?.outcomeData?.kind)
    expect(kinds, 'never the no-op').not.toContain('noop')
    expect(transcript()).not.toMatch(/already shows “Flagged”/)
    expect(kinds).toContain('clarify-watchlist-widget')
    expect(shows(), 'nothing changed before the member picks').toEqual({ WL: 'Flagged', WR: 'Momentum' })
  }, 30000)
  // (also red on master: "right" named the right widget and "Flagged" the left one → two names → asked, never done)
  it('"show Flagged in the right watchlist" acts on the right one', async () => {
    const { say, shows } = await mount()
    await say('show Flagged in the left watchlist', [show('WL', 'flagged')])
    await say('show Flagged in the right watchlist', [show('WL', 'flagged')])
    expect(shows()).toEqual({ WL: 'Flagged', WR: 'Flagged' })
  }, 30000)
})
