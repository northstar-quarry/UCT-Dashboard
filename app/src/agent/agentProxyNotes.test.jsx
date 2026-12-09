// RESEARCH QUALITY (owner bar 2026-12-03; C:/w/pl-notes/RESEARCH-QUALITY-1207.md): a research answer that studies a
// declared STAND-IN (SPY for the S&P 500, ...) says so as its own visible line — never only inside a collapsed Details.
// The server marks the read (`proxy`, its catalog's fixed sentence, gateway UCT_AGENT_PROXY_NOTES); the panel says it
// once per turn whichever tool read it (marketdata/client.js takeProxyNotes). Real panel (AgentPanel + useAgent),
// scripted model, synthetic envelopes only.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react'
import { registerBuiltins, registerServerGatedBuiltins } from './builtins'
import './terminalWaves'
import { loadAgentConfig, _resetAgentConfig } from './agentClient'
import { resolveEnvelope } from './marketdata/__fixtures__/fakeResolve'
import { takeProxyNotes, readData, _proxyNotesHeld } from './marketdata/client'
import { getCapability } from './capabilities'
import { currentTurnId } from './trace'
import { _resetScreenerCache, loadMeta } from './capabilities/screener'
import { makeBoard } from './__fixtures__/board'
import { _resetHistoryForTest } from './capabilities/history'
import { _resetTerminalWave6ForTest } from './capabilities/terminalDataWave6'
import AgentPanel from './AgentPanel'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

const SPY_LINE = 'Using SPY (S&P 500 ETF) as the S&P 500 stand-in.'
const QQQ_LINE = 'Using QQQ (Nasdaq-100 ETF) as the Nasdaq-100 stand-in.'
const KINDS = ['history.eventStudy', 'seasonality.stock', 'instrument.resolve']
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json' } })
const base = (kind) => ({ contract: 'MD-1.0', kind, status: 'ok', freshness: 'historical', as_of: '2026-10-30T20:00:00Z', fetched_at: '2026-11-03T15:30:05Z',
  delay_s: null, stale: false, source: 'test', coverage: null, provider_calls: 0, notes: [] })

const study = (sym) => ({ ...base('history.eventStudy'), data: { symbol: sym,
  request: { condition: { series: { kind: 'technical', symbol: sym, indicator: 'day_pct' }, op: 'below', threshold: -3 }, symbol: sym, horizons: [{ sessions: 20 }], start: '2015-01-01' },
  study: { lead: `${sym} one-day change (%) below -3.0%: 12 events between 2015-01-02 and 2026-10-30. Forward ${sym} price returns from the event-day close:`,
    text: 'LEAD\n• 20 trading sessions: up 8 of 12 (67%), median +0.90%.',
    table: { columns: [{ key: 'window', label: 'Window' }, { key: 'n', label: 'Events' }, { key: 'median', label: 'Median' }], rows: [{ window: '20 trading sessions', n: '12', median: '+0.90%' }] }, caveats: [] },
  summary: { status: 'ok', events_used: 12, events_detected: 12, study_start: '2015-01-02', study_end: '2026-10-30', price_last: '2026-10-30', price_first: '2010-01-04',
    horizons: [{ label: '20 trading sessions', n: 12, incomplete: 0 }], small_sample: false, series_label: `${sym} one-day change (%)` },
  coverage: { price_first: '2010-01-04', price_last: '2026-10-30', study_start: '2015-01-02', study_end: '2026-10-30' }, method: {}, notes: [] } })

const seasonality = () => ({ ...base('seasonality.stock'), data: { last_bar: '2026-10-30', first_bar: '2010-01-04', min_years: 5, sessions: 4000, full_months: 190,
  read_at: '2026-11-02T15:00:00Z', latest_completed_session: '2026-10-30',
  months: Array.from({ length: 12 }, (_, i) => ({ month: i + 1, n: 15, median_pct: (i - 5) * 0.4, avg_pct: (i - 5) * 0.3, pct_up: 60 })), weekdays: [] } })

