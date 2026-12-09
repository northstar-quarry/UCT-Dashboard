// The quotes push keeps its stream-edge entitlement fresh (lib/edgeEntitlement.js), exactly as the bars pool does:
// the `uct_chart_edge` cookie is re-minted by /api/auth/me while a quote connection is wanted, before a reopen after
// the hidden-tab close, and ONCE after a refusal. An expired cookie is refused by stream-edge and the Worker serves the
// stream from web instead (edge/bars-edge-router/stream.js), the leader the push exists to spare.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import * as qp from './quotePush'
import * as edge from './edgeEntitlement'
import * as bars from './barsStreamManager'
import { setDeskHidden } from './deskVisibility'

class FakeEventSource {
  static instances = []
  constructor(url) {
    this.url = url
    this.listeners = {}
    this.closed = false
    this.readyState = 0            // CONNECTING
    FakeEventSource.instances.push(this)
  }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn) }
  close() { this.closed = true; this.readyState = 2 }
  emitOpen() { this.readyState = 1; this.onopen?.() }
  emitEvent(type, obj) { for (const fn of this.listeners[type] || []) fn({ data: JSON.stringify(obj) }) }
  // the answer was not a 200 event stream (a 401, a 503): the browser fails the connection, CLOSED, never opened
  emitRefused() { this.readyState = 2; this.onerror?.() }
  // a network blip: the browser would retry by itself (CONNECTING)
  emitDrop() { this.readyState = 0; this.onerror?.() }
}
const open = () => FakeEventSource.instances.filter((e) => !e.closed)
const meCalls = () => fetch.mock.calls.filter((c) => c[0] === '/api/auth/me').length
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }

let answerMe        // resolves the /me in flight (a deferred answer, so "before it answered" is observable)
let hidden = false

beforeEach(() => {
  vi.useFakeTimers()
  FakeEventSource.instances = []
  globalThis.EventSource = FakeEventSource
  globalThis.requestAnimationFrame = () => 0
  globalThis.cancelAnimationFrame = () => {}
  globalThis.fetch = vi.fn(() => new Promise((r) => { answerMe = () => r({ ok: true }) }))
  hidden = false
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  localStorage.clear()
  localStorage.setItem('uct.quotePush', '1')
  qp._resetForTests()
  edge._resetEdgeEntitlementForTests()
})

afterEach(() => {
  setDeskHidden(false)
  qp._resetForTests()
  bars._resetForTests()
  edge._resetEdgeEntitlementForTests()
  vi.useRealTimers()
})

const settle = () => vi.advanceTimersByTime(qp.SET_DEBOUNCE_MS + 5)
const setHidden = (h) => { hidden = h; document.dispatchEvent(new Event('visibilitychange')) }

describe('the keeper is held while a quote connection is wanted', () => {
  it('re-mints every EDGE_REFRESH_MS while a connection is wanted, and stops when none is', () => {
    qp.setTickers('rest', ['AAPL'])
    settle()
    expect(open()).toHaveLength(1)
    expect(meCalls()).toBe(0)
    vi.advanceTimersByTime(edge.EDGE_REFRESH_MS)
    expect(meCalls()).toBe(1)
    expect(fetch.mock.calls[0][1]).toMatchObject({ credentials: 'same-origin', cache: 'no-store' })
    vi.advanceTimersByTime(edge.EDGE_REFRESH_MS)
    expect(meCalls()).toBe(2)
    qp.setTickers('rest', [])
    settle()
    vi.advanceTimersByTime(edge.EDGE_REFRESH_MS * 3)
    expect(meCalls()).toBe(2)
  })

  it('keeps holding through an error backoff: the connection is still wanted', () => {
    qp.setTickers('rest', ['AAPL'])
    settle()
    open()[0].emitOpen()
    open()[0].emitDrop()
    expect(open()).toHaveLength(0)
    vi.advanceTimersByTime(edge.EDGE_REFRESH_MS)
    expect(meCalls()).toBe(1)
  })

  it('the flag off (the kill switch) holds nothing', () => {
    localStorage.removeItem('uct.quotePush')
    localStorage.setItem('uct.quotePush.disabled', '1')
    qp.setTickers('rest', ['AAPL'])
    settle()
    vi.advanceTimersByTime(edge.EDGE_REFRESH_MS * 2)
    expect(meCalls()).toBe(0)
  })

  it('ONE timer for the bars pool and the quotes push together: one /me per tick, not one per stream', () => {
    edge.holdEdgeFresh('bars', true)
    qp.setTickers('rest', ['AAPL'])
    settle()
    vi.advanceTimersByTime(edge.EDGE_REFRESH_MS)
    expect(meCalls()).toBe(1)
    qp.setTickers('rest', [])       // the quotes let go; the bars still hold
    settle()
    vi.advanceTimersByTime(edge.EDGE_REFRESH_MS)
    expect(meCalls()).toBe(2)
  })
})

