// T-002 (ENG-TRACKED): the chat's naming call waits until the turn SETTLES. The server's reply says `nameAfterSettle`; the
// browser posts /api/agent/settle ONCE, only after the whole message is done (its reroute / repair / rail challenge included,
// so naming can never take the call the reroute needs), and never waits on it (no added latency on the turn).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { mergeChartSettings } from '../components/chart/chartDefaults'
import { registerBuiltins } from './builtins'
import { turnReply, settleTurns, _resetSettle } from './agentClient'
import AgentPanel from './AgentPanel'

registerBuiltins()

const env = (disposition, ops = [], extra = {}) => ({ disposition, reply: '', question: null, ops, unsupported_category: null, ...extra })
const type = (text) => {
  const box = screen.getByLabelText('Message UCT Agent')
  fireEvent.change(box, { target: { value: text } })
  fireEvent.keyDown(box, { key: 'Enter' })
}
function makeHost() {
  const st = { stored: null, tf: 'D', symbol: 'SPY' }
  const read = (ref) => (ref === 'w1' ? { ref, label: 'Chart (SPY)', symbol: st.symbol, tf: st.tf, stored: st.stored, cs: mergeChartSettings(st.stored || {}), linkedCount: 0 } : null)
  return {
    charts: { list: () => [read('w1')], read, commit(ref, patch) { if ('settings' in patch) st.stored = patch.settings; if ('tf' in patch) st.tf = patch.tf; return true } },
    otherWidgets: () => [], raw: () => st,
  }
}

let turns, log, settleHangs
beforeEach(() => {
  turns = []; log = []; settleHangs = false
  _resetSettle()
  try { localStorage.clear() } catch { /* */ }
  globalThis.fetch = vi.fn(async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null
    const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
    if (url === '/api/agent/turn') {
      const t = turns.shift()
      log.push(body.reroute ? 'turn:reroute' : 'turn')
      return json({ conversationId: 'ac_1', turnId: 1, envelope: t.envelope, usage: { citations: [] }, ...(t.settle ? { nameAfterSettle: true, settleRequest: 41 } : {}) })
    }
    if (url === '/api/agent/settle') { log.push(`settle:${body.conversationId}:${body.request}`); return settleHangs ? new Promise(() => {}) : json({ naming: true }) }
    if (url === '/api/agent/record') return json({ conversationId: 'ac_1' })
    if (String(url).startsWith('/api/agent/conversations')) return json({ conversations: [] })
    return json({})
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const WEEKLY = env('apply', [{ action: 'chart.setTimeframe', target: 'c1', args: { timeframe: 'W' } }])
const NEED_CHARTS = env('clarify', [], { need_groups: ['charts'], question: { text: 'Looking at more of UCT…', choices: [] } })

describe('naming after the turn settles (the panel)', () => {
  it('a first message that is rerouted: settle is posted ONCE, after the reroute call — never before it', async () => {
    const host = makeHost()
    turns.push({ envelope: NEED_CHARTS, settle: true }, { envelope: WEEKLY, settle: true })
    render(<AgentPanel host={host} onClose={() => {}} />)
    type('Rename my Growth watchlist to Leaders')
    await screen.findByText(/Switched timeframe to Weekly/)
    await waitFor(() => expect(log).toContain('settle:ac_1:41'))
    expect(log).toEqual(['turn', 'turn:reroute', 'settle:ac_1:41'])
  })

  it('a reply that does not ask for it posts no settle', async () => {
    const host = makeHost()
    turns.push({ envelope: WEEKLY, settle: false })
    render(<AgentPanel host={host} onClose={() => {}} />)
    type('Rename my Growth watchlist to Leaders')
    await screen.findByText(/Switched timeframe to Weekly/)
    await new Promise(r => setTimeout(r, 50))
    expect(log).toEqual(['turn'])
  })

  it('settled once: the next message does not post it again; the turn never waits on it (a settle that never answers)', async () => {
    const host = makeHost()
    settleHangs = true
    turns.push({ envelope: WEEKLY, settle: true }, { envelope: env('answer', [], { reply: 'Done here.' }), settle: false })
    render(<AgentPanel host={host} onClose={() => {}} />)
    type('Rename my Growth watchlist to Leaders')
    await screen.findByText(/Switched timeframe to Weekly/)
    await waitFor(() => expect(log).toEqual(['turn', 'settle:ac_1:41']))
    type('what about the other one')
    await screen.findByText(/Done here\./)
    await new Promise(r => setTimeout(r, 50))
    expect(log).toEqual(['turn', 'settle:ac_1:41', 'turn'])
  })
})

describe('naming after the turn settles (agentClient)', () => {
  const reply = (extra) => ({ ok: true, data: { conversationId: 'c9', envelope: env('answer'), ...extra } })
  it('settleTurns posts each asked-for chat once, with the request its reply named, and only what a valid reply asked for', () => {
    turnReply(reply({ nameAfterSettle: true, settleRequest: 5 }))
    turnReply({ ok: true, data: { conversationId: 'c7', envelope: env('answer'), nameAfterSettle: true } })   // no request named: no settle
    turnReply(reply({ nameAfterSettle: 'yes' }))                                   // only a literal true asks
    turnReply({ ok: true, data: { conversationId: 'c8', envelope: { disposition: 'nope' }, nameAfterSettle: true } })   // malformed: a failed turn
    settleTurns()
    settleTurns()
    const posts = fetch.mock.calls.filter(([u]) => u === '/api/agent/settle')
    expect(posts.map(([, i]) => JSON.parse(i.body))).toEqual([{ conversationId: 'c9', request: 5 }])
  })
})
