// RESEARCH → EXECUTION through the REAL panel (AgentPanel → useAgent → compose → planner → board), with a SCRIPTED model
// (no paid call) and SCRIPTED, SYNTHETIC study results (made-up symbols ZQ*, made-up dates; never a market value).
//
// The mechanism (capabilities/studyResults.js, compose.keptAnswers, capabilities/studyCharts.js): study.run takes `as`; the
// member's shown result is KEPT in this tab under it; a later op references it ({from: <as>, top}) and UCT resolves it
// deterministically at Apply — from the rows the member saw. The model never sees a value (study.run stays localOnly) and
// never writes a symbol or a date from the result.
//   E1  "find the last five times ZQX fell 5% …, show breadth over the next 30 days, and open ZQX charts at those dates"
//   E2  "which semis had the best forward returns after their last earnings beat — top five in a watchlist, chart the leader"
//   V1  across turns: a study now, "chart the top three of it" next turn (lastStudy)
//   V2  multi-symbol event rows: "open the ZQB ones at their dates" (symbol filter) + a 2-chart layout of the first two rows
//   V3  "add everything that study found to my Momentum list" (top null = all, existing list, duplicates skipped)
//   N1  the study found nothing → a clear sentence, NO card, nothing created
//   N2  a plan naming a symbol the result does not hold → refused, nothing created
//   N3  a literal rows list (not a reference) → refused; a reference to an unknown result → refused
//   N4  DARK: /config without `study` → study.openCharts is not registered / offered, and a kept result can't be referenced
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { registerBuiltins, registerServerGatedBuiltins } from './builtins'
import { allCapabilityNames, getCapability, getOutputSource, manifestFor, registerContextProvider } from './capabilities'
import { MIXED_NEEDS_APPROVAL } from './useAgent'
import { offeredInV2, v1OnlyProblem, V1_ONLY_STEP } from './steps'
import { duplicatesIn } from './chartRail'
import { STUDY_MARK, _resetStudyProvenanceForTest } from './studyProvenance'
import { stampStudyLedger, rememberStudyChart, _resetStudyLedgerForTest } from './studyLedger'
import { resolveRefs } from './compose'
import { serializeLayout, parseLayout } from '../pages/charts/ChartsWorkspace'
import { loadAgentConfig, _resetAgentConfig } from './agentClient'
import { _unregisterStudyForTest, studyArmed } from './capabilities/study'
import { _clearStudyResultsForTest, soleInstrument, keepStudyResult, studySource, registerStudyResults, studyLineageOf } from './capabilities/studyResults'
import { rowsToChart } from './capabilities/studyCharts'
import { makeBoard } from './__fixtures__/board'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
import AgentPanel from './AgentPanel'
registerBuiltins()

// study.openCharts: research-to-execution's OWN server gate (study.js EXEC_KIND, default off), armed here with the study kinds
const KINDS = ['catalog.describe', 'study.run', 'instrument.resolve', 'study.openCharts']
const ARMED = { stream: false, data: true, data_kinds: KINDS, planner: 'v1', study: true }
const { study: _s, ...UNARMED } = ARMED
const DAY = 86400000
const LAST_MS = Date.UTC(2026, 10, 27)
const FIRST_MS = Date.UTC(1995, 0, 3)
const MEMBER_ONLY = '424242.17'                       // a sentinel "value" in every synthetic table: never in a model request

// ── synthetic study results, keyed by the plan's first node id ──
const iso = (o) => ({ ...o, isolated: true })
// `extra`: the page's model level + lineage (AUDIT-2 L3, present.page); a table without them is `none` (default-deny)
const table = (columns, rows, extra = {}) => iso({ columns: columns.map(key => ({ key })), rows: rows.map(iso), ...extra })
const VALUES = { model: 'values', lineage: ['fmp/fundamentals'] }            // a fundamentals-only result (ADR-005 amendment)
const NONE = { model: 'none', lineage: ['massive/bars'] }
const STUDIES = {
  // E1: one instrument's event days (no symbol column: the plan read ZQX only)
  drops: table(['date', 'chg'], ['2004-05-10', '2006-06-13', '2008-01-21', '2010-05-06', '2012-11-07'].map(date => ({ date, chg: MEMBER_ONLY }))),
  // E1: breadth after those days (shown only)
  breadth: table(['date', 'pct_above_50'], [{ date: '2004-06-09', pct_above_50: MEMBER_ONLY }]),
  // E2: ranked forward returns per symbol (the study's own order)
  semis: table(['symbol', 'fwd_20d'], ['ZQM', 'ZQN', 'ZQO', 'ZQP', 'ZQQ', 'ZQR', 'ZQS'].map(symbol => ({ symbol, fwd_20d: MEMBER_ONLY })), VALUES),
  // the same ranking from a `none` source (bars): its symbols may be CHARTED (saved flagged) but never saved to a list
  semisBars: table(['symbol', 'fwd_20d'], ['ZQM', 'ZQN', 'ZQO'].map(symbol => ({ symbol, fwd_20d: MEMBER_ONLY })), NONE),
  // V2: multi-symbol event rows
  events: table(['symbol', 'date', 'gap'], [
    { symbol: 'ZQA', date: '2015-03-02', gap: MEMBER_ONLY }, { symbol: 'ZQB', date: '2016-04-05', gap: MEMBER_ONLY },
    { symbol: 'ZQA', date: '2017-08-09', gap: MEMBER_ONLY }, { symbol: 'ZQB', date: '2018-10-11', gap: MEMBER_ONLY },
  ]),
  // V3 / V1: a scan's symbols
  scan: table(['symbol', 'score'], ['ZQC', 'ZQD', 'ZQE', 'ZQF'].map(symbol => ({ symbol, score: MEMBER_ONLY })), VALUES),
  empty: table(['symbol', 'date'], []),
}
const planOf = (id, args = {}) => JSON.stringify({ v: 1, nodes: [{ id, op: 'read', in: {}, args }], show: { tables: [`$${id}`] } })

let envelopes, bodies, records, dataCalls, cfg
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })

async function loadConfig(c) {
  cfg = c
  _resetAgentConfig()
  await loadAgentConfig()
  registerServerGatedBuiltins()
}

