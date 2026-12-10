// SC-8 for screener.run — an AD-HOC screen as of a past session: "stocks above $10 as of last Friday", "what would price over
// $20 have shown on Nov 20". screener.run gains `date` (the member's own date words; null = today's screen, exactly as
// before), read through the SAME past-day route as screener.runSaved's `date` (#3907: POST /api/screener/asof, screenAsOf.js):
// the one date resolver, the server's session, AS OF it plainly, every receipt note said, never the forward returns, never
// the conversation's last screen. Two refusals of its own: a watchlist universe (`within`, today's list) and a latest-session
// condition (today's session) are never read back onto a past day. Read-only.
// Fetch mocked; Date pinned to Fri 2026-12-04 12:00 ET; made-up tickers (ZQ*), made-up prices.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { registerBuiltins } from './builtins'
import { getCapability, shapeError, manifestFor, buildContext } from './capabilities'
import { makeBoard } from './__fixtures__/board'
import { _resetScreenerCache, loadMeta, loadSaved, lastScreenNow, runDateProblem, asOfSpecProblem, registerScreenMeasures } from './capabilities/screener'

registerBuiltins()
const NOW = '2026-12-04T17:00:00Z'                           // Fri Dec 4 2026, 12:00 ET
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true }); vi.setSystemTime(new Date(NOW)) })
afterAll(() => { vi.useRealTimers() })

const SAVED = { saved: [{ id: 7, name: 'Momentum Scan', spec: { filters: [{ key: 'price', op: 'gt', min: 1 }], sort: { key: 'price', dir: 'desc' } } }], starters: [] }
const ENTRY_NOTE = "Screened on 2026-11-20's data (published the next morning), entered at 2026-11-23's close; every later return is measured from that entry."
const VALUES = 'Screened values are at that day\'s close. Filters read prices and volumes as traded that day; the table shows them split-adjusted, like the chart.'
const FUND = 'As the screener measured it that night.'
const STATICS = "Sector, industry, theme, type, exchange, country, IPO date and company name are today's classification, not that day's."
const SURVIVORS = 'Only stocks still listed today are included.'
const ROW = (t, close) => ({ ticker: t, close_then: close, entry_session: '2026-11-23', entry_move_pct: 1.5, price: close * 4, chg_pct_1d: 2.25, fwd_1w: 3.1, fwd_1m: -4.2, since_pct: 7.7 })
const RESULT = (over = {}) => ({ requested: '2026-11-20', session: '2026-11-20', market_closed: false, universe: 4000, source: 'nightly', entry: '2026-11-23',
  entry_rule: 'next_session_close', notes: [ENTRY_NOTE, VALUES, FUND, STATICS, SURVIVORS], total: 2, rows: [ROW('ZQA', 41.5), ROW('ZQB', 22)], ...over })
let asof
beforeEach(async () => {
  _resetScreenerCache()
  asof = { status: 200, body: (b) => ({ state: 'done', result: RESULT({ requested: b.date, session: b.date }) }) }
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
    if (String(url).startsWith('/api/screener/fields')) return json({ fields: [{ key: 'price', label: 'Price', type: 'range', unit: '$' }, { key: 'adr_pct', label: 'ADR %', type: 'range', unit: '%' }] })
    if (url === '/api/screener/saved-screens') return json(SAVED)
    if (url === '/api/screener/scan') return json({ total: 2, rows: [{ ticker: 'ZQA', price: 10 }, { ticker: 'ZQB', price: 9 }], snapshot_date: '2026-10-07' })
    if (url === '/api/screener/asof') return json(asof.body(JSON.parse(init.body)), asof.status)
    return json({})
  })
  await loadMeta()
  await loadSaved({ force: true })
})
afterEach(() => vi.restoreAllMocks())
const cap = () => getCapability('screener.run')
const F = (field, op, value) => ({ field, op, value, max: null, values: null })
const ARGS = (over = {}) => ({ filters: [F('price', 'gt', 10)], sort_field: null, sort_dir: null, mode: 'new', show: null, as: null, within: null, logic: null, rank: null, base: null, ...over })
const calls = () => globalThis.fetch.mock.calls.filter(([u]) => !String(u).startsWith('/api/screener/fields') && u !== '/api/screener/saved-screens')
const answer = async (over) => { const a = await cap().answer(null, ARGS(over)); return typeof a === 'string' ? { text: a } : a }

