// ONE ACTION ONLY on the instant path (12-06, scripted scorecard items wa10 and sc3), through the REAL Agent panel over the
// capability-regression fixture (mountCase: AgentPanel + useAgent + registry, policy, runtime, receipts; the fixture watchlist
// server, alerts route, saved screens and screener engine on made-up rows). Only the MODEL is scripted: each turn's plan reads
// its targets from the request the panel sent (body.context). Fixture tickers only; no market data; no model call.
//
//   wa10  "rename Swing to Swing Trades and ping me if MSFT drops below 250": the instant path renamed the list to the whole rest
//         of the sentence and the alert was never made. A captured name must never swallow a following request: the reading
//         is declined and the whole message reaches the planner (both parts done or said).
//   sc3   after a screen ran, "save it as Strong Month 50" was claimed by the instant LAYOUT save (and refused): the screen was
//         not saved and the reply never said so. A standing screen result is something "it" may name: the instant path never
//         claims it, and the planner saves the screen (or asks).
// Controls: a single-clause rename (including a name with "and" in it) and an explicit layout save still take the instant path.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, screen, fireEvent } from '@testing-library/react'
import { registerCatalog } from './qa/capabilityRegression/testing/registry'
import { mountCase, BOARDS } from './qa/capabilityRegression/testing/harness'
import { pinClock } from './qa/capabilityRegression/testing/clock'
import { bareSettings } from './testing/panelHarness'
import { groupOfAction } from './routing'
import { getOutputSource, registerOutputSource } from './capabilities'
import { fastParse } from './fastPath'
import { _resetAlertCache } from './capabilities/alert'
import { readFileSync } from 'node:fs'
import { REPO } from './qa/phraseFreezeRepo'
import { readerMetrics } from './qa/phraseFreeze'
import { _resetLastCreated } from './capabilities/watchlist'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
pinClock()
await registerCatalog()
afterEach(() => { vi.restoreAllMocks(); cleanup(); document.body.innerHTML = '' })

const must = (v, what) => { if (v == null || v === false) throw new Error(`the context has no ${what}`); return v }
const arr = (ctx, ...keys) => { for (const k of keys) if (Array.isArray(ctx[k]) && ctx[k].length) return ctx[k]; return [] }
const listRef = (ctx, name) => must(arr(ctx, 'watchlists').find(l => l.name === name), `watchlist ${name}`).ref
const libRef = (ctx) => must(arr(ctx, 'watchlistLibrary')[0], 'watchlistLibrary entry').ref
const alertLib = (ctx) => must(arr(ctx, 'alertLibrary')[0], 'alertLibrary entry').ref
const scrRef = (ctx) => must(arr(ctx, 'screener')[0], 'screener entry').ref
const savedLib = (ctx) => must(arr(ctx, 'savedScreenLibrary', 'savedScreens').find(e => !e.id || e.kind === 'savedScreenLibrary') || arr(ctx, 'savedScreenLibrary', 'savedScreens')[0], 'savedScreenLibrary entry').ref
const chartRef = (ctx, sym) => must((ctx.charts || []).find(x => x.symbol === sym), `chart ${sym}`).ref
const F = (field, op, value) => ({ field, op, value, max: null, values: null })
const run = (ctx, filters, mode = 'new') => ({ action: 'screener.run', target: scrRef(ctx), args: { filters, sort_field: null, sort_dir: null, mode, show: null, as: null, within: null, logic: null, rank: null, base: null, date: null } })
const rename = (c, from, name) => ({ action: 'watchlist.rename', target: listRef(c, from), args: { name } })
const alertNew = (c, symbol, price, direction) => ({ action: 'alert.create', target: alertLib(c), args: { symbol, price, direction } })

const chart = (id, x, y, w, h) => ({ id, type: 'chart', x, y, w, h, color: 'N', opts: { settings: bareSettings() } })
const wid = (id, type, x, y, w, h, extra = {}) => ({ id, type, x, y, w, h, color: 'N', opts: {}, ...extra })
const WL = { watchlists: [{ id: 'w1', name: 'Momentum', symbols: ['NVDA', 'AMD', 'TSLA'] }, { id: 'w2', name: 'Swing', symbols: ['AAPL', 'MSFT'] }] }
const WLBOARD = () => [[chart('c1', 0, 0, 16, 20), wid('wl', 'watchlist', 16, 0, 8, 20, { opts: { watchKey: 'user:w1', watchName: 'Momentum' } })], { 'N:c1': 'NVDA' }, WL]
const SCANBOARD = () => [[chart('c1', 0, 0, 16, 20), wid('sc', 'scanner', 16, 0, 8, 20)], { 'N:c1': 'NVDA' }, { watchlists: [{ id: 'w1', name: 'Momentum', symbols: ['NVDA'] }] }]