let plans, reads
// `proxy`: the sentence the server's gateway put on the read (null = the flag off, or not a declared stand-in)
function wire(proxyFor) {
  plans = []; reads = []
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    if (url === '/api/agent/config') return json({ stream: false, nl1: false, data: true, scan: false, data_kinds: KINDS })
    if (url === '/api/agent/turn') { const e = plans.shift(); return json({ conversationId: 'c', envelope: e ? e(body) : { disposition: 'answer', reply: 'ok', question: null, unsupported_category: null, ops: [] }, usage: {} }) }
    if (url === '/api/agent/data') {
      reads.push(body.kind)
      if (body.kind === 'instrument.resolve') return json(resolveEnvelope(body.params))
      const sym = body.params?.symbol
      const e = body.kind === 'history.eventStudy' ? study(sym) : seasonality()
      const p = proxyFor(body.kind, sym)
      return json({ ...e, params_echo: body.params, ...(p ? { proxy: p } : {}) })
    }
    if (url === '/api/agent/record') return json({ conversationId: 'c' })
    return json({ conversations: [] })
  })
}
const ops = (...list) => (b) => ({ disposition: 'apply', reply: '', question: null, unsupported_category: null,
  ops: list.map(([action, args]) => ({ action, target: b.context.stockData?.[0]?.ref, args })) })
const event = (symbol) => ['history.afterEvent', { symbol, indicator: 'day_pct', period: null, op: 'below', threshold: -3, horizons: [20], since: '2015-01-01', last: null }]

async function ask(text) {
  await loadAgentConfig(); registerServerGatedBuiltins()
  const board = makeBoard([{ id: 'c1', type: 'chart', x: 0, y: 0, w: 12, h: 20 }], { A: 'AAPL' })
  render(<AgentPanel host={board.host} onClose={() => {}} />)
  const box = screen.getByLabelText('Message UCT Agent')
  fireEvent.change(box, { target: { value: text } }); fireEvent.keyDown(box, { key: 'Enter' })
  await waitFor(() => expect(screen.getByTestId('agent-transcript').textContent).toMatch(/completed sessions|close to close/), { timeout: 10000 })
  await new Promise(r => setTimeout(r, 0))
  return screen.getByTestId('agent-transcript')
}
// the line the member sees WITHOUT opening Details: the transcript's text with every <details> body removed
const visible = (el) => { const c = el.cloneNode(true); c.querySelectorAll('details').forEach(d => d.remove()); return c.textContent }
const count = (s, sub) => s.split(sub).length - 1

describe('a research answer on a declared stand-in says so, visibly, whichever tool read it', () => {
  beforeEach(() => { _resetAgentConfig(); _resetHistoryForTest(); _resetTerminalWave6ForTest() })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); _resetHistoryForTest(); _resetTerminalWave6ForTest(); _resetAgentConfig() })

  it('event study on SPY: the server\'s sentence is its own visible line', async () => {
    wire((kind, sym) => (sym === 'SPY' ? SPY_LINE : null))
    plans.push(ops(event('SPY')))
    const t = await ask('what did the S&P 500 do in the 20 sessions after it fell 3% in a day since 2015')
    expect(reads).toContain('history.eventStudy')
    expect(visible(t)).toContain(SPY_LINE)
  }, 30000)

  it('seasonality on QQQ: the same, with no code of its own', async () => {
    wire((kind, sym) => (sym === 'QQQ' ? QQQ_LINE : null))
    plans.push(ops(['stock.seasonality', { symbol: 'QQQ' }]))
    const t = await ask('how does the nasdaq 100 usually do by month')
    expect(reads).toContain('seasonality.stock')
    expect(visible(t)).toContain(QQQ_LINE)
  }, 30000)

  it('two reads of one stand-in in a turn: said once', async () => {
    wire((kind, sym) => (sym === 'SPY' ? SPY_LINE : null))
    plans.push(ops(event('SPY'), ['stock.seasonality', { symbol: 'SPY' }]))
    const t = await ask('S&P 500 after 3% down days since 2015 and its seasonality')
    expect(reads.filter(k => k !== 'instrument.resolve')).toEqual(['history.eventStudy', 'seasonality.stock'])
    expect(count(visible(t), SPY_LINE)).toBe(1)
  }, 30000)

  it('no `proxy` on the read (flag off, or NVDA): no line, the answer is as before', async () => {
    wire(() => null)
    plans.push(ops(event('NVDA')))
    const t = await ask('how did NVDA do 20 sessions after 3% down days since 2015')
    expect(t.textContent).not.toMatch(/stand-in/)
  }, 30000)

  it("only the catalog's wording is shown: a sentence carrying a value or free text never reaches the turn", async () => {
    const { readData } = await import('./marketdata/client')
    wire(() => null)
    await loadAgentConfig()
    for (const bad of ['Using SPY (S&P 500 ETF) as the S&P 500 stand-in, up 12.34%.', 'SPY closed at $512.30.', 'Using SPY (S&P 500 ETF at $512.30) as the S&P 500 stand-in.']) {
      globalThis.fetch = vi.fn(async () => json({ ...base('history.eventStudy'), data: {}, proxy: bad }))
      await readData('history.eventStudy', { symbol: 'SPY' }, { turnId: 'tv' })
      expect(takeProxyNotes('tv'), bad).toEqual([])
    }
    for (const good of [SPY_LINE, QQQ_LINE, 'Using DIA (Dow Jones Industrial Average ETF) as the Dow Jones Industrial Average stand-in.', 'Using MDY (S&P MidCap 400 ETF) as the S&P MidCap 400 stand-in.', 'Using IWM (Russell 2000 ETF) as the Russell 2000 stand-in.']) {
      globalThis.fetch = vi.fn(async () => json({ ...base('history.eventStudy'), data: {}, proxy: good }))
      await readData('history.eventStudy', { symbol: 'X' }, { turnId: 'tg' })
      expect(takeProxyNotes('tg')).toEqual([good])
    }
  })

  it('a refused read never carries a sentence into the turn', async () => {
    const { readData } = await import('./marketdata/client')
    wire(() => SPY_LINE)
    await loadAgentConfig()
    globalThis.fetch = vi.fn(async () => json({ ...base('history.eventStudy'), status: 'refused', data: null, proxy: SPY_LINE }))
    await readData('history.eventStudy', { symbol: 'SPY' }, { turnId: 'tr' })
    expect(takeProxyNotes('tr')).toEqual([])
  })
})