describe('(a) the screen as of the named day: the past-day route, the resolved day, the server\'s session said', () => {
  it('"stocks above $10 as of last Friday": the screen\'s own conditions and the resolved day are sent', async () => {
    const a = await answer({ date: 'last friday' })
    expect(calls().map(([u]) => u)).toEqual(['/api/screener/asof'])
    const body = JSON.parse(calls()[0][1].body)
    expect(body.date).toBe('2026-11-27')
    expect(body.spec.filters).toEqual([expect.objectContaining({ key: 'price', op: 'gt', min: 10 })])
    expect(body.spec).toMatchObject({ sort: null, rank: null, logic: null })
    expect(a.text).toMatch(/^Your screen as of the close of Fri, Nov 27: 2 stocks matched\. These are that session's matches and closes, not today's\./)
  })
  it('the order asked is sent too (sort), and a market-closed day says the session screened instead', async () => {
    asof.body = () => ({ state: 'done', result: RESULT({ requested: '2026-11-22', session: '2026-11-20', market_closed: true }) })
    const a = await answer({ date: 'nov 22', sort_field: 'adr_pct', sort_dir: 'desc' })
    expect(JSON.parse(calls()[0][1].body).spec.sort).toEqual({ key: 'adr_pct', dir: 'desc' })
    expect(a.text).toMatch(/^Your screen as of the close of Fri, Nov 20: 2 stocks matched\. Sun, Nov 22 was not a trading day, so this is the session before it\./)
  })
  it('a saved screen with conditions added (base) as of a day: the composed screen is sent, said by its name', async () => {
    const a = await answer({ base: '7', filters: [F('adr_pct', 'gt', 5)], date: 'nov 20' })
    const sent = JSON.parse(calls()[0][1].body).spec
    expect(sent.filters.map(f => f.key).sort()).toEqual(['adr_pct', 'price'])
    expect(a.text).toMatch(/^“Momentum Scan” as of the close of Fri, Nov 20: 2 stocks matched\./)
  })
})

describe('(b) AS OF that session, plainly: Symbol + that day\'s close; never today\'s quote, never the forward returns', () => {
  it('the table and the receipt notes (every one but the entry sentence, under Details)', async () => {
    const a = await answer({ date: 'nov 20' })
    expect(a.table.columns.map(c => c.label)).toEqual(['Symbol', 'Close on Fri, Nov 20'])
    expect(a.table.rows).toEqual([{ ticker: 'ZQA', close: '$41.50' }, { ticker: 'ZQB', close: '$22.00' }])
    expect(a.text.split('\n').slice(1)).toEqual([VALUES, FUND, STATICS, SURVIVORS])
    expect(JSON.stringify(a)).not.toMatch(/fwd_|since_pct|entry_move|3\.1|-4\.2|7\.7|2\.25|every later return/i)
  })
  it('the card says AS OF that day, with the screen\'s conditions, before anything runs', () => {
    expect(cap().describeProduce(ARGS({ date: 'nov 20' }))).toMatch(/^Screen for .*Price.* as of the close of Fri, Nov 20 — that day's matches, not today's; read when you apply; in no set order \(no order was asked for\)$/)    // B3: + its order
  })
  it('as a producer: that session\'s names in the server\'s order, a short summary, the notes apart', async () => {
    const r = await cap().produce(ARGS({ date: 'nov 20', as: 's1' }))
    expect(r.symbols).toEqual(['ZQA', 'ZQB'])
    expect(r.summary).toBe('Your screen as of the close of Fri, Nov 20: 2 matches (that session\'s, not today\'s), in no set order (no order was asked for)')
    expect(r.notes).toEqual([VALUES, FUND, STATICS, SURVIVORS])
    expect(calls().map(([u]) => u)).toEqual(['/api/screener/asof'])
  })
  it('an as-of answer never becomes the conversation\'s last screen', async () => {
    await answer({ date: 'nov 20' })
    expect(lastScreenNow()).toBeNull()
  })
})