function scripted(p, plan, errs) {
  return (body) => {
    let ops
    try { ops = plan(body.context, body) } catch (e) { errs.push(String(e?.message || e)); return p.env('answer', [], '«the request did not carry the target»') }
    const have = new Set((body.capabilities || []).map(c => c.name))
    const missing = ops.map(o => o.action).filter(a => !have.has(a))
    if (!ops.length) return p.env('answer', [], '')                       // the planner answers with nothing
    if (!missing.length) return p.env('apply', ops, '')
    const groups = [...new Set(missing.map(groupOfAction).filter(Boolean))]
    if (!body.reroute && body.routing && groups.length) {
      p.st.envelopes.unshift(scripted(p, plan, errs))
      return { ...p.env('answer', [], ''), need_groups: groups }
    }
    errs.push(`the model was not given ${missing.join(', ')}`)
    return p.env('answer', [], '«not given»')
  }
}
const settle = async (p) => { await p.idle(); await new Promise(r => setTimeout(r, 0)); await p.idle() }

/** Runs the turns through the panel; → { m, lists, alerts, screens, cards, text, modelTurns: [per turn], errs }. */
async function drive(board, turns, seed = {}) {
  _resetAlertCache(); _resetLastCreated()
  const name = `__instantOne${Math.random().toString(36).slice(2)}`
  const [widgets, syms, extra] = board()
  BOARDS[name] = () => [widgets, syms, extra || {}]
  const m = mountCase(name, { seed })
  delete BOARDS[name]
  const errs = [], cards = [], modelTurns = [], plans = []
  const turnCalls = () => m.p.st.calls.filter(x => x[1] === '/api/agent/turn')
  let text = ''
  for (const [say, plan] of turns) {
    const before = turnCalls().length
    m.p.st.envelopes.length = 0
    m.p.st.envelopes.push((body) => scripted(m.p, plan, errs)(body))
    text += ' ' + String(await m.say(say) || '')
    let k = 0
    while (screen.queryAllByRole('button', { name: 'Apply' }).length && k++ < 3) {
      cards.push(...screen.queryAllByTestId('agent-proposal').map(e => e.textContent))
      fireEvent.click(screen.queryAllByRole('button', { name: 'Apply' }).at(-1)); await settle(m.p)
    }
    modelTurns.push(turnCalls().length - before)
    // planning requests: the turn calls of this message that are not the routing layer's own re-ask with more groups
    plans.push(turnCalls().slice(before).filter(x => !x[2]?.reroute).length)
  }
  text += ' ' + (screen.getByTestId('agent-transcript').textContent || '')
  const b = m.board.state
  const lists = Object.fromEntries((b.server?.lists || []).map(l => [l.name, l.items.map(i => i.sym)]))
  const alerts = (m.st.alerts || []).filter(a => a.is_active).map(a => `${a.sym}|${a.direction}|${a.target_price}`)
  const screens = Object.fromEntries((m.st.screens || []).map(s => [s.name, JSON.stringify(s.spec)]))
  return { m, lists, alerts, screens, cards, text, modelTurns, plans, errs, b }
}

