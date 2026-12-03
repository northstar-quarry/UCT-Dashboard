// RESEARCH → EXECUTION × the newer master work (merge of origin/master into research-to-exec, 12-02): the REAL panel with a
// SCRIPTED model and SYNTHETIC study results (made-up symbols ZQ*, made-up dates; never a market value), as agentStudyToExec.
//   I1  exclusion: a study result + "chart them all EXCEPT X" never writes X — widget.addCharts and study.openCharts, in one
//       request and across turns (lastStudy). The model cannot drop X itself (it never sees the result), so UCT must hold it.
//   I2  #3650 same-sentence chart inheritance: "…open ZQX charts at those dates and switch to weekly" with ONE chart already on
//       the board — the elided "switch to weekly" belongs to the NEW charts (study.openCharts' timeframe), never the existing one.
//   I3  #3640 scan `base`: a saved-screen id string, never a reference — a kept study result can't become a scan's base.
// Each case runs with the request ledger at its default and `on` (the shadow census runs this file under `shadow`).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { registerBuiltins, registerServerGatedBuiltins } from './builtins'
import { getCapability } from './capabilities'
import { loadAgentConfig, _resetAgentConfig } from './agentClient'
import { _unregisterStudyForTest, studyArmed } from './capabilities/study'
import { _clearStudyResultsForTest } from './capabilities/studyResults'
import { _resetStudyProvenanceForTest } from './studyProvenance'
import { _resetStudyLedgerForTest } from './studyLedger'
import { _setLedgerTestMode } from './ledger/flag.js'
import { _resetLedger } from './ledger/ledger.js'
import { makeBoard } from './__fixtures__/board'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
import AgentPanel from './AgentPanel'
registerBuiltins()

const KINDS = ['catalog.describe', 'study.run', 'instrument.resolve']
const ARMED = { stream: false, data: true, data_kinds: KINDS, planner: 'v1', study: true }
const DAY = 86400000
const LAST_MS = Date.UTC(2026, 10, 27)
const FIRST_MS = Date.UTC(1995, 0, 3)
const MEMBER_ONLY = '424242.17'

const iso = (o) => ({ ...o, isolated: true })
const table = (columns, rows, extra = {}) => iso({ columns: columns.map(key => ({ key })), rows: rows.map(iso), ...extra })
const VALUES = { model: 'values', lineage: ['fmp/fundamentals'] }
const STUDIES = {
  drops: table(['date', 'chg'], ['2004-05-10', '2006-06-13', '2008-01-21'].map(date => ({ date, chg: MEMBER_ONLY }))),
  events: table(['symbol', 'date', 'gap'], [
    { symbol: 'ZQA', date: '2015-03-02', gap: MEMBER_ONLY }, { symbol: 'ZQB', date: '2016-04-05', gap: MEMBER_ONLY },
    { symbol: 'ZQA', date: '2017-08-09', gap: MEMBER_ONLY }, { symbol: 'ZQB', date: '2018-10-11', gap: MEMBER_ONLY },
  ]),
  scan: table(['symbol', 'score'], ['ZQC', 'ZQD', 'ZQE', 'ZQF'].map(symbol => ({ symbol, score: MEMBER_ONLY })), VALUES),
}
const planOf = (id, args = {}) => JSON.stringify({ v: 1, nodes: [{ id, op: 'read', in: {}, args }], show: { tables: [`$${id}`] } })

let envelopes, bodies, records
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  envelopes = []; bodies = []; records = []
  try { localStorage.clear() } catch { /* */ }
  _unregisterStudyForTest()
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    if (url === '/api/agent/config') return json(ARMED)
    if (url === '/api/agent/turn') {
      bodies.push(init.body)
      const next = envelopes.shift() || (() => ({ disposition: 'answer', reply: 'ok', question: null, ops: [], unsupported_category: null }))
      return json({ conversationId: 'c1', envelope: { question: null, unsupported_category: null, reply: '', ...next(body) }, usage: {} })
    }
    if (url === '/api/agent/record') { records.push(body); return json({ conversationId: 'c1' }) }
    if (url === '/api/agent/data' && body?.kind === 'study.run') {
      const id = body.params?.nodes?.[0]?.id
      const t = STUDIES[id]
      if (!t) return json({ contract: 'MD-1.0', kind: body.kind, status: 'error', notes: ['That study could not run'], data: null })
      return json({ contract: 'MD-1.0', kind: body.kind, status: 'ok', notes: [], isolated: true,
        data: iso({ nodes: [iso({ id, status: 'ok', handle: iso({ type: 'table', ref: `rs:t1:${id}` }) })],
          answer: iso({ header: 'Synthetic study (fixture).', text: `Study ${id}: ${t.rows.length} rows.`, notes: [], tables: [t] }) }) })
    }
    if (String(url).startsWith('/api/live-prices')) return json({})
    if (String(url).startsWith('/api/ticker-search')) return json({ results: [] })
    return json({ conversations: [] })
  })
})
afterEach(() => {
  cleanup(); vi.restoreAllMocks(); _unregisterStudyForTest(); _clearStudyResultsForTest(); _resetStudyProvenanceForTest(); _resetStudyLedgerForTest()
  _resetAgentConfig(); _setLedgerTestMode(null)
})