// ── NOT the answers block: a compose PRODUCER run at Apply (compose.js cap.produce). No shipped producer reads a disclosed
// kind today; the pin wraps screener.run's own producer with one such read, so the note can only be said at the turn's end.
describe('the stand-in is said at the turn\'s end, whatever path read it; nothing is left behind', () => {
  const UNIVERSE = Array.from({ length: 6 }, (_, i) => ({ ticker: `T${i + 1}`, adr_pct: 6 + i, price: 20 + i }))
  let restore = null
  beforeEach(() => { _resetAgentConfig(); _resetScreenerCache(); try { localStorage.clear() } catch { /* */ } })
  afterEach(() => { if (restore) restore(); restore = null; cleanup(); vi.restoreAllMocks(); _resetAgentConfig() })

  for (const via of ['typed', 'clicked']) it(`a producer at Apply (${via}) reads SPY: the line is shown, and the turn holds no note afterwards`, async () => {
    const envelopes = []
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body) : null
      if (url === '/api/agent/config') return json({ stream: false, nl1: false, data: true, scan: false, data_kinds: KINDS })
      if (url === '/api/screener/fields') return json({ fields: [{ key: 'adr_pct', label: 'ADR %', type: 'range', unit: '%' }] })
      if (url === '/api/screener/saved-screens') return json({ saved: [], starters: [] })
      if (url === '/api/screener/scan') return json({ total: UNIVERSE.length, rows: UNIVERSE.slice(0, body.page_size), snapshot_date: '2026-10-07' })
      if (url === '/api/agent/turn') return json({ conversationId: 'c', envelope: envelopes.shift() || { disposition: 'answer', reply: 'ok', question: null, unsupported_category: null, ops: [] }, usage: {} })
      if (url === '/api/agent/data') return json({ ...study('SPY'), params_echo: body.params, proxy: SPY_LINE })
      if (url === '/api/agent/record') return json({ conversationId: 'c' })
      if (String(url).startsWith('/api/ticker-search')) return json({ results: [] })
      return json({ conversations: [] })
    })
    await loadAgentConfig()
    const cap = getCapability('screener.run')
    const produce = cap.produce
    cap.produce = async (...a) => { await readData('history.eventStudy', { symbol: 'SPY' }, { turnId: currentTurnId() }); return produce(...a) }
    restore = () => { cap.produce = produce }
    const board = makeBoard([], { A: 'AAPL' }, { watchlists: [{ id: 'm1', name: 'Momentum', symbols: ['T5'] }] })
    render(<AgentPanel host={board.host} onClose={() => {}} />)
    await loadMeta()
    const box = screen.getByLabelText('Message UCT Agent')
    const say = (t) => { fireEvent.change(box, { target: { value: t } }); fireEvent.keyDown(box, { key: 'Enter' }) }
    envelopes.push({ disposition: 'propose', reply: '', question: null, unsupported_category: null, ops: [
      { action: 'screener.run', target: 's1', args: { filters: [{ field: 'adr_pct', op: 'gt', value: 5, max: null }], sort_field: null, sort_dir: null, mode: 'new', show: null, as: 'screen1' } },
      { action: 'watchlist.create', target: 'w3', args: { name: 'High ADR', as: 'new1' } },
      { action: 'watchlist.add', target: 'new1', args: { symbols: { from: 'screen1', top: 3 } } }] })
    say('Find stocks with ADR above 5%, then put the top 3 in a watchlist called High ADR.')
    await screen.findByTestId('agent-proposal', {}, { timeout: 6000 })
    expect(screen.getByTestId('agent-transcript').textContent).not.toContain(SPY_LINE)     // nothing read yet
    await readData('history.eventStudy', { symbol: 'SPY' }, { turnId: 'turn-A-ended' })   // an ended turn's untaken set
    expect(_proxyNotesHeld()).toBe(1)
    if (via === 'typed') say('do it')
    else fireEvent.click(within(screen.getByTestId('agent-proposal')).getByRole('button', { name: /^apply/i }))
    await screen.findByTestId('agent-receipt', {}, { timeout: 6000 })
    await waitFor(() => expect(visible(screen.getByTestId('agent-transcript'))).toContain(SPY_LINE), { timeout: 6000 })
    await waitFor(() => expect(_proxyNotesHeld()).toBe(0), { timeout: 6000 })            // taken at the turn's end
  }, 30000)

  it('take(turn) returns ONLY that turn\'s notes (mutant J7: another turn\'s set never comes back)', async () => {
    globalThis.fetch = vi.fn(async (url) => (url === '/api/agent/config'
      ? json({ stream: false, nl1: false, data: true, scan: false, data_kinds: KINDS })
      : json({ ...study('QQQ'), proxy: QQQ_LINE })))
    await loadAgentConfig()
    await readData('history.eventStudy', { symbol: 'QQQ' }, { turnId: 'turn-A' })
    expect(takeProxyNotes('turn-B')).toEqual([])
    expect(takeProxyNotes('turn-A')).toEqual([QQQ_LINE])
    expect(_proxyNotesHeld()).toBe(0)
  })
})