beforeEach(() => {
  envelopes = []; bodies = []; records = []; dataCalls = []
  try { localStorage.clear() } catch { /* */ }
  _unregisterStudyForTest()
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    if (url === '/api/agent/config') return json(cfg)
    if (url === '/api/agent/turn') {
      bodies.push(init.body)
      const next = envelopes.shift() || (() => ({ disposition: 'answer', reply: 'ok', question: null, ops: [], unsupported_category: null }))
      return json({ conversationId: 'c1', envelope: { question: null, unsupported_category: null, reply: '', ...next(body) }, usage: {} })
    }
    if (url === '/api/agent/record') { records.push(body); return json({ conversationId: 'c1' }) }
    if (url === '/api/agent/data' && body?.kind === 'study.run') {
      dataCalls.push(body)
      const id = body.params?.nodes?.[0]?.id
      const t = STUDIES[id]
      if (!t) return json({ contract: 'MD-1.0', kind: body.kind, status: 'error', notes: ['That study could not run'], data: null })
      return json({ contract: 'MD-1.0', kind: body.kind, status: 'ok', notes: [], isolated: true,
        data: iso({ nodes: [iso({ id, status: 'ok', handle: iso({ type: 'table', ref: `rs:t1:${id}` }) })],
          answer: iso({ header: 'Synthetic study (fixture).', text: `Study ${id}: ${t.rows.length} rows.`, notes: [], tables: [t] }) }) })
    }
    if (String(url).startsWith('/api/live-prices')) return json({})
    // only the control's literal ticker is a known ticker here (a study-fed write never looks one up)
    if (String(url).startsWith('/api/ticker-search')) return json({ results: /[?&]q=ZQK(?:&|$)/i.test(String(url)) ? [{ ticker: 'ZQK', name: 'ZQK fixture' }] : [] })
    return json({ conversations: [] })
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); _unregisterStudyForTest(); _clearStudyResultsForTest(); _resetStudyProvenanceForTest(); _resetStudyLedgerForTest(); _resetAgentConfig() })

/** The board, with a Time Navigator stand-in: goTo puts the day at the right edge, read back through `view`. */
// `board`: a SAVED board to open instead ({widgets, groups}: a reload / another device reading the same saved workspace)
function mount({ charts = 0, lists = [{ id: 'm1', name: 'Momentum', symbols: ['ZQD'] }], board = null } = {}) {
  const widgets = board ? board.widgets : Array.from({ length: charts }, (_, i) => ({ id: `c${i + 1}`, type: 'chart', x: i * 12, y: 0, w: 12, h: 10 }))
  const b = makeBoard(widgets, board ? board.groups : { A: 'ZQZ' }, { watchlists: lists })
  const gotos = {}
  // the Time Navigator's read-out, with the anchor and the visible WINDOW around the right edge (AUDIT-2 L2: from/to endpoints)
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
    .map(w => ({ symbol: b.state.groupSyms[w.color === 'N' ? `N:${w.id}` : w.color], day: gotos[w.id] != null ? new Date(gotos[w.id]).toISOString().slice(0, 10) : null }))
  return { ...b, say, charted, gotos }
}

// the model's refs, read from the request it was sent (never hard-coded)
const refs = (body) => ({ m: body.context.stockData[0].ref, ws: body.context.workspace[0].ref, lib: body.context.watchlistLibrary?.[0]?.ref,
  list: (name) => body.context.watchlists?.find(l => l.name === name)?.ref })
const studyOp = (body, id, as, args) => ({ action: 'study.run', target: refs(body).m, args: { plan: planOf(id, args), as } })
const apply = (ops) => (body) => ({ disposition: 'apply', ops: ops(body) })
const transcript = () => screen.getByTestId('agent-transcript').textContent
const noValueSent = () => { for (const b of bodies) expect(b).not.toContain(MEMBER_ONLY) }