describe('(c) refusals: the date words, a watchlist universe, a latest-session condition, the server\'s own', () => {
  it.each([
    ['dec 20 2026', /^Sun, Dec 20, 2026 hasn't happened yet\./],
    ['dec 20', /Did you mean Sat, Dec 20, 2025\? Say the year/],
    ['today', /today's results/], ['last week', /one session/], ['tomorrow', /couldn't read/],
  ])('“%s”: said, nothing read — and refused before any card (validateProduce)', async (w, why) => {
    const a = await answer({ date: w })
    expect(a.text).toMatch(why)
    expect(calls()).toEqual([])
    expect(cap().validateProduce(ARGS({ date: w }))).toMatch(why)
    await expect(cap().produce(ARGS({ date: w, as: 's1' }))).rejects.toThrow()
    expect(calls()).toEqual([])
  })
  it('within a watchlist (today\'s list) as of a past day: refused, nothing read — answer, card check and Apply', async () => {
    const a = await answer({ date: 'nov 20', within: 'wl1' })
    expect(a.text).toMatch(/^A past-day scan reads the whole market — a watchlist is today's list/)
    expect(cap().validateProduce(ARGS({ date: 'nov 20', within: 'wl1' }))).toMatch(/a watchlist is today's list/)
    await expect(cap().produce(ARGS({ date: 'nov 20', within: 'wl1', as: 's1' }))).rejects.toThrow(/a watchlist is today's list/)
    expect(calls()).toEqual([])
    expect(runDateProblem({ date: 'nov 20', within: null })).toBeNull()
  })
  it('a latest-session condition (today\'s session) is refused for a past day; a hidden rating by its name', () => {
    expect(asOfSpecProblem({ filters: [], post: [{ key: 'dollar_volume_1d', op: 'gt', min: 1e7 }] })).toMatch(/latest session's data, which is today's/)
    expect(asOfSpecProblem({ filters: [{ key: 'rs_rank', op: 'gte', min: 90 }] })).toBeTruthy()
    expect(asOfSpecProblem({ filters: [{ key: 'price', op: 'gt', min: 10 }] })).toBeNull()
  })
  it('a latest-session measure in the screen\'s own words, as of a past day: refused at the card check, the answer and Apply; nothing read', async () => {
    const off = registerScreenMeasures({ id: 'zq_latest', measures: [{ key: 'zq_dollar_vol', label: 'ZQ Dollar Volume', unit: '$' }], resolve: async () => ({ asOf: null, values: {} }) })
    try {
      const over = { date: 'nov 20', filters: [F('price', 'gt', 10), F('zq_dollar_vol', 'gt', 5)] }
      expect(cap().validateProduce(ARGS(over))).toMatch(/latest session's data, which is today's/)
      const a = await answer(over)
      expect(a.text).toMatch(/^I didn't run your screen as of Fri, Nov 20: it uses the latest session's data, which is today's/)
      await expect(cap().produce(ARGS({ ...over, as: 's1' }))).rejects.toThrow(/latest session's data, which is today's/)
      expect(calls()).toEqual([])
      expect(cap().validateProduce(ARGS({ ...over, date: null }))).toBeNull()   // control: today's screen with it runs as before
    } finally { off() }
  })
  it('the server\'s refusal of a criterion is said by its name, never "no stocks matched"', async () => {
    asof.body = (b) => ({ state: 'done', result: { ...RESULT({ requested: b.date, session: b.date }), refused: [{ key: 'adr_pct', label: 'ADR %', reason: "we hold no history of it yet, so it can't be measured on a past day" }], rows: [], total: 0 } })
    const a = await answer({ date: 'nov 20', filters: [F('adr_pct', 'gt', 5)] })
    expect(a.text).toBe("I didn't run your screen as of Fri, Nov 20: ADR % — we hold no history of it yet, so it can't be measured on a past day.")
    await expect(cap().produce(ARGS({ date: 'nov 20', filters: [F('adr_pct', 'gt', 5)], as: 's1' }))).rejects.toThrow('ADR % — we hold no history')
  })
  it('fail-closed: an unreadable or old-shape past-day result is refused, never shown', async () => {
    asof.body = (b) => ({ state: 'done', result: RESULT({ entry_rule: undefined, requested: b.date, session: b.date }) })
    expect((await answer({ date: 'nov 20' })).text).toMatch(/^I didn't run your screen as of Fri, Nov 20: the past-day result came back in an old shape/)
    asof.status = 500; asof.body = () => ({ detail: 'boom' })
    expect((await answer({ date: 'nov 20' })).text).toBe("I didn't run your screen as of Fri, Nov 20: boom.")
  })
})

describe('(d) date null — or absent, as in every plan before SC-8 and every fast path — runs today\'s screen as before', () => {
  it.each([['absent', {}], ['null', { date: null }]])('date %s: today\'s scan route, never the past-day one', async (_k, extra) => {
    const a = await cap().answer(null, { ...ARGS(), ...extra })
    expect(calls().map(([u]) => u)).toEqual(['/api/screener/scan'])
    expect(String(a.text || a)).not.toMatch(/as of the close/)
    globalThis.fetch.mockClear()
    const r = await cap().produce({ ...ARGS({ as: 's1' }), ...extra })
    expect(r.symbols).toEqual(['ZQA', 'ZQB'])
    expect(calls().map(([u]) => u)).toEqual(['/api/screener/scan'])
  })
  it('the args schema: date optional (a plan without it validates), a string or null; the screen rules say what it is', async () => {
    const { date, ...noDate } = { ...ARGS(), date: null }
    expect(shapeError('screener.run', noDate)).toBeNull()
    expect(shapeError('screener.run', ARGS({ date: 'nov 20' }))).toBeNull()
    expect(shapeError('screener.run', ARGS({ date: null }))).toBeNull()
    const m = manifestFor({ surface: 'charts' }).find(c => c.name === 'screener.run')
    expect(m.args.properties.date).toEqual({ type: ['string', 'null'] })
    // the hint is at the manifest's 1000-character cap: the rule rides with the other screen rules in the screener context
    expect(m.hints.length).toBeLessThanOrEqual(1000)
    const { context } = buildContext(makeBoard([]).host, { surface: 'charts', message: 'stocks above $10 as of last friday' })
    expect(context.screener[0].compose).toMatch(/ date: a past day they name; else null\.$/)
  })
})