describe('a reopen after the hidden-tab close re-mints first', () => {
  it('lets go while closed; on return asks /me and opens only once it has answered', async () => {
    qp.setTickers('rest', ['AAPL'])
    settle()
    setHidden(true)
    vi.advanceTimersByTime(qp.HIDDEN_CLOSE_MS)
    expect(open()).toHaveLength(0)
    vi.advanceTimersByTime(edge.EDGE_REFRESH_MS * 2)     // closed: the keeper was let go
    expect(meCalls()).toBe(0)
    setHidden(false)
    expect(meCalls()).toBe(1)
    await flush()
    expect(open(), 'opened before the re-mint answered').toHaveLength(0)
    answerMe()
    await flush()
    expect(open()).toHaveLength(1)
    expect(open()[0].url).toBe('/api/stream/quotes?tickers=AAPL&v=2')
  })

  it('the DESKTOP desk hidden (a minimised app: document.hidden stays false) closes it too, and reopens on return', async () => {
    qp.setTickers('rest', ['AAPL'])
    settle()
    expect(open()).toHaveLength(1)
    setDeskHidden(true)
    vi.advanceTimersByTime(qp.HIDDEN_CLOSE_MS)
    expect(open(), 'a minimised desktop kept its quote stream').toHaveLength(0)
    vi.advanceTimersByTime(edge.EDGE_REFRESH_MS * 2)
    expect(meCalls(), 'a minimised desktop kept re-minting').toBe(0)
    setDeskHidden(false)
    expect(meCalls()).toBe(1)
    answerMe()
    await flush()
    expect(open()).toHaveLength(1)
  })

  it('a re-mint that never answers holds the reopen at most EDGE_REMINT_WAIT_MS', async () => {
    qp.setTickers('rest', ['AAPL'])
    settle()
    setHidden(true)
    vi.advanceTimersByTime(qp.HIDDEN_CLOSE_MS)
    setHidden(false)
    vi.advanceTimersByTime(edge.EDGE_REMINT_WAIT_MS)
    await flush()
    expect(open()).toHaveLength(1)
  })
})

describe('a refusal re-mints once, then reconnects', () => {
  it('refused before it opened: one /me, and the reconnect waits for it, not for the backoff', async () => {
    qp.setTickers('rest', ['AAPL'])
    settle()
    open()[0].emitRefused()
    expect(open()).toHaveLength(0)
    expect(meCalls()).toBe(1)
    answerMe()
    await flush()
    expect(open(), 'the reconnect after the re-mint').toHaveLength(1)
    expect(FakeEventSource.instances).toHaveLength(2)
  })

  it('refused again: no second re-mint, the ordinary backoff', async () => {
    qp.setTickers('rest', ['AAPL'])
    settle()
    open()[0].emitRefused()
    answerMe()
    await flush()
    open()[0].emitRefused()
    expect(meCalls()).toBe(1)
    await flush()
    expect(open()).toHaveLength(0)
    vi.advanceTimersByTime(2000)
    expect(open()).toHaveLength(1)
  })

  it('a successful open ends the streak: a later refusal re-mints again', async () => {
    qp.setTickers('rest', ['AAPL'])
    settle()
    open()[0].emitRefused()
    answerMe()
    await flush()
    open()[0].emitOpen()
    open()[0].emitDrop()                 // dropped after it had opened: the ordinary backoff
    expect(meCalls()).toBe(1)
    vi.advanceTimersByTime(2000)
    open()[0].emitRefused()
    expect(meCalls()).toBe(2)
  })

  it('a drop (not a refusal) never re-mints', () => {
    qp.setTickers('rest', ['AAPL'])
    settle()
    open()[0].emitDrop()
    expect(meCalls()).toBe(0)
  })

  it('a connection no longer wanted when the re-mint answers is not reopened', async () => {
    qp.setTickers('rest', ['AAPL'])
    settle()
    open()[0].emitRefused()
    qp.setTickers('rest', [])
    settle()
    answerMe()
    await flush()
    expect(open()).toHaveLength(0)
  })

  it('health is not changed by the re-mint path: a refused push is not healthy', async () => {
    qp.setTickers('rest', ['AAPL'])
    settle()
    open()[0].emitRefused()
    expect(qp.isHealthy()).toBe(false)
  })
})

describe('one authority for the cadence', () => {
  const ROOT = path.resolve(globalThis.process.cwd(), '..')        // vitest runs in app/
  it('the bars pool re-exports the keeper\'s number instead of restating it', () => {
    expect(bars.EDGE_REFRESH_MS).toBe(edge.EDGE_REFRESH_MS)
    for (const f of ['app/src/lib/barsStreamManager.js', 'app/src/lib/quotePush.js']) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8')
      expect(src.includes("'/api/auth/me'"), `${f} re-mints on its own`).toBe(false)
      expect(/EDGE_REFRESH_MS\s*=/.test(src), `${f} restates the cadence`).toBe(false)
    }
  })

  it('re-mints inside the server\'s token life (api/chart_edge_token.py DEFAULT_TTL_SECONDS)', () => {
    const py = fs.readFileSync(path.join(ROOT, 'api/chart_edge_token.py'), 'utf8')
    const ttl = Number((py.match(/^DEFAULT_TTL_SECONDS = (\d+)/m) || [])[1])
    expect(ttl, 'read the server TTL').toBeGreaterThan(0)
    expect(edge.EDGE_REFRESH_MS + edge.EDGE_REMINT_WAIT_MS).toBeLessThan(ttl * 1000)
  })
})