describe('research → execution: a kept study result feeds later ops (armed admin, scripted model, synthetic data)', () => {
  beforeEach(async () => { await loadConfig(ARMED); expect(studyArmed()).toBe(true) })

  it('E1: events of ONE symbol + a breadth study shown + one chart per event date (SPY-style), on Apply', async () => {
    const m = mount()
    envelopes.push(apply(b => [
      studyOp(b, 'drops', 'drops', { symbol: 'ZQX', last: 5 }),
      studyOp(b, 'breadth', null, { dataset: 'breadth.us' }),
      { action: 'study.openCharts', target: refs(b).ws, args: { rows: { from: 'drops', top: 5 }, symbol: null, timeframe: 'D' } },
    ]))
    await m.say('find the last five times ZQX fell 5% in a day, show what breadth did over the next 30 days, and open ZQX charts at those dates')
    // both studies are SHOWN to the member at once; the charts wait on a card that names no symbol and no date
    await waitFor(() => expect(transcript()).toContain('Study breadth: 1 rows.'), { timeout: 6000 })
    expect(transcript()).toContain('Study drops: 5 rows.')
    const card = await screen.findByTestId('agent-proposal')
    expect(card.textContent).toContain("one per row of your study's results")
    expect(card.textContent).toContain('From your study’s results (“drops”), in the order shown')
    expect(card.textContent).not.toMatch(/ZQX|20\d\d-/)
    expect(m.charted()).toEqual([])
    const n = bodies.length
    await m.say('do it')
    const receipt = await screen.findByTestId('agent-receipt', {}, { timeout: 6000 })
    expect(receipt.textContent).toContain('Opened 5 charts, one per row of your study')
    expect(receipt.textContent, 'the receipt (replayed to the model) names no symbol or date from the isolated result').not.toMatch(/ZQX|\d{4}-\d{2}-\d{2}/)
    expect(bodies.length).toBe(n)                                   // Apply: no model call
    expect(dataCalls.length).toBe(2)                               // and the studies are NOT run again: what was shown is used
    expect(m.charted()).toEqual(['2004-05-10', '2006-06-13', '2008-01-21', '2010-05-06', '2012-11-07'].map(day => ({ symbol: 'ZQX', day })))
    expect(m.state.widgets.filter(w => w.type === 'chart').every(w => (w.opts.tf || 'D') === 'D')).toBe(true)
    noValueSent()
  }, 40000)

  it('E2: ranked symbols → a NEW watchlist of the top five, then "chart the leader" (the same kept result, next turn)', async () => {
    const m = mount()
    envelopes.push(apply(b => [
      studyOp(b, 'semis', 'fwd', { universe: 'semis', after: 'earnings_beat' }),
      { action: 'watchlist.create', target: refs(b).lib, args: { name: 'Semis leaders', as: 'new1' } },
      { action: 'watchlist.add', target: 'new1', args: { symbols: { from: 'fwd', top: 5 } } },
    ]))
    await m.say('which semis had the best forward returns after their last earnings beat — put the top five in a watchlist')
    const card = await screen.findByTestId('agent-proposal', {}, { timeout: 6000 })
    expect(card.textContent).not.toMatch(/ZQ[A-Z]/)
    await m.say('do it')
    await screen.findByTestId('agent-receipt', {}, { timeout: 6000 })
    expect(m.state.server.lists.find(l => l.name === 'Semis leaders').items.map(i => i.sym)).toEqual(['ZQM', 'ZQN', 'ZQO', 'ZQP', 'ZQQ'])
    // the named result is still kept: the next request references it by name
    envelopes.push(apply(b => [{ action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'fwd', top: 1 }, timeframe: null, chart_type: null, exact: null } }]))
    await m.say('and chart the leader')
    await waitFor(() => expect(screen.getAllByTestId('agent-proposal')).toHaveLength(2), { timeout: 6000 })
    await m.say('do it')
    await waitFor(() => expect(m.charted().map(c => c.symbol)).toEqual(['ZQM']), { timeout: 6000 })
    expect(dataCalls.length).toBe(1)                               // the study ran ONCE: both writes used what was shown
    noValueSent()
  }, 40000)

  // AUDIT-1 Q2: a request the "mixed" rail would refuse at Apply is refused at VALIDATE, with the same sentence: no card.
  const MIXED = `I didn't change anything: ${MIXED_NEEDS_APPROVAL}`
  it('Q2 E2 in ONE request, NEW list + chart the leader: refused at validate with the mixed sentence — no card, nothing created', async () => {
    const m = mount()
    envelopes.push(apply(b => [
      studyOp(b, 'semis', 'fwd', {}),
      { action: 'watchlist.create', target: refs(b).lib, args: { name: 'Semis leaders', as: 'new1' } },
      { action: 'watchlist.add', target: 'new1', args: { symbols: { from: 'fwd', top: 5 } } },
      { action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'fwd', top: 1 }, timeframe: null, chart_type: null, exact: null } },
    ]))
    await m.say('which semis had the best forward returns after their last earnings beat — put the top five in a watchlist and chart the leader')
    await waitFor(() => expect(transcript()).toContain(MIXED), { timeout: 6000 })
    expect(screen.queryByTestId('agent-proposal')).toBeNull()
    expect(m.state.server.lists.some(l => l.name === 'Semis leaders')).toBe(false)
    expect(m.charted()).toEqual([])
  }, 40000)

  it('Q2 E2 in ONE request, EXISTING list + chart the leader: refused at VALIDATE (was: a card Apply refused) — no card, nothing written', async () => {
    const m = mount()
    envelopes.push(apply(b => [
      studyOp(b, 'semis', 'fwd', {}),
      { action: 'watchlist.add', target: refs(b).list('Momentum'), args: { symbols: { from: 'fwd', top: 5 } } },
      { action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'fwd', top: 1 }, timeframe: null, chart_type: null, exact: null } },
    ]))
    await m.say('which semis had the best forward returns after their last earnings beat — add the top five to Momentum and chart the leader')
    await waitFor(() => expect(transcript()).toContain(MIXED), { timeout: 6000 })
    expect(screen.queryByTestId('agent-proposal')).toBeNull()
    expect(m.state.server.lists[0].items.map(i => i.sym)).toEqual(['ZQD'])
    expect(m.charted()).toEqual([])
    expect(records.some(r => r.outcomeData?.kind === 'proposed')).toBe(false)
  }, 40000)

  it('V1: across turns — a study now, "chart the top three" next turn (lastStudy), from what was shown', async () => {
    const m = mount()
    envelopes.push(apply(b => [studyOp(b, 'scan', null, { screen: 'x' })]))
    await m.say('run my breakout scan study')
    await waitFor(() => expect(transcript()).toContain('Study scan: 4 rows.'), { timeout: 6000 })
    envelopes.push(apply(b => [{ action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'lastStudy', top: 3 }, timeframe: 'W', chart_type: null, exact: null } }]))
    await m.say('chart the top three of those, weekly')
    await screen.findByTestId('agent-proposal', {}, { timeout: 6000 })
    await m.say('do it')
    await screen.findByTestId('agent-receipt', {}, { timeout: 6000 })
    expect(m.charted().map(c => c.symbol)).toEqual(['ZQC', 'ZQD', 'ZQE'])
    expect(dataCalls.length).toBe(1)
    noValueSent()
  }, 40000)

  it('V2: multi-symbol event rows — only the ZQB rows at their own dates (symbol filter), beside an existing chart', async () => {
    const m = mount({ charts: 1 })
    envelopes.push(apply(b => [
      studyOp(b, 'events', 'gaps', { universe: 'watchlist' }),
      { action: 'study.openCharts', target: refs(b).ws, args: { rows: { from: 'gaps', top: null }, symbol: 'zqb', timeframe: null } },
    ]))
    await m.say('find the big gap-ups in my list and open the ZQB ones at their dates')
    await screen.findByTestId('agent-proposal', {}, { timeout: 6000 })
    await m.say('do it')
    await screen.findByTestId('agent-receipt', {}, { timeout: 6000 })
    expect(m.charted()).toEqual([{ symbol: 'ZQB', day: '2016-04-05' }, { symbol: 'ZQB', day: '2018-10-11' }])
    expect(m.state.widgets.find(w => w.id === 'c1').x).toBe(0)                    // the existing chart did not move
  }, 40000)

  it('V3: "add everything it found to Momentum" — top null = all rows, in order, duplicates skipped', async () => {
    const m = mount()
    envelopes.push(apply(b => [
      studyOp(b, 'scan', 'found', { screen: 'y' }),
      { action: 'watchlist.add', target: refs(b).list('Momentum'), args: { symbols: { from: 'found', top: null } } },
    ]))
    await m.say('screen my study and add everything it found to Momentum')
    await screen.findByTestId('agent-proposal', {}, { timeout: 6000 })
    await m.say('do it')
    const receipt = await screen.findByTestId('agent-receipt', {}, { timeout: 6000 })
    expect(m.state.server.lists[0].items.map(i => i.sym)).toEqual(['ZQD', 'ZQC', 'ZQE', 'ZQF'])
    expect(receipt.textContent).toContain('ZQD was already there')
  }, 40000)

  it('N1: the study found NOTHING → a clear sentence, no card, nothing created', async () => {
    const m = mount()
    envelopes.push(apply(b => [
      studyOp(b, 'empty', 'none', { symbol: 'ZQX' }),
      { action: 'study.openCharts', target: refs(b).ws, args: { rows: { from: 'none', top: 5 }, symbol: null, timeframe: null } },
    ]))
    await m.say('find the times ZQX fell 30% in a day and open charts at those dates')
    await waitFor(() => expect(transcript()).toMatch(/That study has no results to use, so I didn't create or change anything\./), { timeout: 6000 })
    expect(screen.queryByTestId('agent-proposal')).toBeNull()
    expect(m.charted()).toEqual([])
    // the same through a consumer that knows nothing of studies (widget.addCharts), and a FAILED study
    envelopes.push(apply(b => [
      studyOp(b, 'nosuch', 'broken', {}),
      { action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'broken', top: 2 }, timeframe: null, chart_type: null, exact: null } },
    ]))
    await m.say('run that and chart the top two')
    await waitFor(() => expect(transcript().match(/That study has no results to use/g)).toHaveLength(2), { timeout: 6000 })
    expect(screen.queryByTestId('agent-proposal')).toBeNull()
    expect(m.charted()).toEqual([])
  }, 40000)

  it('N2: a plan naming a symbol the result does NOT hold is refused — nothing created', async () => {
    const m = mount()
    envelopes.push(apply(b => [
      studyOp(b, 'events', 'gaps', {}),
      { action: 'study.openCharts', target: refs(b).ws, args: { rows: { from: 'gaps', top: 4 }, symbol: 'ZQY', timeframe: null } },
    ]))
    await m.say('find the gap-ups and open the ZQY ones at their dates')
    await waitFor(() => expect(transcript()).toContain("“ZQY” isn't in that study's results, so I didn't open any charts"), { timeout: 6000 })
    expect(screen.queryByTestId('agent-proposal')).toBeNull()
    expect(m.charted()).toEqual([])
  }, 40000)

  it('N3: literal rows (not a reference) and a reference to an unknown result are refused', async () => {
    const m = mount()
    envelopes.push(apply(b => [{ action: 'study.openCharts', target: refs(b).ws, args: { rows: [{ symbol: 'ZQA', date: '2015-03-02' }], symbol: null, timeframe: null } }]))
    await m.say('open ZQA at 2015-03-02 from that study')
    await waitFor(() => expect(records.some(r => /refused/.test(r.outcomeData?.kind || ''))).toBe(true), { timeout: 6000 })
    expect(m.charted()).toEqual([])
    envelopes.push(apply(b => [{ action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'neverRan', top: 2 }, timeframe: null, chart_type: null, exact: null } }]))
    await m.say('chart the top two of my other study')
    await waitFor(() => expect(transcript()).toContain('“neverRan” isn\'t a result I can use here.'), { timeout: 6000 })
    expect(screen.queryByTestId('agent-proposal')).toBeNull()
    expect(m.charted()).toEqual([])
  }, 40000)
})

