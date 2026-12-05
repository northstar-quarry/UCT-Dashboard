// B3 (DEPENDENT-STEPS-2026-12-05 §2, "strongest"): a set handed on from a screen ("chart the top 5 of my Leaders
// screen") is in SOME order: the screen's sort, its weighted rank, or the engine's default (market cap). The member is
// told WHICH, on the card before Apply and on the receipt after it, and the planner is told never to call such a set
// "strongest" / "best": a bare "strongest" is UCT's RS Rank, a protected rating no screen can sort by (F-16).
// Fetch mocked; made-up tickers (ZQ*), made-up prices. No real market value.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { registerBuiltins } from './builtins'
import { getCapability, getOutputSource } from './capabilities'
import { _resetScreenerCache, loadMeta, loadSaved } from './capabilities/screener'
import { DEFAULT_ORDER_WORDS } from './capabilities/scanHidden'
import { pendingLines, resolveRefs } from './compose'
import { makeBoard } from './__fixtures__/board'

registerBuiltins()

const SAVED = { saved: [
  { id: 7, name: 'Swing Test', spec: { filters: [{ key: 'price', op: 'gt', min: 1 }], sort: { key: 'chg_pct_3m', dir: 'desc' } } },
  { id: 11, name: 'Plain Test', spec: { filters: [{ key: 'price', op: 'gt', min: 5 }] } },
], starters: [] }
const FIELDS = [{ key: 'price', label: 'Price', type: 'range', unit: '$' }, { key: 'chg_pct_3m', label: 'Change 3M', type: 'range', unit: '%' }]
// a past-day result as asof_scan.run shapes it (made-up tickers and closes)
const ASOF = { requested: '2026-11-20', session: '2026-11-20', market_closed: false, universe: 4000, source: 'nightly', entry: '2026-11-23',
  entry_rule: 'next_session_close', notes: [], total: 2, rows: [{ ticker: 'ZQA', close_then: 10 }, { ticker: 'ZQB', close_then: 9 }] }
const ROWS = [{ ticker: 'ZQA', price: 10, chg_pct_3m: 30 }, { ticker: 'ZQB', price: 9, chg_pct_3m: 20 }, { ticker: 'ZQC', price: 8, chg_pct_3m: 10 }]

beforeEach(async () => {
  _resetScreenerCache()
  globalThis.fetch = vi.fn(async (url) => {
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
    if (String(url).startsWith('/api/screener/fields')) return json({ fields: FIELDS })
    if (url === '/api/screener/saved-screens') return json(SAVED)
    if (url === '/api/screener/scan') return json({ total: 3, rows: ROWS, snapshot_date: '2026-10-07' })
    if (url === '/api/screener/asof') return json({ job: null, state: 'done', done: 1, total: 1, result: ASOF })
    return json({})
  })
  await loadMeta()
  await loadSaved({ force: true })
})
afterEach(() => vi.restoreAllMocks())

const RUN = (o = {}) => ({ filters: [{ field: 'price', op: 'gt', value: 5, max: null, values: null }], sort_field: null, sort_dir: null, mode: 'new', show: null, as: 's1', within: null, ...o })
const SUPERLATIVE = /\b(strongest|best|top performers?|leaders)\b/i

describe('B3: the order a set is in is said before Apply (the card)', () => {
  it('a screen with no order asked for says the default order', () => {
    const line = getCapability('screener.run').describeProduce(RUN())
    expect(line).toContain(DEFAULT_ORDER_WORDS)
    expect(line).not.toMatch(SUPERLATIVE)
  })
  it('a screen with a sort says that sort (once)', () => {
    const line = getCapability('screener.run').describeProduce(RUN({ sort_field: 'chg_pct_3m', sort_dir: 'desc' }))
    expect(line.match(/sorted by Change 3M/g)).toHaveLength(1)
    expect(line).not.toContain(DEFAULT_ORDER_WORDS)
  })
  it.each([['7', 'sorted by Change 3M, highest first'], ['11', DEFAULT_ORDER_WORDS]])('saved screen %s says its own order', (id, words) => {
    const line = getCapability('screener.runSaved').describeProduce({ screen: id, compare: null, date: null })
    expect(line).toContain(words)
    expect(line).not.toMatch(SUPERLATIVE)
  })
  it('a plan "chart the top 2 of my Swing Test screen" says the top 2 BY WHAT before Apply', () => {
    const ops = [{ action: 'screener.runSaved', target: 'screener', args: { screen: '7', show: null, as: 's1', compare: null, date: null } },
      { action: 'widget.addCharts', target: 'b1', args: { symbols: { from: 's1', top: 2 } } }]
    expect(pendingLines(ops, makeBoard([])).join(' ')).toContain('sorted by Change 3M, highest first')
  })
})