describe('a captured name never swallows a second request (wa10 family, through the panel)', () => {
  it('wa10 exact: "rename Swing to Swing Trades and ping me if MSFT drops below 250" renames AND makes the alert', async () => {
    const r = await drive(WLBOARD, [['rename Swing to Swing Trades and ping me if MSFT drops below 250', (c) => [rename(c, 'Swing', 'Swing Trades'), alertNew(c, 'MSFT', 250, 'below')]]])
    expect(r.errs).toEqual([])
    expect(r.modelTurns[0]).toBeGreaterThan(0)                         // declined as one action: the planner read it whole
    expect(r.plans[0]).toBe(1)                                         // ... exactly ONCE (no second plan from compound.js)
    expect(Object.keys(r.lists).sort()).toEqual(['Momentum', 'Swing Trades'])
    expect(r.lists['Swing Trades']).toEqual(['AAPL', 'MSFT'])
    expect(r.alerts).toContain('MSFT|below|250')
    for (const card of r.cards) expect(card).not.toMatch(/Swing Trades and ping/i)
    expect(r.text).not.toMatch(/“Swing Trades and ping/i)                // never a name holding the second request
  }, 60000)

  it('"rename Swing to Swing Trades, then alert me on TSLA above 300": both done', async () => {
    const r = await drive(WLBOARD, [['rename Swing to Swing Trades, then alert me on TSLA above 300', (c) => [rename(c, 'Swing', 'Swing Trades'), alertNew(c, 'TSLA', 300, 'above')]]])
    expect(r.errs).toEqual([])
    expect(Object.keys(r.lists).sort()).toEqual(['Momentum', 'Swing Trades'])
    expect(r.modelTurns[0]).toBeGreaterThan(0)
    expect(r.alerts).toContain('TSLA|above|300')
    expect(r.text).not.toMatch(/“Swing Trades, then/i)
  }, 60000)

  it('"rename Swing to Swing Trades. Ping me if MSFT drops below 250" (a sentence break): both done', async () => {
    const r = await drive(WLBOARD, [['rename Swing to Swing Trades. Ping me if MSFT drops below 250', (c) => [rename(c, 'Swing', 'Swing Trades'), alertNew(c, 'MSFT', 250, 'below')]]])
    expect(r.errs).toEqual([])
    expect(Object.keys(r.lists).sort()).toEqual(['Momentum', 'Swing Trades'])
    expect(r.modelTurns[0]).toBeGreaterThan(0)
    expect(r.alerts).toContain('MSFT|below|250')
  }, 60000)

  it('"create a list called Breakouts and add NVDA": the list holds NVDA, no list is named after the second request', async () => {
    const r = await drive(WLBOARD, [['create a list called Breakouts and add NVDA', (c) => [{ action: 'watchlist.create', target: libRef(c), args: { name: 'Breakouts', as: 'new1' } }, { action: 'watchlist.add', target: 'new1', args: { symbols: ['NVDA'] } }]]])
    expect(r.errs).toEqual([])
    expect(Object.keys(r.lists).sort()).toEqual(['Breakouts', 'Momentum', 'Swing'])
    expect(r.lists.Breakouts).toEqual(['NVDA'])
  }, 60000)

  // (no instant name capture here: the list is resolved, not captured. Pinned so the sentence keeps reaching the planner whole;
  //  what the planner then does with "chart it" is the wrong-chart rail's, not this family's)
  it('"add AAPL to Momentum and chart it weekly": the planner reads it, AAPL goes on Momentum, no list is made or renamed', async () => {
    const r = await drive(WLBOARD, [['add AAPL to Momentum and chart it weekly', (c) => [{ action: 'watchlist.add', target: listRef(c, 'Momentum'), args: { symbols: ['AAPL'] } },
      { action: 'chart.setTimeframe', target: chartRef(c, 'NVDA'), args: { timeframe: 'W' } }]]])
    expect(r.errs).toEqual([])
    expect(r.modelTurns[0]).toBeGreaterThan(0)
    expect(Object.keys(r.lists).sort()).toEqual(['Momentum', 'Swing'])
    expect(r.lists.Momentum).toContain('AAPL')
  }, 60000)

  // ── controls: one action still takes the instant path (no model turn) ──
  it('control: "rename Swing to Swing Trades" is still instant', async () => {
    const r = await drive(WLBOARD, [['rename Swing to Swing Trades', () => { throw new Error('the model was asked') }]])
    expect(r.errs).toEqual([])
    expect(r.modelTurns[0]).toBe(0)
    expect(Object.keys(r.lists).sort()).toEqual(['Momentum', 'Swing Trades'])
  }, 60000)

  it('control: "rename Swing to Bread and Butter" (no request after "and") is still instant and kept whole', async () => {
    const r = await drive(WLBOARD, [['rename Swing to Bread and Butter', () => { throw new Error('the model was asked') }]])
    expect(r.errs).toEqual([])
    expect(r.modelTurns[0]).toBe(0)
    expect(Object.keys(r.lists).sort()).toEqual(['Bread and Butter', 'Momentum'])
  }, 60000)

  it('control: a name with "and" in it ("Rock and Roll") is still instant and kept whole', async () => {
    const r = await drive(WLBOARD, [['rename Swing to Rock and Roll', () => { throw new Error('the model was asked') }]])
    expect(r.errs).toEqual([])
    expect(r.modelTurns[0]).toBe(0)
    expect(Object.keys(r.lists).sort()).toEqual(['Momentum', 'Rock and Roll'])
  }, 60000)
})