function mount({ charts = 0 } = {}) {
  const widgets = Array.from({ length: charts }, (_, i) => ({ id: `c${i + 1}`, type: 'chart', x: i * 12, y: 0, w: 12, h: 10 }))
  const b = makeBoard(widgets, { A: 'ZQZ' }, { watchlists: [{ id: 'm1', name: 'Momentum', symbols: ['ZQD'] }] })
  const gotos = {}
  const view = (ref) => { const r = gotos[ref] ?? LAST_MS; return { rightMs: r, lastMs: LAST_MS, firstMs: FIRST_MS, fullyLoaded: true, loading: false,
    anchor: { date: new Date(r).toISOString().slice(0, 10), width: 165 }, range: { from: r - 230 * DAY, to: r + 3 * DAY } } }
  const read0 = b.host.charts.read
  const list0 = b.host.charts.list
  b.host.charts.read = (ref) => { const c = read0(ref); return c ? { ...c, view: view(ref) } : null }
  b.host.charts.list = () => list0().map(c => ({ ...c, view: view(c.ref) }))
  b.host.charts.goTo = (ref, ms) => { gotos[ref] = Math.floor(ms / DAY) * DAY; return true }
  render(<AgentPanel host={b.host} onClose={() => {}} />)
  const box = screen.getByLabelText('Message UCT Agent')
  const say = async (t) => {
    await waitFor(() => { expect(box.disabled).toBe(false); expect(document.querySelector('[data-testid=agent-typing]')).toBeNull() }, { timeout: 8000 })
    fireEvent.change(box, { target: { value: t } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(box.value).toBe(''), { timeout: 4000 })
    await waitFor(() => expect(document.querySelector('[data-testid=agent-typing]')).toBeNull(), { timeout: 8000 })
  }
  const charted = () => b.state.widgets.filter(w => w.type === 'chart' && !widgets.some(x => x.id === w.id))
    .map(w => ({ symbol: b.state.groupSyms[w.color === 'N' ? `N:${w.id}` : w.color], day: gotos[w.id] != null ? new Date(gotos[w.id]).toISOString().slice(0, 10) : null, tf: w.opts?.tf || 'D' }))
  return { ...b, say, charted, gotos }
}

const refs = (body) => ({ m: body.context.stockData[0].ref, ws: body.context.workspace[0].ref })
const studyOp = (body, id, as, args) => ({ action: 'study.run', target: refs(body).m, args: { plan: planOf(id, args), as } })
const apply = (ops) => (body) => ({ disposition: 'apply', ops: ops(body) })
const noValueSent = () => { for (const b of bodies) expect(b).not.toContain(MEMBER_ONLY) }
// the request settled: a card, or a final outcome recorded (applied / refused / noop / failed)
const settled = async (n0) => {
  await waitFor(() => {
    const card = screen.queryAllByTestId('agent-proposal').length > n0
    const done = records.some(r => /^(applied|refused|noop|failed|applied-unsaved)$/.test(r.outcomeData?.kind || ''))
    expect(card || done).toBe(true)
  }, { timeout: 8000 })
}
// if UCT offers a card, the member approves it: whatever UCT does, the set-aside symbol must never land
const approveIfCarded = async (m, n0) => {
  await settled(n0)
  if (screen.queryAllByTestId('agent-proposal').length > n0) {
    await m.say('do it')
    await waitFor(() => expect(records.some(r => /^(applied|refused|noop|failed|applied-unsaved)$/.test(r.outcomeData?.kind || ''))).toBe(true), { timeout: 8000 })
  }
}

describe.each([['default', null], ['on', 'on']])('research → execution × master (ledger %s)', (_label, mode) => {
  beforeEach(async () => {
    _resetLedger(); _setLedgerTestMode(mode)
    _resetAgentConfig(); await loadAgentConfig(); registerServerGatedBuiltins()
    expect(studyArmed()).toBe(true)
  })

  it('I1a: a study + "chart them all except ZQD" (widget.addCharts, top 4 = every row) never writes ZQD', async () => {
    const m = mount()
    envelopes.push(apply(b => [
      studyOp(b, 'scan', 'found', { screen: 'x' }),
      { action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'found', top: 4 }, timeframe: null, chart_type: null, exact: null } },
    ]))
    await m.say('run my breakout scan study and chart them all except ZQD')
    await approveIfCarded(m, 0)
    expect(m.charted().map(c => c.symbol)).toEqual(['ZQC', 'ZQE', 'ZQF'])          // the rest still land, in the study's order
    noValueSent()
  }, 40000)

  it('I1b: a study + "open them all at their dates except ZQA" (study.openCharts, symbol null) never writes ZQA', async () => {
    const m = mount()
    envelopes.push(apply(b => [
      studyOp(b, 'events', 'gaps', { universe: 'watchlist' }),
      { action: 'study.openCharts', target: refs(b).ws, args: { rows: { from: 'gaps', top: null }, symbol: null, timeframe: null } },
    ]))
    await m.say('find the big gap-ups in my list and open them all at their dates except ZQA')
    await approveIfCarded(m, 0)
    expect(m.charted().map(c => c.symbol)).not.toContain('ZQA')
    expect(m.charted().map(c => c.day)).toEqual(['2016-04-05', '2018-10-11'])       // the ZQB rows, at their own dates
    noValueSent()
  }, 40000)

  it('I1c: across turns — a study now, "chart all of those except ZQD" next turn (lastStudy) never writes ZQD', async () => {
    const m = mount()
    envelopes.push(apply(b => [studyOp(b, 'scan', null, { screen: 'x' })]))
    await m.say('run my breakout scan study')
    await waitFor(() => expect(screen.getByTestId('agent-transcript').textContent).toContain('Study scan: 4 rows.'), { timeout: 6000 })
    envelopes.push(apply(b => [{ action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'lastStudy', top: 4 }, timeframe: null, chart_type: null, exact: null } }]))
    await m.say('chart all of those except zqd')                                   // typed in lowercase
    await approveIfCarded(m, 0)
    expect(m.charted().map(c => c.symbol)).toEqual(['ZQC', 'ZQE', 'ZQF'])
    noValueSent()
  }, 40000)

  it('I1d: every row set aside ("open them at their dates, but not ZQX" on a one-symbol study) → nothing created', async () => {
    const m = mount()
    envelopes.push(apply(b => [
      studyOp(b, 'drops', 'drops', { symbol: 'ZQX', last: 3 }),
      { action: 'study.openCharts', target: refs(b).ws, args: { rows: { from: 'drops', top: 3 }, symbol: null, timeframe: null } },
    ]))
    await m.say('find the last three times ZQX fell 5% and open them at their dates, but not ZQX')
    await approveIfCarded(m, 0)
    expect(m.charted()).toEqual([])
    expect(records.some(r => r.outcomeData?.kind === 'noop')).toBe(true)                // said plainly: nothing to create
    noValueSent()
  }, 40000)

  it('control: the same study + "chart them all" (no exclusion) still charts every symbol, in order', async () => {
    const m = mount()
    envelopes.push(apply(b => [
      studyOp(b, 'scan', 'found', { screen: 'x' }),
      { action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'found', top: 4 }, timeframe: null, chart_type: null, exact: null } },
    ]))
    await m.say('run my breakout scan study and chart them all')
    await approveIfCarded(m, 0)
    expect(m.charted().map(c => c.symbol)).toEqual(['ZQC', 'ZQD', 'ZQE', 'ZQF'])
  }, 40000)

  it('I2: "…open ZQX charts at those dates and switch to weekly" beside ONE existing chart: the new charts are weekly, the existing one is untouched', async () => {
    const m = mount({ charts: 1 })
    const before = JSON.stringify(m.state.widgets.find(w => w.id === 'c1'))
    envelopes.push(apply(b => [
      studyOp(b, 'drops', 'drops', { symbol: 'ZQX', last: 3 }),
      { action: 'study.openCharts', target: refs(b).ws, args: { rows: { from: 'drops', top: 3 }, symbol: null, timeframe: 'W' } },
    ]))
    await m.say('find the last three times ZQX fell 5% in a day, open ZQX charts at those dates and switch to weekly')
    await approveIfCarded(m, 0)
    expect(JSON.stringify(m.state.widgets.find(w => w.id === 'c1'))).toBe(before)      // never inherits onto the existing chart
    expect(m.state.groupSyms.A).toBe('ZQZ')
    expect(m.charted()).toEqual(['2004-05-10', '2006-06-13', '2008-01-21'].map(day => ({ symbol: 'ZQX', day, tf: 'W' })))
    noValueSent()
  }, 40000)
})

describe('I3: #3640 screener.run `base` is a saved-screen id — never a reference to a kept study result', () => {
  it('the schema types base as a string or null (a {from, top} reference is not a base)', () => {
    const cap = getCapability('screener.run')
    expect(cap?.args?.properties?.base?.type).toEqual(['string', 'null'])
    expect(Object.keys(cap?.inputs || {})).not.toContain('base')
    expect(cap?.argRefs?.base).toBeUndefined()
  })
})