describe('DARK: an unarmed caller can never reach it', () => {
  it('/config without `study`: no study.* registered or offered; a reference to a study result is refused', async () => {
    await loadConfig(UNARMED)
    expect([...allCapabilityNames()].filter(n => n.startsWith('study.'))).toEqual([])
    const m = mount()
    envelopes.push(apply(b => [{ action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'lastStudy', top: 2 }, timeframe: null, chart_type: null, exact: null } }]))
    await m.say('chart the top two of my last study')
    await waitFor(() => expect(transcript()).toContain('“lastStudy” isn\'t a result I can use here.'), { timeout: 6000 })
    expect(JSON.parse(bodies[0]).capabilities.map(c => c.name).filter(n => n.startsWith('study.'))).toEqual([])
    expect(m.charted()).toEqual([])
  }, 40000)

  it('armed, a result KEPT, then the gate reads off: the kept result can no longer be referenced', async () => {
    await loadConfig(ARMED)
    const m = mount()
    envelopes.push(apply(b => [studyOp(b, 'scan', 'kept', {})]))
    await m.say('run my scan study')
    await waitFor(() => expect(transcript()).toContain('Study scan: 4 rows.'), { timeout: 6000 })
    await loadConfig(UNARMED)                                       // registered, but the gate is off
    expect(studyArmed()).toBe(false)
    envelopes.push(apply(b => [{ action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'kept', top: 2 }, timeframe: null, chart_type: null, exact: null } }]))
    await m.say('chart the top two of it')
    await waitFor(() => expect(transcript()).toContain('“kept” isn\'t a result I can use here.'), { timeout: 6000 })
    expect(JSON.parse(bodies[1]).capabilities.map(c => c.name).filter(n => n.startsWith('study.'))).toEqual([])
    expect(m.charted()).toEqual([])
  }, 40000)
})

describe('units: what a reference can yield', () => {
  it('soleInstrument: exactly one symbol the plan read, else null', () => {
    expect(soleInstrument({ nodes: [{ args: { symbol: 'zqx' } }, { args: { symbols: ['ZQX'] } }] })).toBe('ZQX')
    expect(soleInstrument({ nodes: [{ args: { symbols: ['ZQX', 'ZQY'] } }] })).toBe(null)
    expect(soleInstrument(null)).toBe(null)
  })
  it('rowsToChart: only rows present, dated and named; a filter symbol the rows lack is refused', () => {
    const rows = [{ symbol: 'ZQA', date: '2015-03-02' }, { symbol: 'ZQA', date: '2015-03-02' }, { symbol: 'ZQB', date: '2016-04-05' }]
    expect(rowsToChart(rows, null).rows).toHaveLength(2)                                    // de-duplicated
    expect(rowsToChart(rows, 'ZQB').rows).toEqual([{ symbol: 'ZQB', date: '2016-04-05' }])
    expect(rowsToChart(rows, 'ZQY').error).toMatch(/isn't in that study's results/)
    expect(rowsToChart([{ symbol: 'ZQA', date: null }], null).error).toMatch(/no dates/)
    expect(rowsToChart([{ symbol: null, date: '2015-03-02' }], null).error).toMatch(/which symbol/)
    expect(rowsToChart([], null).error).toMatch(/no results/)
  })
})