// AUDIT-1 (b): every instant reader that captures a free-text NAME (enumerated from the registry: write capabilities with a
// `fast` reader and a free string argument that becomes a stored name). Each: the one-action wording reads instantly with
// exactly that name (control), and the same wording followed by a second request is never read with the request inside the
// name: declined (no instant reading), or split by the clause reader into its own steps with the name exactly as given.
const SECOND = [' and ping me if MSFT drops below 250', ', then alert me on TSLA above 300', ' and add NVDA to Momentum', '. Chart it weekly', ', then candles']
const NAMED = [
  ['WATCH', 'watchlist.rename', 'rename Momentum to Swing Trades', 'name', 'Swing Trades'],
  ['WATCH', 'watchlist.rename', 'rename Momentum to Rock and Roll', 'name', 'Rock and Roll'],
  ['WATCH', 'watchlist.rename', 'rename Momentum to Gaps and Breakouts', 'name', 'Gaps and Breakouts'],      // one vocabulary word after "and" is a name
  ['WATCH', 'watchlist.rename', 'rename Momentum to Open Range Breakouts', 'name', 'Open Range Breakouts'],  // a verb-like FIRST word is the name's own
  ['LAYOUTS', 'layout.saveAs', 'save this layout as Focus', 'name', 'Focus'],
  ['LAYOUTS', 'layout.saveAs', 'save it as Focus', 'name', 'Focus'],
  ['LAYOUTS', 'layout.rename', 'rename the Swing layout to Focus', 'name', 'Focus'],
  ['LAYOUTS', 'layout.create', 'create a new blank layout called Focus', 'name', 'Focus'],
  ['LAYOUTS', 'layout.duplicate', 'duplicate Swing as Focus', 'name', 'Focus'],
  ['LAYOUTS', 'layout.duplicate', 'copy Swing and call it Focus', 'name', 'Focus'],
  ['DRAW', 'drawing.createBoard', 'create a new drawing board called Levels', 'name', 'Levels'],
  ['DRAW', 'drawing.renameBoard', 'rename my Board 1 drawing board to Levels', 'to', 'Levels'],
  ['NEWS_LIB', 'newsLibrary.collection', 'create a news collection called Macro', 'name', 'Macro'],
  ['NEWS_LIB', 'newsLibrary.collection', 'rename collection Macro to Rates', 'name', 'Rates'],
]
describe('every instant name reader declines a second request (AUDIT-1 b)', () => {
  const hosts = {}
  const hostOf = (b) => (hosts[b] ||= mountCase(b, { seed: b === 'DRAW' ? { boards: { names: ['', 'Swings'], active: 0 } } : {} }).h)
  it.each(NAMED)('%s %s: "%s"', (board, action, say, key, name) => {
    const h = hostOf(board)
    const one = fastParse(say, { host: h })
    expect(one?.kind).toBe('ops')
    expect(one.ops.map(o => [o.action, o.args[key]])).toEqual([[action, name]])
    for (const tail of SECOND) {
      // declined (→ the planner), or — for a clause-by-clause reader — split, with the name kept exactly; never swallowed
      const r = fastParse(say + tail, { host: h })
      if (r == null) continue
      expect(r.kind, say + tail).toBe('ops')
      expect(r.ops.length, say + tail).toBeGreaterThan(1)
      expect(r.ops.filter(o => o.action === action).map(o => o.args[key]), say + tail).toEqual([name])
    }
  })
  it('a READ (a question) is never narrowed: "how do I add an alert and change its sound" is still an instant guide answer', () => {
    const r = fastParse('how do I add an alert and change its sound', { host: hostOf('WATCH') })
    expect(r?.ops?.map(o => o.action)).toEqual(['guide.show'])
  })
})

