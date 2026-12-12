// ── a2x-08 (12-09, AUDIT-2 HOLD on #4414, pin 1): a STREAMED reply on a v1 turn the model declares UNSUPPORTED ─────────────
//
// With streaming on, the model's prose arrives line by line BEFORE the final envelope says `unsupported`. When the member's
// words name a part no action can do (notDone.js), the fixed "Not done: …" line IS the reply: the streamed line must go
// (live.settle(null)), never be kept or replaced by the final prose — no sentence of it may stay to claim a change.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { _resetAgentConfig } from './agentClient'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
import AgentPanel from './AgentPanel'

const LINE = 'Not done: I can’t place trades or orders — UCT doesn’t connect to a broker.'
const STREAMED = 'I placed your order for 100 shares'
const PROSE = 'I placed your order for 100 shares of AAPL at the market.'
const host = { charts: { list: () => [], read: () => null }, otherWidgets: () => [] }
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
const env = (disposition, reply, extra = {}) => ({ disposition, reply, question: null, ops: [], unsupported_category: null, ...extra })
const final = (e) => ({ t: 'final', conversationId: 'ac_s', turnId: 1, envelope: e, usage: { citations: [] } })

let urls, records, streamCtl
function install() {
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const u = String(url)
    urls.push(u)
    if (u === '/api/agent/config') return json({ stream: true })
    if (u === '/api/agent/record') { records.push(init.body ? JSON.parse(init.body) : null); return json({ ok: true }) }
    if (u === '/api/agent/turn/stream') {
      const body = new ReadableStream({ start(c) { streamCtl = c; c.enqueue(new TextEncoder().encode(': open\n\n')) } })
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }
    return json({ conversations: [] })
  })
}
const send = (ev) => streamCtl.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(ev)}\n\n`))

beforeEach(() => {
  try { localStorage.clear(); localStorage.setItem('uct.agent.welcomed.anon', '1') } catch { /* */ }
  _resetAgentConfig()
  urls = []; records = []; streamCtl = null
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('v1 streaming × unsupported trade request', () => {
  it('the streamed prose arrives first, then the fixed line IS the reply: none of the streamed prose stays, recorded as not-done', async () => {
    install()
    render(<AgentPanel host={host} onClose={() => {}} />)
    await waitFor(() => expect(urls).toContain('/api/agent/config'))
    await new Promise(r => setTimeout(r, 0))
    const box = screen.getByLabelText('Message UCT Agent')
    fireEvent.change(box, { target: { value: 'buy 100 shares of AAPL' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(streamCtl).not.toBeNull())
    send({ t: 'delta', text: STREAMED })
    await waitFor(() => expect(screen.getByText(STREAMED)).toBeTruthy())          // the prose was on screen first
    send(final(env('unsupported', PROSE, { unsupported_category: 'trading' })))
    streamCtl.close()
    await waitFor(() => expect(screen.queryByTestId('agent-typing')).toBeNull())
    await waitFor(() => expect(screen.getByTestId('agent-transcript').textContent).toContain(LINE))
    const t = screen.getByTestId('agent-transcript').textContent
    expect(t).not.toContain('I placed your order')
    await waitFor(() => expect(records.filter(r => r?.outcomeData?.kind === 'not-done').map(r => r.outcome)).toEqual([LINE]))
  })
})