// ── AUDIT-1 (12-01) ──────────────────────────────────────────────────────────────────────────────────────────────────────
const STUDY_VALUES = /ZQ[MNOX]|2004-05-10|2006-06-13/      // E1's dates + symbol, E2's top three (all study-derived here)
describe('Q1 ISOLATION: study-fed writes are LOCAL-ONLY to the model (provenance-tagged, redacted from model-bound context)', () => {
  beforeEach(async () => { await loadConfig(ARMED) })
  it('E1 + E2 applied, then a new turn: NO study-derived symbol or date in ANY outgoing model request; a non-study chart\'s symbol IS there', async () => {
    // R-a / R-b: a context section that writes each chart's view date in EVERY form a builder emits (ISO day, ISO date-time,
    // epoch ms / s as numbers and as text, Intl words) and is KEYED by symbol and by date — so the probe can see a leak in any
    // of them. Its control: the NON-study chart's symbol and date, in every one of those forms, must still reach the model.
    const offProbe = registerContextProvider({ key: 'zzDateForms', build: (host) => {
      // (a chart whose view is withheld — a study-made one, AUDIT-2 L2 — has none to write)
      const cs = host.charts.list().filter(c => c.view)
      const forms = (ms) => ({ ms, sec: ms / 1000, msText: String(ms), secText: String(ms / 1000), isoTime: new Date(ms + 34200000).toISOString(),
        dateObj: new Date(ms), words: new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(ms)) })
      return {
        charts: cs.map(c => ({ ref: c.ref, ...forms(c.view.rightMs) })),
        bySymbol: Object.fromEntries(cs.map(c => [c.symbol, c.ref])),
        byDate: Object.fromEntries(cs.map(c => [new Date(c.view.rightMs).toISOString().slice(0, 10), c.ref])),
        byEpoch: Object.fromEntries(cs.map(c => [String(c.view.rightMs), c.ref])),
        // AUDIT-2 L2: the whole view as the host reads it (right edge, the anchor and the window AROUND the day)
        views: cs.map(c => ({ ref: c.ref, view: c.view })),
        ranges: cs.map(c => { const { from, to } = c.view.range; return { from, to, fromSec: from / 1000, toSec: to / 1000, fromText: String(from), toText: String(to / 1000),
          fromIso: new Date(from).toISOString(), toIso: new Date(to).toISOString() } }),
      }
    } })
    try {
    const m = mount({ charts: 1 })                                 // c1: a NON-study chart on ZQZ (the control)
    envelopes.push(apply(b => [
      studyOp(b, 'drops', 'drops', { symbol: 'ZQX', last: 5 }),
      { action: 'study.openCharts', target: refs(b).ws, args: { rows: { from: 'drops', top: 2 }, symbol: null, timeframe: 'D' } },
    ]))
    await m.say('find the last times it fell hard and open charts at those dates')
    await screen.findByTestId('agent-proposal', {}, { timeout: 6000 })
    await m.say('do it')
    await screen.findByTestId('agent-receipt', {}, { timeout: 6000 })
    envelopes.push(apply(b => [studyOp(b, 'semis', 'fwd', {}), { action: 'watchlist.add', target: refs(b).list('Momentum'), args: { symbols: { from: 'fwd', top: 3 } } }]))
    await m.say('add the top three of the best forward returns to Momentum')
    await waitFor(() => expect(screen.getAllByTestId('agent-proposal')).toHaveLength(2), { timeout: 6000 })
    await m.say('do it')
    await waitFor(() => expect(screen.getAllByTestId('agent-receipt')).toHaveLength(2), { timeout: 6000 })
    // the member sees everything: the charts and the list entries are on the board / list
    expect(m.charted().map(c => c.symbol)).toEqual(['ZQX', 'ZQX'])
    expect(m.state.server.lists[0].items.map(i => i.sym)).toEqual(['ZQD', 'ZQM', 'ZQN', 'ZQO'])
    expect(transcript()).toContain('Added ZQM, ZQN and ZQO')
    // the next turn: EVERY model request it sends
    const n = bodies.length
    await m.say('thanks, what else can you do')
    await waitFor(() => expect(bodies.length).toBeGreaterThan(n), { timeout: 6000 })
    const sent = bodies.slice(n)
    for (const b of sent) expect(b, 'a study-derived value in a model request').not.toMatch(STUDY_VALUES)
    expect(sent.join('\n'), 'control: the NON-study chart\'s symbol reaches the model (the probe can fail)').toContain('"ZQZ"')
    expect(sent.join('\n')).toContain(STUDY_MARK)               // the tagged charts are there, as charts, without their values
    // R-b: every text and number form of every study date the writes used is absent; the control date's forms are present
    const all = sent.join('\n')
    const numRe = (n) => new RegExp(`(?<![0-9])${n}(?![0-9])`)
    for (const d of ['2004-05-10', '2006-06-13']) {
      const ms = Date.parse(`${d}T00:00:00Z`)
      for (const f of [ms, ms / 1000, ms + 34200000, (ms + 34200000) / 1000]) expect(all, `epoch ${f} of ${d} (number or text)`).not.toMatch(numRe(f))
      expect(all).not.toContain(new Date(ms + 34200000).toISOString())
      expect(all).not.toContain(new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(ms)))
      expect(all).not.toContain(`"${d}"`)                                       // R-a: never a key (nor a value)
    }
    expect(all).not.toMatch(/"ZQX":/)                                         // R-a: a section keyed by a study symbol
    for (const f of [LAST_MS, LAST_MS / 1000]) expect(all, `control epoch ${f}`).toMatch(numRe(f))
    expect(all).toContain(`"${String(LAST_MS)}"`)
    expect(all).toContain(new Date(LAST_MS + 34200000).toISOString())
    expect(all).toContain('"2026-11-27":')
    expect(all).toContain('"ZQZ":')
    // AUDIT-2 L2: the window AROUND each study day (anchor, range endpoints) never reaches the model — the control's does
    const forms = (x) => [numRe(x), numRe(x / 1000), new RegExp(new Date(x).toISOString().replace(/[.]/g, '\\.'))]
    for (const d of ['2004-05-10', '2006-06-13']) {
      const ms = Date.parse(`${d}T00:00:00Z`)
      for (const x of [ms - 230 * DAY, ms + 3 * DAY]) for (const re of forms(x)) expect(all, `study range endpoint ${new Date(x).toISOString()}`).not.toMatch(re)
    }
    for (const x of [LAST_MS - 230 * DAY, LAST_MS + 3 * DAY]) for (const re of forms(x)) expect(all, `control range endpoint ${new Date(x).toISOString()}`).toMatch(re)
    // every record of a study-fed write is LOCAL (the server's history door never replays it to a model)
    const writes = records.filter(r => ['applied', 'applied-unsaved', 'failed', 'save-late'].includes(r.outcomeData?.kind))
    expect(writes).toHaveLength(2)
    for (const r of writes) expect(r.outcomeData.local, r.outcome).toBe(true)
    // and the records that are NOT local name no study value
    for (const r of records.filter(x => x.outcomeData?.local !== true)) expect(String(r.outcome)).not.toMatch(STUDY_VALUES)
    } finally { offProbe() }
  }, 40000)

  it('control: a NON-study write (literal tickers) is neither tagged nor local', async () => {
    const m = mount()
    envelopes.push(apply(b => [{ action: 'watchlist.add', target: refs(b).list('Momentum'), args: { symbols: ['ZQK'] } }]))
    await m.say('add ZQK to Momentum')
    await waitFor(() => expect(records.some(r => r.outcomeData?.kind === 'applied' || r.outcomeData?.kind === 'proposed')).toBe(true), { timeout: 6000 })
    if (screen.queryByTestId('agent-proposal')) await m.say('do it')
    await waitFor(() => expect(records.some(r => r.outcomeData?.kind === 'applied')).toBe(true), { timeout: 6000 })
    expect(records.find(r => r.outcomeData?.kind === 'applied').outcomeData.local).toBeUndefined()
    const n = bodies.length
    await m.say('thanks')
    await waitFor(() => expect(bodies.length).toBeGreaterThan(n), { timeout: 6000 })
    expect(bodies.at(-1)).toContain('ZQK')
  }, 40000)
})