describe('"save it as …" after a screen saves the screen, never a layout (sc3)', () => {
  it('sc3 exact: screen, refine, "save it as Strong Month 50" saves the screen through the planner', async () => {
    const r = await drive(SCANBOARD, [
      ['show me stocks up more than 25% over the last month', (c) => [run(c, [F('chg_pct_1m', 'gt', 25)])]],
      ['now only the ones above $50', (c) => [run(c, [F('chg_pct_1m', 'gt', 25), F('price', 'gt', 50)], 'refine')]],
      ['save it as Strong Month 50', (c) => [{ action: 'screener.saveAs', target: savedLib(c), args: { name: 'Strong Month 50' } }]]], { sortRows: true })
    expect(r.errs).toEqual([])
    expect(r.modelTurns[2]).toBeGreaterThan(0)
    expect(r.screens['Strong Month 50']).toMatch(/chg_pct_1m/)
    expect(r.screens['Strong Month 50']).toMatch(/"price"/)
    expect(r.text).not.toMatch(/Layouts aren.t available/i)
  }, 60000)

  // never silent: when the planner does NOT save the screen, the reply says nothing was saved
  const SC3_SCREEN = [
    ['show me stocks up more than 25% over the last month', (c) => [run(c, [F('chg_pct_1m', 'gt', 25)])]],
    ['now only the ones above $50', (c) => [run(c, [F('chg_pct_1m', 'gt', 25), F('price', 'gt', 50)], 'refine')]]]
  it('sc3 not saved (refused: the name is taken): the reply says so, no layout save', async () => {
    const r = await drive(SCANBOARD, [...SC3_SCREEN,
      ['save it as Momentum Screen', (c) => [{ action: 'screener.saveAs', target: savedLib(c), args: { name: 'Momentum Screen' } }]]], { sortRows: true })
    expect(r.errs).toEqual([])
    expect(r.modelTurns[2]).toBeGreaterThan(0)
    expect(Object.keys(r.screens)).toEqual(['Momentum Screen'])          // the fixture's own saved screen, unchanged
    expect(r.text).toMatch(/didn.t change anything/i)
    expect(r.text).not.toMatch(/Layouts aren.t available/i)
  }, 60000)
  it('sc3 not saved (the planner answers with nothing): the reply says nothing was changed, never a blank', async () => {
    const r = await drive(SCANBOARD, [...SC3_SCREEN, ['save it as Strong Month 50', () => []]], { sortRows: true })
    expect(r.modelTurns[2]).toBeGreaterThan(0)
    expect(r.screens['Strong Month 50']).toBeUndefined()
    expect(r.text).toMatch(/No changes were made/)
  }, 60000)

  it('a standing screen result: "save it as X" / "save as X" / "save it" are not instant layout saves; explicit layout wording still is', () => {
    const h = mountCase('LAYOUTS').h
    const real = getOutputSource('lastScreen')
    const read = (t) => (fastParse(t, { host: h })?.ops || []).map(o => o.action)
    try {
      registerOutputSource({ ...(real || { ref: 'lastScreen', type: 'symbols', summary: () => '', resolve: () => [] }), available: () => false })
      expect(read('save it as Focus')).toEqual(['layout.saveAs'])          // no screen: as before
      expect(read('save it')).toEqual(['layout.saveCurrent'])
      registerOutputSource({ ...(real || { ref: 'lastScreen', type: 'symbols', summary: () => '', resolve: () => [] }), available: () => true })
      expect(read('save it as Focus')).toEqual([])
      expect(read('save as Focus')).toEqual([])
      expect(read('save it')).toEqual([])
      expect(read('save this layout as Focus')).toEqual(['layout.saveAs'])  // control: the member said layout
      expect(read('save the layout')).toEqual(['layout.saveCurrent'])
    } finally {
      if (real) registerOutputSource(real)
    }
  })
})

// oneAction.js is not in any phraseFreeze bucket (the freeze scans only the files its baseline lists). This pin holds it to what
// it is: no phrase reader. Its only literals are its 4 import paths, with no word list and no regex alternative.
describe('oneAction.js stays free of phrase literals (outside the freeze buckets)', () => {
  it('literals = its 4 import paths, alternatives = 0', () => {
    const src = readFileSync(`${REPO}/app/src/agent/oneAction.js`, 'utf8')
    const m = readerMetrics(src)
    expect(m.literals).toBe(4)
    expect(m.alternatives).toBe(0)
  })
})