describe('a turn that ended before its notes were taken never leaks into the next turn', () => {
  beforeEach(() => { _resetAgentConfig(); _resetHistoryForTest(); _resetTerminalWave6ForTest() })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); _resetHistoryForTest(); _resetTerminalWave6ForTest(); _resetAgentConfig() })

  // turn A read QQQ and ended with its notes untaken (refused / superseded): a read under A's own id, never taken
  const orphanA = async () => { await readData('history.eventStudy', { symbol: 'QQQ' }, { turnId: 'turn-A-ended' }) }

  it('turn B reads SPY: B shows its own line, never A\'s; nothing is held afterwards', async () => {
    wire((kind, sym) => (sym === 'SPY' ? SPY_LINE : sym === 'QQQ' ? QQQ_LINE : null))
    await loadAgentConfig()
    await orphanA()
    expect(_proxyNotesHeld()).toBe(1)
    plans.push(ops(event('SPY')))
    const t = await ask('what did the S&P 500 do in the 20 sessions after it fell 3% in a day since 2015')
    expect(visible(t)).toContain(SPY_LINE)
    expect(t.textContent).not.toContain(QQQ_LINE)
    await waitFor(() => expect(_proxyNotesHeld()).toBe(0))
  }, 30000)

  it('turn B reads nothing: A\'s set is dropped at B\'s start and never shown', async () => {
    wire((kind, sym) => (sym === 'QQQ' ? QQQ_LINE : null))
    await loadAgentConfig()
    await orphanA()
    expect(_proxyNotesHeld()).toBe(1)
    registerServerGatedBuiltins()
    const board = makeBoard([{ id: 'c1', type: 'chart', x: 0, y: 0, w: 12, h: 20 }], { A: 'AAPL' })
    render(<AgentPanel host={board.host} onClose={() => {}} />)
    const box = screen.getByLabelText('Message UCT Agent')
    fireEvent.change(box, { target: { value: 'what can you do' } }); fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(_proxyNotesHeld()).toBe(0), { timeout: 8000 })
    await waitFor(() => { if (screen.queryByTestId('agent-typing')) throw new Error('busy') }, { timeout: 8000 })
    expect(screen.getByTestId('agent-transcript').textContent).not.toContain(QQQ_LINE)
  }, 30000)
})