describe('Q5: planner v2 never offers study.openCharts nor runs a step on a kept result', () => {
  beforeEach(async () => { await loadConfig(ARMED) })
  it('the v2 manifest filter drops study.openCharts (v1 keeps it); every other capability is offered as before', () => {
    const full = manifestFor({ surface: 'charts' })
    expect(full.map(c => c.name)).toContain('study.openCharts')
    const v2 = full.filter(offeredInV2)
    expect(v2.map(c => c.name)).not.toContain('study.openCharts')
    expect(full.length - v2.length).toBe(1)
    expect(v2.map(c => c.name)).toEqual(expect.arrayContaining(['study.catalog', 'study.run', 'widget.addCharts', 'watchlist.add']))
  })
  it('a v2 step naming study.openCharts, or referencing a kept result, is refused; a lastScreen reference is not', () => {
    keepStudyResult('fwd', { columns: [{ key: 'symbol' }], rows: [{ symbol: 'ZQM' }] })
    expect(v1OnlyProblem({ action: 'study.openCharts', target: 'workspace', args: { rows: { from: 'fwd', top: 1 }, symbol: null, timeframe: null } })).toBe(V1_ONLY_STEP)
    for (const from of ['fwd', 'lastStudy']) {
      expect(v1OnlyProblem({ action: 'widget.addCharts', target: 'w1', args: { symbols: { from, top: 1 }, timeframe: null, chart_type: null, exact: null } })).toBe(V1_ONLY_STEP)
      expect(v1OnlyProblem({ action: 'watchlist.add', target: 'w2', args: { symbols: { from, top: null } } })).toBe(V1_ONLY_STEP)
    }
    expect(v1OnlyProblem({ action: 'widget.addCharts', target: 'w1', args: { symbols: { from: 'lastScreen', top: 1 }, timeframe: null, chart_type: null, exact: null } })).toBe(null)
    expect(v1OnlyProblem({ action: 'widget.addCharts', target: 'w1', args: { symbols: ['ZQK'], timeframe: null, chart_type: null, exact: null } })).toBe(null)
  })
  it('source rail: the v2 request builder filters its manifest and screens every step', () => {
    const src = fs.readFileSync(path.join(__dirname, 'steps.js'), 'utf8')
    expect(src).toMatch(/manifestFor\(\{ \.\.\.capCtx, manageIndicators \}\)\.filter\(offeredInV2\)/)
    expect(src).toMatch(/let argProblem = v1OnlyProblem\(op\) \|\| argRefProblem/)
  })
})

describe('Q6 / X5: a kept result that is GONE says so, and nothing runs', () => {
  beforeEach(async () => { await loadConfig(ARMED) })
  const GONE_LATER = (n) => `I didn't change anything: “${n}” isn't a result I can use here.`
  it('after a simulated reload (the tab\'s kept results cleared), a later reference is refused with the stated sentence', async () => {
    const m = mount()
    envelopes.push(apply(b => [studyOp(b, 'scan', 'found', {})]))
    await m.say('run my scan study')
    await waitFor(() => expect(transcript()).toContain('Study scan: 4 rows.'), { timeout: 6000 })
    _clearStudyResultsForTest()                                      // what a reload does to the tab's memory
    envelopes.push(apply(b => [{ action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'found', top: 2 }, timeframe: null, chart_type: null, exact: null } }]))
    await m.say('chart the top two of it')
    await waitFor(() => expect(transcript()).toContain(GONE_LATER('found')), { timeout: 6000 })
    expect(screen.queryByTestId('agent-proposal')).toBeNull()
    expect(m.charted()).toEqual([])
  }, 40000)
  it('after the 9th named result evicts the 1st, a reference to the 1st is refused with the same sentence (the 2nd still works)', async () => {
    const t = (sym) => ({ columns: [{ key: 'symbol' }], rows: [{ symbol: sym }] })
    keepStudyResult('first', t('ZQA'))
    for (let i = 2; i <= 9; i++) keepStudyResult(`r${i}`, t('ZQB'))
    expect(getOutputSource('first')).toBe(null)
    expect(getOutputSource('r2')?.available()).toBe(true)
    const m = mount()
    envelopes.push(apply(b => [{ action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'first', top: 1 }, timeframe: null, chart_type: null, exact: null } }]))
    await m.say('chart the leader of my first study')
    await waitFor(() => expect(transcript()).toContain(GONE_LATER('first')), { timeout: 6000 })
    expect(m.charted()).toEqual([])
  }, 40000)
  for (const how of ['cleared (reload)', 'evicted (9th name)']) {
    it(`X5: the result is ${how} BETWEEN the card and Apply → Apply refuses with the stated sentence and runs nothing`, async () => {
      const m = mount()
      envelopes.push(apply(b => [
        studyOp(b, 'events', 'gaps', {}),
        { action: 'study.openCharts', target: refs(b).ws, args: { rows: { from: 'gaps', top: 2 }, symbol: null, timeframe: null } },
      ]))
      await m.say('find the gap-ups and open charts at their dates')
      await screen.findByTestId('agent-proposal', {}, { timeout: 6000 })
      if (how.startsWith('cleared')) _clearStudyResultsForTest()
      else for (let i = 1; i <= 9; i++) keepStudyResult(`later${i}`, null)
      expect(getOutputSource('gaps')).toBe(null)
      await m.say('do it')
      await waitFor(() => expect(transcript()).toContain("I didn't change anything: “gaps” isn't a result I can use any more — ask again."), { timeout: 6000 })
      expect(screen.queryByTestId('agent-receipt')).toBeNull()
      expect(m.charted()).toEqual([])
      expect(dataCalls.length).toBe(1)                                 // and the study is not run again to fill the gap
    }, 40000)
  }
})

describe('X1 / X6: the gates hold on their own (units)', () => {
  it('X1: a kept result\'s source is NOT available when the gate is off, even reached directly (not only through the family)', () => {
    const off = registerStudyResults(() => false)
    keepStudyResult('k', { columns: [{ key: 'symbol' }], rows: [{ symbol: 'ZQA' }] })
    expect(studySource('k').available()).toBe(false)
    expect(getOutputSource('k')).toBe(null)
    registerStudyResults(() => true)
    expect(studySource('k').available()).toBe(true)
    off()
  })
  it('X6: study.openCharts.expand refuses LITERAL rows (no reference resolved them), whatever validate did', async () => {
    await loadConfig(ARMED)
    const cap = getCapability('study.openCharts')
    const rows = [{ symbol: 'ZQA', date: '2015-03-02' }]
    for (const asked of [{}, undefined, { other: 1 }]) {
      const r = cap.expand({ rows, symbol: null, timeframe: null }, { key: 1, asked })
      expect(r.error, JSON.stringify(asked)).toMatch(/must come from a study result/)
      expect(r.ops).toBeUndefined()
    }
    // control: the same rows, resolved from a reference (resolveRefs records asked.rows), expand
    expect(cap.expand({ rows, symbol: null, timeframe: null }, { key: 1, asked: { rows: 1 } }).ops.map(o => o.action))
      .toEqual(['widget.add', 'chart.setSymbol', 'chart.goToDate'])
  })
})

