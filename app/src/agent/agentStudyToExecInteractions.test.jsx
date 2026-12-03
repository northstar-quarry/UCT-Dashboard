// RESEARCH → EXECUTION × the newer master work (merge of origin/master into research-to-exec, 12-02): the REAL panel with a
// SCRIPTED model and SYNTHETIC study results (made-up symbols ZQ*, made-up dates; never a market value), as agentStudyToExec.
//   I1  exclusion: a study result + "chart them all EXCEPT X" never writes X — widget.addCharts and study.openCharts, in one
//       request and across turns (lastStudy). The model cannot drop X itself (it never sees the result), so UCT must hold it.
//   I2  #3650 same-sentence chart inheritance: "…open ZQX charts at those dates and switch to weekly" with ONE chart already on
//       the board — the elided "switch to weekly" belongs to the NEW charts (study.openCharts' timeframe), never the existing one.
//   L   NEVER SILENT: whenever symbols are set aside the member is told which, on the card AND in the receipt ("Left out X, as you
//       asked."); after `top`; "keep X" / "leave X" (failing closed) are said by the keep rail; everything set aside → no card, said.
//   V   VALUE-FREE: what the model is sent afterwards never names a set-aside symbol, and an all-set-aside request records exactly
//       what an ordinary empty study result records.
//   C   a kept result named like a fixed source ("lastScreen") is ASKED about, never resolved to the fixed source.
//   I3  #3640 scan `base`: a saved-screen id string, never a reference — a kept study result can't become a scan's base.
// Each case runs with the request ledger at its default and `on` (the shadow census runs this file under `shadow`).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { registerBuiltins, registerServerGatedBuiltins } from './builtins'
import { getCapability, isFixedOutputSource } from './capabilities'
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