describe('B3: the order is said on the receipt (after Apply)', () => {
  it.each([
    ['screener.run, no order', () => getCapability('screener.run').produce(RUN(), null), DEFAULT_ORDER_WORDS],
    ['screener.run, a sort', () => getCapability('screener.run').produce(RUN({ sort_field: 'chg_pct_3m', sort_dir: 'desc' }), null), 'sorted by Change 3M, highest first'],
    ['saved, its sort', () => getCapability('screener.runSaved').produce({ screen: '7', compare: null, date: null }), 'sorted by Change 3M, highest first'],
    ['saved, no sort', () => getCapability('screener.runSaved').produce({ screen: '11', compare: null, date: null }), DEFAULT_ORDER_WORDS],
  ])('%s', async (_n, run, words) => {
    const r = await run()
    expect(r.summary).toContain(words)
    expect(r.summary).not.toMatch(SUPERLATIVE)
  })
  it('the last screen, used again ("put the top 10 in a list"), says its order on the card', async () => {
    await getCapability('screener.run').produce(RUN({ sort_field: 'chg_pct_3m', sort_dir: 'asc' }), null)
    expect(getOutputSource('lastScreen').summary()).toContain('sorted by Change 3M, lowest first')
  })
  it('resolved refs carry the order line onto the receipt', async () => {
    const ops = [{ action: 'screener.run', target: 'screener', args: RUN() },
      { action: 'widget.addCharts', target: 'b1', args: { symbols: { from: 's1', top: 2 } } }]
    const r = await resolveRefs(ops, makeBoard([]))
    expect(r.ok, r.reason).toBe(true)
    expect(r.lines.join(' ')).toContain(DEFAULT_ORDER_WORDS)
  })
})

describe('B3: the planner is told (catalogue words, golden)', () => {
  it('screener.run: never "strongest"/"best" for its rows; a bare "strongest" is RS Rank, so ask which public measure', () => {
    const s = getCapability('screener.run').summary
    expect(s).toMatch(/never call (its|the) rows .*strongest.*best/i)
    expect(s).toMatch(/say what they are (ordered|sorted) by/i)
    expect(s).toMatch(/strongest.*RS Rank.*ask which public measure/i)
  })
  it('screener.runSaved: its rows keep the screen\'s own order, never called strongest/best; a measure order = screener.run with base', () => {
    const h = getCapability('screener.runSaved').hints
    expect(h).toMatch(/never call them .*strongest.*best/i)
    expect(h).toMatch(/screener\.run with base/)
  })
})

// ── follow-up (coordinator 2026-12-05): past-day screens and SC-7 comparisons say their order too ─────────────────
describe('B3: a past-day screen says its order (a sort is kept; none = NO set order on that day, never market cap)', () => {
  const NONE = /in no set order \(no order was asked for\)/
  it('saved, sorted, as of a past day: card and receipt say the sort', async () => {
    const c = getCapability('screener.runSaved')
    expect(c.describeProduce({ screen: '7', compare: null, date: 'nov 20, 2026' })).toContain('sorted by Change 3M, highest first')
    expect((await c.produce({ screen: '7', compare: null, date: 'nov 20, 2026' })).summary).toContain('sorted by Change 3M, highest first')
  })
  it('saved, unsorted, as of a past day: card and receipt say there is no set order', async () => {
    const c = getCapability('screener.runSaved')
    expect(c.describeProduce({ screen: '11', compare: null, date: 'nov 20, 2026' })).toMatch(NONE)
    const r = await c.produce({ screen: '11', compare: null, date: 'nov 20, 2026' })
    expect(r.summary).toMatch(NONE)
    expect(r.summary).not.toContain(DEFAULT_ORDER_WORDS)
  })
  it('an ad-hoc screen as of a past day, unsorted: the card says no set order; sorted: the sort (once)', async () => {
    const c = getCapability('screener.run')
    expect(c.describeProduce(RUN({ date: 'nov 20, 2026' }))).toMatch(NONE)
    expect((await c.produce(RUN({ date: 'nov 20, 2026' }), null)).summary).toMatch(NONE)
    const sorted = c.describeProduce(RUN({ date: 'nov 20, 2026', sort_field: 'chg_pct_3m', sort_dir: 'desc' }))
    expect(sorted.match(/sorted by Change 3M/g)).toHaveLength(1)
    expect(sorted).not.toMatch(NONE)
  })
})

describe('B3: an SC-7 comparison says whose order its names keep', () => {
  it.each([
    ['both', 'in “Swing Test”’s order: sorted by Change 3M, highest first'],
    ['first_only', 'in “Swing Test”’s order: sorted by Change 3M, highest first'],
    ['second_only', `in “Plain Test”’s order: ${DEFAULT_ORDER_WORDS}`],
  ])('keep %s: the card and the receipt', async (keep, words) => {
    const c = getCapability('screener.runSaved')
    const args = { screen: '7', compare: { screen: '11', keep }, date: null }
    expect(c.describeProduce(args)).toContain(words)
    const r = await c.produce(args)
    if (r.symbols.length) expect(r.summary).toContain(words)
    expect(r.summary).not.toMatch(SUPERLATIVE)
  })
})