describe('Q4 / X4: the chartRail date exemption (units, duplicatesIn)', () => {
  const D1 = Date.UTC(2015, 2, 2); const D2 = Date.UTC(2016, 3, 5)
  const host = () => makeBoard([{ id: 'c1', type: 'chart', x: 0, y: 0, w: 12, h: 10 }], { A: 'ZQZ' }).host
  const fin = (created, kept = [{ ref: 'c1', symbol: 'ZQZ', tf: 'D' }]) => ({ kept, removed: [], created: created.map(c => c.symbol), createdTf: created, unknown: false })
  const c = (symbol, at) => ({ symbol, tf: null, ...(at !== undefined ? { at } : {}) })
  it('(a) X4: the same symbol at the SAME date is still a duplicate', () => {
    expect(duplicatesIn(fin([c('ZQA', D1), c('ZQA', D1)]), '', host())).toEqual(['ZQA'])
    expect(duplicatesIn(fin([c('ZQA', D1), c('ZQA', D2), c('ZQA', D1)]), '', host())).toEqual(['ZQA'])
  })
  it('(b) a MISSING date on either side never makes two charts different', () => {
    expect(duplicatesIn(fin([c('ZQA', D1), c('ZQA')]), '', host())).toEqual(['ZQA'])
    expect(duplicatesIn(fin([c('ZQA'), c('ZQA', D2)]), '', host())).toEqual(['ZQA'])
    expect(duplicatesIn(fin([c('ZQA', D1), c('ZQA', null)]), '', host())).toEqual(['ZQA'])
  })
  it('(c) non-study callers unchanged except genuinely different dates', () => {
    expect(duplicatesIn(fin([c('ZQA'), c('ZQA')]), '', host())).toEqual(['ZQA'])          // two undated: as before
    expect(duplicatesIn(fin([c('ZQZ')]), '', host())).toEqual(['ZQZ'])                    // already shown: as before
    expect(duplicatesIn(fin([c('ZQA')]), '', host())).toEqual([])                         // one new: as before
    expect(duplicatesIn(fin([c('ZQA', D1), c('ZQA', D2)]), '', host())).toEqual([])      // different dates: different views
    expect(duplicatesIn(fin([c('ZQZ', D1), c('ZQZ', D2)]), '', host())).toEqual(['ZQZ']) // but a chart already shows it (date unknown)
    expect(duplicatesIn(fin([c('ZQA', D1)]), '', host())).toEqual([])                    // one dated new chart: as before
  })
})

// ── AUDIT-2 (licensing) ─────────────────────────────────────────────────────────────────────────────────────────────────
describe('AUDIT-2 L1(b): a list entry from a result that is not model-level `values` is refused, saying why', () => {
  beforeEach(async () => { await loadConfig(ARMED) })
  const WHY = "I can't add research results to a watchlist yet — they come from data I'm not allowed to pass to the assistant once saved. Nothing was changed."
  for (const [id, label] of [['semisBars', 'a `none` result'], ['drops', 'a result with NO stated level (default-deny)']]) {
    it(`${label} → watchlist.add refused at validate: the sentence, no card, the list untouched`, async () => {
      const m = mount()
      envelopes.push(apply(b => [studyOp(b, id, 'r1', {}), { action: 'watchlist.add', target: refs(b).list('Momentum'), args: { symbols: { from: 'r1', top: 3 } } }]))
      await m.say('add the top three of that study to Momentum')
      await waitFor(() => expect(transcript()).toContain(WHY), { timeout: 6000 })
      expect(screen.queryByTestId('agent-proposal')).toBeNull()
      expect(m.state.server.lists[0].items.map(i => i.sym)).toEqual(['ZQD'])
    }, 40000)
  }
  it('the same `none` result may still be CHARTED (its charts are saved flagged) — and a `values` one may fill a list', async () => {
    const m = mount()
    envelopes.push(apply(b => [studyOp(b, 'semisBars', 'r1', {}), { action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'r1', top: 2 }, timeframe: null, chart_type: null, exact: null } }]))
    await m.say('chart the top two of that study')
    await screen.findByTestId('agent-proposal', {}, { timeout: 6000 })
    await m.say('do it')
    await waitFor(() => expect(m.charted().map(c => c.symbol)).toEqual(['ZQM', 'ZQN']), { timeout: 6000 })
    expect(m.state.widgets.filter(w => w.opts?.studyTag).map(w => w.opts.studyTag.symbol)).toEqual(['ZQM', 'ZQN'])
  }, 40000)
  it('at APPLY too (fail closed): resolveRefs refuses a `none` result for watchlist.add', async () => {
    keepStudyResult('r9', { columns: [{ key: 'symbol' }], rows: [{ symbol: 'ZQA' }] }, null, { level: 'none' })
    const r = await resolveRefs([{ action: 'watchlist.add', target: 'm1', args: { symbols: { from: 'r9', top: 1 } } }], null)
    expect(r.ok).toBe(false)
    expect(r.reason, JSON.stringify(r.reason)).toBe("I can't add research results to a watchlist yet — they come from data I'm not allowed to pass to the assistant once saved")
    keepStudyResult('r8', { columns: [{ key: 'symbol' }], rows: [{ symbol: 'ZQA' }] }, null, { level: 'values' })
    expect((await resolveRefs([{ action: 'watchlist.add', target: 'm1', args: { symbols: { from: 'r8', top: 1 } } }], null)).ok).toBe(true)
  })
})

describe('AUDIT-2 L3: a kept result carries its model level and lineage', () => {
  beforeEach(async () => { await loadConfig(ARMED) })
  it('from the page the server sent (present.page model / lineage); a missing or unknown level is `none`', async () => {
    const m = mount()
    envelopes.push(apply(b => [studyOp(b, 'semis', 'a', {})]))
    await m.say('run it')
    await waitFor(() => expect(transcript()).toContain('Study semis'), { timeout: 6000 })
    expect(studyLineageOf('a')).toEqual({ level: 'values', lineage: ['fmp/fundamentals'], refs: ['rs:t1:semis'] })
    keepStudyResult('b', { columns: [], rows: [] }, null, { level: 'full', lineage: ['massive/bars', 'not a source'] })
    expect(studyLineageOf('b')).toEqual({ level: 'none', lineage: ['massive/bars'], refs: [] })
  }, 40000)
})