// study.openCharts: research-to-execution's OWN server gate (study.js EXEC_KIND, default off), armed here with the study kinds
const KINDS = ['catalog.describe', 'study.run', 'instrument.resolve', 'study.openCharts']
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
  empty: table(['symbol', 'score'], [], VALUES),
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
const transcript = () => screen.getByTestId('agent-transcript').textContent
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

  it('I1d: every row set aside ("open them at their dates, but not ZQX" on a one-symbol study) → NO card, said, nothing created', async () => {
    const m = mount()
    envelopes.push(apply(b => [
      studyOp(b, 'drops', 'drops', { symbol: 'ZQX', last: 3 }),
      { action: 'study.openCharts', target: refs(b).ws, args: { rows: { from: 'drops', top: 3 }, symbol: null, timeframe: null } },
    ]))
    await m.say('find the last three times ZQX fell 5% and open them at their dates, but not ZQX')
    await settled(0)
    expect(screen.queryByTestId('agent-proposal')).toBeNull()                          // never an empty card
    expect(transcript()).toContain("Left out ZQX, as you asked. That leaves nothing from your study to use, so I didn't create or change anything.")
    expect(m.charted()).toEqual([])
    expect(records.some(r => r.outcomeData?.kind === 'noop')).toBe(true)
    noValueSent()
  }, 40000)

  it('L1: "chart the top 3 except ZQD" with ZQD in the top 3 → the card says 2 of the 3 and names ZQD; the receipt names it; 2 charts', async () => {
    const m = mount()
    envelopes.push(apply(b => [
      studyOp(b, 'scan', 'found', { screen: 'x' }),
      { action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'found', top: 3 }, timeframe: null, chart_type: null, exact: null } },
    ]))
    await m.say('run my breakout scan study and chart the top 3 except ZQD')
    const card = await screen.findByTestId('agent-proposal', {}, { timeout: 6000 })
    expect(card.textContent).toContain('Left out ZQD, as you asked. That leaves 2 of the 3.')
    expect(card.textContent).not.toMatch(/ZQC|ZQE|ZQF/)                               // the rest stay unnamed, as before
    await m.say('do it')
    const receipt = await screen.findByTestId('agent-receipt', {}, { timeout: 6000 })
    expect(receipt.textContent).toContain('Left out ZQD, as you asked.')
    expect(m.charted().map(c => c.symbol)).toEqual(['ZQC', 'ZQE'])
    // the member-facing line is in NO record: the card's and the receipt's records are as before
    // (the study's own `answered` row is LOCAL — the member's table, never replayed to a model: GO'd); every other row is model-bound
    const rows = JSON.stringify(records.filter(r => r.outcomeData?.local !== true).map(({ member: _m, ...r }) => r))
    expect(rows).not.toContain('Left out')
    expect(rows).not.toContain('ZQD')
    noValueSent()
  }, 40000)

  it('L2: "keep ZQD" / "leave ZQD" (read as set aside, failing closed) is never silent: the keep rail SAYS it, nothing written', async () => {
    // master's keep rail (chartRail keepTickers) meets these words before any set-aside reading: a study-fed add names no
    // ticker, so it can't prove the kept one stays — it says so; no card, nothing created. Either way the member sees the reading.
    const m = mount()
    for (const words of ['run my breakout scan study, chart the top 3 and keep ZQD', 'run my breakout scan study and chart the top 3 but leave ZQD']) {
      envelopes.push(apply(b => [
        studyOp(b, 'scan', 'found', { screen: 'x' }),
        { action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'found', top: 3 }, timeframe: null, chart_type: null, exact: null } },
      ]))
      const n = (transcript().match(/the ones you asked to keep/g) || []).length
      await m.say(words)
      await waitFor(() => expect((transcript().match(/the ones you asked to keep/g) || []).length).toBe(n + 1), { timeout: 6000 })
    }
    expect(screen.queryByTestId('agent-proposal')).toBeNull()
    expect(m.charted()).toEqual([])
  }, 40000)

  it('L2b: another set-aside cue ("without ZQD") gets the same visible line on the card and the receipt', async () => {
    const m = mount()
    envelopes.push(apply(b => [
      studyOp(b, 'scan', 'found', { screen: 'x' }),
      { action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'found', top: 3 }, timeframe: null, chart_type: null, exact: null } },
    ]))
    await m.say('run my breakout scan study and chart the top 3 without ZQD')
    const card = await screen.findByTestId('agent-proposal', {}, { timeout: 6000 })
    expect(card.textContent).toContain('Left out ZQD, as you asked. That leaves 2 of the 3.')
    await m.say('do it')
    const receipt = await screen.findByTestId('agent-receipt', {}, { timeout: 6000 })
    expect(receipt.textContent).toContain('Left out ZQD, as you asked.')
    expect(m.charted().map(c => c.symbol)).toEqual(['ZQC', 'ZQE'])
  }, 40000)

  // L3 (#3779): a LIST set aside. (b) reads the object of an exclusion cue against the result's own symbols; (c) asks whenever a
  // ticker typed after a negation is one (b) can't place. Either way NO listed ticker is ever charted.
  const ASKED = "I couldn't tell whether you want"
  const listCase = async (words, top, card, charted) => {
    const m = mount()
    envelopes.push(apply(b => [
      studyOp(b, 'scan', 'found', { screen: 'x' }),
      { action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'found', top }, timeframe: null, chart_type: null, exact: null } },
    ]))
    await m.say(words)
    await settled(0)
    expect(transcript()).not.toContain(ASKED)                                          // (b) read it: no ask (under a (b) mutant: the ask shows here)
    expect((await screen.findByTestId('agent-proposal', {}, { timeout: 6000 })).textContent).toContain(card)
    await m.say('do it')
    const receipt = await screen.findByTestId('agent-receipt', {}, { timeout: 6000 })
    expect(receipt.textContent).toContain(card.split(' That leaves')[0])
    expect(m.charted().map(c => c.symbol)).toEqual(charted)
    noValueSent()
  }
  it('L3: "except ZQC and ZQD" — both left out, both named', async () => {
    await listCase('run my breakout scan study and chart all four except ZQC and ZQD', 4, 'Left out ZQC and ZQD, as you asked. That leaves 2 of the 4.', ['ZQE', 'ZQF'])
  }, 40000)
  it('L3: a 3-item list "except ZQC, ZQD and ZQE"', async () => {
    await listCase('run my breakout scan study and chart all four except ZQC, ZQD and ZQE', 4, 'Left out ZQC, ZQD and ZQE, as you asked. That leaves 1 of the 4.', ['ZQF'])
  }, 40000)
  it('L3: the comma form "except ZQC, ZQD"', async () => {
    await listCase('run my breakout scan study and chart all four except ZQC, ZQD', 4, 'Left out ZQC and ZQD, as you asked. That leaves 2 of the 4.', ['ZQE', 'ZQF'])
  }, 40000)
  it('L3: "&" — "except ZQC & ZQD"', async () => {
    await listCase('run my breakout scan study and chart all four except ZQC & ZQD', 4, 'Left out ZQC and ZQD, as you asked. That leaves 2 of the 4.', ['ZQE', 'ZQF'])
  }, 40000)
  it('L3: lowercase — "except zqc and zqd"', async () => {
    await listCase('run my breakout scan study and chart all four except zqc and zqd', 4, 'Left out ZQC and ZQD, as you asked. That leaves 2 of the 4.', ['ZQE', 'ZQF'])
  }, 40000)
  it('L3: a mixed list with an unrecognised token — "except ZQC, XYZW and ZQD" (XYZW is not in the result)', async () => {
    await listCase('run my breakout scan study and chart all four except ZQC, XYZW and ZQD', 4, 'Left out ZQC and ZQD, as you asked. That leaves 2 of the 4.', ['ZQE', 'ZQF'])
  }, 40000)
  // the shapes (b) does not read: (c) ASKS — no card, nothing charted; the ask names only the member's own words
  const askCase = async (words, named) => {
    const m = mount()
    envelopes.push(apply(b => [
      studyOp(b, 'scan', 'found', { screen: 'x' }),
      { action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'found', top: 4 }, timeframe: null, chart_type: null, exact: null } },
    ]))
    await m.say(words)
    await waitFor(() => expect(transcript()).toContain(`I couldn't tell whether you want ${named} left out of your study's results.`), { timeout: 6000 })
    expect(screen.queryByTestId('agent-proposal')).toBeNull()
    expect(m.charted()).toEqual([])
    expect(records.some(r => r.outcomeData?.kind === 'clarify-excluded')).toBe(true)
    noValueSent()
  }
  it('L3 (c): "or" — "chart all four, not ZQC or ZQD" → asked, nothing charted', async () => {
    await askCase('run my breakout scan study and chart all four, not ZQC or ZQD', 'ZQD')
  }, 40000)
  it('L3 (c): "neither … nor" — "chart all four but neither ZQC nor ZQD" → asked, nothing charted', async () => {
    await askCase('run my breakout scan study and chart all four but neither ZQC nor ZQD', 'ZQC and ZQD')
  }, 40000)
  it('L3 (c): the ask is from the WORDS alone — the same ask when the named tickers are NOT in the result (nothing about it is revealed)', async () => {
    await askCase('run my breakout scan study and chart all four but neither QQQX nor QQQY', 'QQQX and QQQY')
  }, 40000)

  it('V: all set aside vs an ordinary EMPTY result — the same record, and nothing model-bound names the set-aside symbol', async () => {
    const said = []
    const run = async (study, words) => {
      const m = mount()
      const r0 = records.length
      const b0 = bodies.length
      envelopes.push(apply(b => [
        studyOp(b, study, 'lead', { screen: 'x' }),
        { action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'lead', top: 1 }, timeframe: null, chart_type: null, exact: null } },
      ]))
      said.push(words)
      await m.say(words)
      await settled(0)
      expect(screen.queryByTestId('agent-proposal')).toBeNull()
      expect(m.charted()).toEqual([])
      const shown = transcript()
      const noop = records.slice(r0).find(r => r.outcomeData?.kind === 'noop')
      // the NEXT turn: what the model is sent
      envelopes.push(() => ({ disposition: 'answer', reply: 'ok', ops: [] }))
      said.push('thanks')
      await m.say('thanks')
      await waitFor(() => expect(bodies.length).toBe(b0 + 2), { timeout: 6000 })
      const next = bodies[b0 + 1]
      const rows = records.slice(r0)
      cleanup()
      return { noop, next, rows, shown }
    }
    const a = await run('scan', 'run my breakout scan study and chart the leader except ZQC')   // ZQC IS the leader: all set aside
    expect(a.shown).toContain('Left out ZQC, as you asked.')                           // the member is told
    const b = await run('empty', 'run my empty study and chart the leader')
    expect(a.noop?.outcome).toBeTruthy()
    expect(a.noop.outcome).toBe(b.noop.outcome)                                        // identical model-bound outcome
    expect(a.noop.outcomeData).toEqual(b.noop.outcomeData)
    // nothing model-bound names it: the member's own words are theirs (the model already has them); everything else is UCT's
    const strip = (t) => said.reduce((x, w) => x.split(w).join('<member>'), String(t))
    for (const x of [a, b]) {
      expect(strip(x.next)).not.toContain('ZQC')
      expect(strip(x.next)).not.toContain('Left out')
      const bound = JSON.stringify(x.rows.filter(r => r.outcomeData?.local !== true).map(({ member: _m, ...r }) => r))
      expect(strip(bound)).not.toContain('ZQC')
      expect(bound).not.toContain('Left out')
    }
    noValueSent()
  }, 60000)

  it('C: a study kept as "lastScreen" (a fixed source name) is ASKED about — in the same request and on a later turn — never resolved to the screen', async () => {
    expect(isFixedOutputSource('lastScreen')).toBe(true)
    const m = mount()
    envelopes.push(apply(b => [
      studyOp(b, 'scan', 'lastScreen', { screen: 'x' }),
      { action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'lastScreen', top: 2 }, timeframe: null, chart_type: null, exact: null } },
    ]))
    await m.say('run my breakout scan study and chart the top two')
    await waitFor(() => expect(transcript()).toContain('“lastScreen” could mean one of UCT\'s own results or your study\'s result'), { timeout: 6000 })
    expect(screen.queryByTestId('agent-proposal')).toBeNull()
    expect(m.charted()).toEqual([])
    // the study kept under that name on its own, then referenced on a later turn
    envelopes.push(apply(b => [studyOp(b, 'scan', 'lastScreen', { screen: 'y' })]))
    await m.say('run it again')
    envelopes.push(apply(b => [{ action: 'widget.addCharts', target: refs(b).ws, args: { symbols: { from: 'lastScreen', top: 2 }, timeframe: null, chart_type: null, exact: null } }]))
    await m.say('chart the top two of those')
    await waitFor(() => expect(transcript().match(/could mean one of UCT's own results or your study's result/g)).toHaveLength(2), { timeout: 6000 })
    expect(m.charted()).toEqual([])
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