describe('AUDIT-2 L1(a): a study-made chart stays out of the model\'s context after a RELOAD (the saved board, real serializer)', () => {
  beforeEach(async () => { await loadConfig(ARMED) })
  async function e1(m) {
    envelopes.push(apply(b => [studyOp(b, 'drops', 'drops', { symbol: 'ZQX' }),
      { action: 'study.openCharts', target: refs(b).ws, args: { rows: { from: 'drops', top: 2 }, symbol: null, timeframe: null } }]))
    await m.say('find the last times it fell hard and open charts at those dates')
    await screen.findByTestId('agent-proposal', {}, { timeout: 6000 })
    await m.say('do it')
    await screen.findByTestId('agent-receipt', {}, { timeout: 6000 })
  }
  const reload = () => { cleanup(); _resetStudyProvenanceForTest(); _resetStudyLedgerForTest(); _clearStudyResultsForTest() }
  async function nextTurn(m) {
    const n = bodies.length
    await m.say('what is on my board')
    await waitFor(() => expect(bodies.length).toBeGreaterThan(n), { timeout: 6000 })
    return bodies.slice(n).join('\n')
  }
  const leaks = (all) => {
    expect(all, 'a study symbol or date after the reload').not.toMatch(/ZQX|2004-05-10|2006-06-13|1084147200|1150156800/)
    expect(all, 'control: the non-study chart').toContain('"ZQZ"')
  }
  it('the save writes the flag (widget opts + ledger); a fresh board from it redacts with NO memory left', async () => {
    const m = mount({ charts: 1 })
    await e1(m)
    const saved = JSON.parse(serializeLayout({ widgets: m.state.widgets, cols: 24 }))
    expect(saved.widgets.filter(w => w.opts?.studyTag).map(w => [w.opts.studyTag.symbol, w.opts.studyTag.dates.length])).toEqual([['ZQX', 2], ['ZQX', 2]])
    expect(Object.keys(saved.studyCharts)).toHaveLength(2)
    const groups = { ...m.state.groupSyms }
    reload()
    const m2 = mount({ board: { widgets: parseLayout(JSON.stringify(saved)).widgets, groups } })
    leaks(await nextTurn(m2))
    expect(m2.charted).toBeTruthy()
  }, 40000)
  it('FAIL CLOSED: a save that LOST the widgets\' flags comes back flagged from the ledger; the flag alone (no ledger) holds too', async () => {
    const m = mount({ charts: 1 })
    await e1(m)
    const saved = JSON.parse(serializeLayout({ widgets: m.state.widgets, cols: 24 }))
    const groups = { ...m.state.groupSyms }
    const noFlags = { ...saved, widgets: saved.widgets.map(w => ({ ...w, opts: Object.fromEntries(Object.entries(w.opts || {}).filter(([k]) => k !== 'studyTag')) })) }
    const noLedger = { ...saved }; delete noLedger.studyCharts
    for (const blob of [noFlags, noLedger]) {
      reload()
      const m2 = mount({ board: { widgets: parseLayout(JSON.stringify(blob)).widgets, groups } })
      leaks(await nextTurn(m2))
    }
  }, 60000)
  it('FAIL CLOSED in the tab: a chart whose flag write never landed is still SAVED flagged (the save stamps it)', async () => {
    const m = mount({ charts: 1 })
    const commit0 = m.host.charts.commit
    m.host.charts.commit = (ref, patch) => { const { studyTag: _x, ...rest } = patch || {}; return commit0(ref, rest) }   // the flag write is lost
    await e1(m)
    expect(m.state.widgets.some(w => w.opts?.studyTag)).toBe(false)
    const saved = JSON.parse(serializeLayout({ widgets: m.state.widgets, cols: 24 }))
    expect(saved.widgets.filter(w => w.opts?.studyTag)).toHaveLength(2)
  }, 40000)
  it('the ledger stamp is a no-op for a board with no study chart (byte-identical save)', () => {
    const plain = { widgets: [{ id: 'c1', type: 'chart', x: 0, y: 0, w: 12, h: 10, opts: { tf: 'D' } }], cols: 24 }
    expect(stampStudyLedger(plain)).toBe(plain)
    expect(serializeLayout(plain)).toBe(JSON.stringify({ ...plain, version: 1 }))
  })
  // AUDIT-1 L2 (12-05): a study chart REMEMBERED in this tab never leaks into another board: a board holding none of
  // the remembered ids comes back unchanged (the same object, no studyCharts, byte-identical when saved)
  // (each path on its own, so each one alone kills "remembered ids leak in" and "the empty-ledger return skipped")
  const remembered = () => {
    rememberStudyChart('w-study-1', { v: 1, alias: 'study', symbol: 'SPY', dates: ['2020-03-23'] })
    rememberStudyChart('w-study-2', { v: 1, alias: 'study', symbol: 'QQQ', dates: [] })
    return { widgets: [{ id: 'c1', type: 'chart', x: 0, y: 0, w: 12, h: 10, opts: { tf: 'D' } },
      { id: 'c2', type: 'chart', x: 12, y: 0, w: 12, h: 10, opts: { tf: 'W', symbol: 'AAA' } }], cols: 24 }
  }
  it('a remembered study chart leaves an unrelated board unchanged: the stamp returns the same object', () => {
    const other = remembered()
    const before = JSON.stringify(other)
    const out = stampStudyLedger(other)
    expect(out).toBe(other)
    expect('studyCharts' in out).toBe(false)
    expect(JSON.stringify(out)).toBe(before)
  })
  it('a remembered study chart leaves an unrelated board unchanged: SAVE is byte-identical, no studyCharts key', () => {
    const other = remembered()
    const before = JSON.stringify(other)
    const saved = serializeLayout(other)
    expect(saved).toBe(JSON.stringify({ ...other, version: 1 }))
    expect('studyCharts' in JSON.parse(saved)).toBe(false)
    expect(JSON.stringify(other)).toBe(before)                          // and the input was not touched
  })
  it('a remembered study chart leaves an unrelated board unchanged: LOAD is byte-identical, no studyCharts key', () => {
    const stored = { ...remembered(), version: 1 }
    const loaded = parseLayout(JSON.stringify(stored))
    expect('studyCharts' in loaded).toBe(false)
    expect(loaded.widgets.some(w => w.opts && 'studyTag' in w.opts)).toBe(false)
    expect(JSON.stringify(loaded)).toBe(JSON.stringify(stored))
  })
})
