// SC-8 — a saved screen AS OF A PAST SESSION: "what did my momentum scan show on Nov 20", "run my momentum scan as of last
// Friday". screener.runSaved gains `date` (the member's own date words; null = today's screen, exactly as before). The words
// resolve through the ONE date resolver (agent/dateWords.js: the ET calendar day); the trading SESSION is the server's
// (POST /api/screener/asof → asof_scan: resolve_session on the exchange calendar, `market_closed` when the day had none).
// Read-only (T1). Forward returns are OUT: the past-day result carries them, the Agent never shows them.
// Fetch mocked; Date pinned to Fri 2026-12-04 12:00 ET; made-up tickers (ZQ*), made-up prices.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { registerBuiltins } from './builtins'
import { getCapability, shapeError } from './capabilities'
import { _resetScreenerCache, loadMeta, loadSaved } from './capabilities/screener'
import { resolveAsOfDate } from './capabilities/screenAsOf'
import { selectGroups, wordsSelect } from './routing'
import { presentOf, itemsFromTurns } from './present'
import { resolveRefs } from './compose'
import { makeBoard } from './__fixtures__/board'

registerBuiltins()
const NOW = '2026-12-04T17:00:00Z'                           // Fri Dec 4 2026, 12:00 ET
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true }); vi.setSystemTime(new Date(NOW)) })
afterAll(() => { vi.useRealTimers() })

const SAVED = { saved: [
  { id: 7, name: 'Momentum Scan', spec: { filters: [{ key: 'price', op: 'gt', min: 1 }], sort: { key: 'price', dir: 'desc' } } },
  { id: 9, name: 'RS Leaders', spec: { filters: [{ key: 'rs_rank', op: 'gte', min: 90 }] } },
  { id: 11, name: 'Tech Names', spec: { filters: [{ key: 'sector', op: 'in', values: ['Technology'] }] } },
  { id: 12, name: 'Optionable Movers', spec: { filters: [{ key: 'optionable', op: 'eq', value: true }] } },
  { id: 13, name: 'Stage Two', spec: { filters: [{ key: 'stage2', op: 'eq', value: true }] } },
], starters: [{ id: 's1', name: 'Starter Gap', spec: { filters: [{ key: 'price', op: 'lt', max: 50 }] } }] }
// asof_scan.run's receipt sentences, word for word (api/services/screener/asof_scan.py)
const ENTRY_NOTE = "Screened on 2026-11-20's data (published the next morning), entered at 2026-11-23's close; every later return is measured from that entry."
const VALUES = 'Screened values are at that day\'s close. Filters read prices and volumes as traded that day; the table shows them split-adjusted, like the chart.'
const FUND_BACKFILL = "Fundamentals are what SEC filings had made public by that day's close."
const FUND_NIGHTLY = 'As the screener measured it that night.'
const STATICS = "Sector, industry, theme, type, exchange, country, IPO date and company name are today's classification, not that day's."
const SURVIVORS = 'Only stocks still listed today are included.'
const OPTIONS = "Optionable and shortable are today's flags, not that day's."
const STAGES = 'Stage 2 and Stage 4 are worked out from that day\'s split-adjusted prices.'
const ALWAYS = (source = 'nightly') => [VALUES, source === 'backfill' ? FUND_BACKFILL : FUND_NIGHTLY, STATICS, SURVIVORS]
const NOTES = [ENTRY_NOTE, ...ALWAYS()]
/** The notes as the server words them for this spec and source (always-on; rebuilt criteria on a backfilled day; today's flags). */
const serverNotes = (spec, source = 'nightly') => {
  const keys = (spec?.filters || []).map(f => f.key)
  return [ENTRY_NOTE, ...ALWAYS(source), ...(source === 'backfill' && keys.some(k => ['stage2', 'stage4'].includes(k)) ? [STAGES] : []),
    ...(keys.some(k => ['optionable', 'shortable'].includes(k)) ? [OPTIONS] : [])]
}
// the past-day result exactly as asof_scan.run shapes it — forward returns included, so "never shown" is a real pin
const ROW = (t, close) => ({ ticker: t, close_then: close, entry_session: '2026-11-23', entry_move_pct: 1.5, price: close * 4, chg_pct_1d: 2.25, company: `${t} Corp`,
  fwd_1w: 3.1, fwd_1m: -4.2, fwd_3m: null, fwd_6m: null, since_pct: 7.7, last_session: '2026-12-03' })
let asof
const RESULT = (over = {}) => ({ requested: '2026-11-20', session: '2026-11-20', market_closed: false, universe: 4000, source: 'nightly',
  entry: '2026-11-23', entry_rule: 'next_session_close', notes: NOTES, total: 3, rows: [ROW('ZQA', 41.5), ROW('ZQB', 22), ROW('ZQC', 9.75)], ...over })
beforeEach(async () => {
  _resetScreenerCache()
  asof = { status: 200, source: 'nightly', body: (b) => ({ job: null, state: 'done', done: 1, total: 1, result: RESULT({ requested: b.date, session: b.date, source: asof.source, notes: serverNotes(b.spec, asof.source) }) }) }
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
    if (String(url).startsWith('/api/screener/fields')) return json({ fields: [{ key: 'price', label: 'Price', type: 'range', unit: '$' }] })
    if (url === '/api/screener/saved-screens') return json(SAVED)
    if (url === '/api/screener/scan') return json({ total: 3, rows: [{ ticker: 'ZQA', price: 10 }, { ticker: 'ZQB', price: 9 }, { ticker: 'ZQC', price: 8 }], snapshot_date: '2026-10-07' })
    if (url === '/api/screener/asof') return json(asof.body(JSON.parse(init.body)), asof.status)
    return json({})
  })
  await loadMeta()
  await loadSaved({ force: true })
})
afterEach(() => vi.restoreAllMocks())
const cap = () => getCapability('screener.runSaved')
const calls = () => globalThis.fetch.mock.calls.filter(([u]) => !String(u).startsWith('/api/screener/fields') && u !== '/api/screener/saved-screens')
const answer = async (args) => { const a = await cap().answer(null, { screen: '7', show: null, as: null, ...args }); return typeof a === 'string' ? { text: a } : a }

describe('(a) the member\'s date words resolve through the one resolver (dateWords.js), against the ET calendar', () => {
  it.each([
    ['last friday', '2026-11-27'], ['Nov 20', '2026-11-20'], ['a week ago', '2026-11-27'], ['2026-11-20', '2026-11-20'],
    ['as of nov 20', '2026-11-20'], ['11/20', '2026-11-20'], ['yesterday', '2026-12-03'], ['nov 20, 2025', '2025-11-20'],
  ])('“%s” → %s', (w, day) => { expect(resolveAsOfDate(w)).toEqual({ day, word: expect.any(String) }) })
  it('the day sent is the resolved one, and the answer states the session the server screened', async () => {
    const a = await answer({ date: 'last friday' })
    expect(JSON.parse(calls()[0][1].body).date).toBe('2026-11-27')
    expect(a.text).toMatch(/^“Momentum Scan” as of the close of Fri, Nov 27: 3 stocks matched\./)
  })
  it('a day with no session (a weekend, a holiday): the server\'s session is the one said, and why', async () => {
    asof.body = () => ({ state: 'done', result: RESULT({ requested: '2026-11-22', session: '2026-11-20', market_closed: true }) })
    const a = await answer({ date: 'nov 22' })
    expect(a.text).toMatch(/^“Momentum Scan” as of the close of Fri, Nov 20: 3 stocks matched\. Sun, Nov 22 was not a trading day, so this is the session before it\./)
  })
})

describe('(b) a future day is refused; a missing year that lands in the future is asked, never guessed', () => {
  it.each([['dec 20 2026', 'Sun, Dec 20, 2026'], ['2026-12-05', 'Sat, Dec 5, 2026'], ['12/24/2026', 'Thu, Dec 24, 2026']])('“%s” (a year given, still ahead): refused, nothing read', async (w, day) => {
    const a = await answer({ date: w })
    expect(a.text).toBe(`${day} hasn't happened yet. A past-day scan needs a session that has closed.`)
    expect(calls()).toEqual([])
  })
  it('“dec 20” (no year, this year\'s is ahead): asks with the year it would have used and the past one', async () => {
    const a = await answer({ date: 'dec 20' })
    expect(a.text).toBe('“dec 20” with no year would be Sun, Dec 20, 2026, which hasn\'t happened yet. Did you mean Sat, Dec 20, 2025? Say the year and I\'ll run it.')
    expect(calls()).toEqual([])
  })
  it.each([['today', /today's results/], ['last week', /one session/], ['last month', /one session/], ['next friday', /couldn't read/], ['tomorrow', /couldn't read/]])(
    '“%s”: refused with the reason, nothing read', async (w, why) => {
      const a = await answer({ date: w })
      expect(a.text).toMatch(why)
      expect(calls()).toEqual([])
    })
  it('the same refusals come BEFORE any card when it is a producer (validateProduce)', () => {
    expect(cap().validateProduce({ screen: '7', date: 'dec 20' })).toMatch(/Did you mean Sat, Dec 20, 2025\?/)
    expect(cap().validateProduce({ screen: '7', date: 'dec 20 2026' })).toMatch(/hasn't happened yet/)
    expect(cap().validateProduce({ screen: '7', date: 'last week' })).toMatch(/one session/)
    expect(cap().validateProduce({ screen: '7', date: 'nov 20' })).toBeNull()
  })
})

describe('(c) AS OF that session, plainly — never today\'s quote or price columns, never the forward returns', () => {
  it('the answer says it is that session\'s, and its table is Symbol + that day\'s close only', async () => {
    const a = await answer({ date: 'nov 20' })
    expect(a.text).toContain("These are that session's matches and closes, not today's.")
    expect(a.text).toContain('Only stocks still listed today are included.')
    expect(a.table.columns.map(c => c.label)).toEqual(['Symbol', 'Close on Fri, Nov 20'])
    expect(a.table.rows).toEqual([{ ticker: 'ZQA', close: '$41.50' }, { ticker: 'ZQB', close: '$22.00' }, { ticker: 'ZQC', close: '$9.75' }])
    expect(JSON.stringify(a)).not.toMatch(/fwd_|since_pct|entry_move|3\.1|-4\.2|7\.7|2\.25|return/i)
  })
  it('nothing but the past-day read is fetched: no live quote, no today\'s scan', async () => {
    await answer({ date: 'nov 20' })
    expect(calls().map(([u]) => u)).toEqual(['/api/screener/asof'])
  })
  it('the card says AS OF that day before anything runs', () => {
    expect(cap().describeProduce({ screen: '7', date: 'nov 20' })).toBe('Run your screen “Momentum Scan” as of the close of Fri, Nov 20 — that day\'s matches, not today\'s; read when you apply')
  })
  it('as a producer: that session\'s names, in the server\'s order, and a summary that says so', async () => {
    const r = await cap().produce({ screen: '7', show: null, as: 's1', date: 'nov 20' })
    expect(r.symbols).toEqual(['ZQA', 'ZQB', 'ZQC'])
    expect(r.count).toBe(3)
    expect(r.summary).toBe('“Momentum Scan” as of the close of Fri, Nov 20: 3 matches (that session\'s, not today\'s)')
    expect(r.notes).toEqual(ALWAYS())
    expect(calls().map(([u]) => u)).toEqual(['/api/screener/asof'])
  })
  it('the screen\'s own spec is what is sent (filters, sort), for a starter too', async () => {
    await answer({ screen: 's1', date: 'nov 20' })
    expect(JSON.parse(calls()[0][1].body)).toEqual({ spec: { filters: [{ key: 'price', op: 'lt', max: 50 }], sort: null, rank: null, logic: null }, date: '2026-11-20' })
  })
  it('a result without the entry rule (the old look-ahead shape) is never shown', async () => {
    asof.body = (b) => ({ state: 'done', result: RESULT({ entry_rule: undefined, requested: b.date, session: b.date }) })
    const a = await answer({ date: 'nov 20' })
    expect(a.text).toMatch(/^I didn't run “Momentum Scan” as of Fri, Nov 20: the past-day result came back in an old shape\. Please try again\.$/)
    await expect(cap().produce({ screen: '7', show: null, as: 's1', date: 'nov 20' })).rejects.toThrow('old shape')
  })
  it('an as-of answer does not become the conversation\'s last screen (a later "these" is never today\'s run of it)', async () => {
    const { lastScreenNow } = await import('./capabilities/screener')
    await answer({ date: 'nov 20' })
    expect(lastScreenNow()).toBeNull()
  })
})

describe('honest refusals from the server and F-16', () => {
  it('a criterion the day cannot answer is refused by its name, never answered with today\'s value', async () => {
    asof.body = (b) => ({ state: 'done', result: { ...RESULT({ requested: b.date, session: b.date }), refused: [{ key: 'price', label: 'Price', reason: "we hold no history of it yet, so it can't be measured on a past day" }], rows: [], total: 0 } })
    const a = await answer({ date: 'nov 20' })
    // a limit of the past day alone: today's run is offered
    expect(a.text).toBe("I didn't run “Momentum Scan” as of Fri, Nov 20: Price — we hold no history of it yet, so it can't be measured on a past day. I can run it for today.")
    await expect(cap().produce({ screen: '7', show: null, as: 's1', date: 'nov 20' })).rejects.toThrow('Price — we hold no history')
  })
  it.each([
    [400, { detail: 'History currently goes back to 2019-01-02. Pick a later date.' }, 'History currently goes back to 2019-01-02. Pick a later date'],
    [200, { state: 'error', error: '2026-11-20 hasn\'t been prepared yet. History is being filled in, newest days first.' }, 'hasn\'t been prepared yet'],
  ])('the server\'s own sentence (HTTP %s)', async (status, body, said) => {
    asof = { status, body: () => body }
    const a = await answer({ date: 'nov 20' })
    expect(a.text).toMatch(/^I didn't run “Momentum Scan” as of Fri, Nov 20: /)
    expect(a.text).toContain(said)
  })
  it('fail-closed: the past-day read throws (network) or answers unreadable JSON — refused, never "no stocks matched"', async () => {
    const real = globalThis.fetch
    globalThis.fetch = vi.fn(async (url, init) => (url === '/api/screener/asof' ? Promise.reject(new TypeError('Failed to fetch')) : real(url, init)))
    expect((await answer({ date: 'nov 20' })).text).toBe("I didn't run “Momentum Scan” as of Fri, Nov 20: the Screener could not be reached.")
    await expect(cap().produce({ screen: '7', show: null, as: 's1', date: 'nov 20' })).rejects.toThrow('the Screener could not be reached')
    globalThis.fetch = vi.fn(async (url, init) => (url === '/api/screener/asof' ? new Response('<html>', { status: 200 }) : real(url, init)))
    const a = await answer({ date: 'nov 20' })
    expect(a.text).toBe("I didn't run “Momentum Scan” as of Fri, Nov 20: the past-day scan could not be run.")
    expect(a.text).not.toMatch(/matched/)
  })
  it('a screen on a hidden rating (F-16) is refused by its name, nothing read', async () => {
    const a = await answer({ screen: '9', date: 'nov 20' })
    expect(a.text).toMatch(/RS Leaders/)
    expect(a.text).toMatch(/proprietary/)
    expect(calls()).toEqual([])
  })
  it('the same as a producer: refused at Apply by the rating, nothing read', async () => {
    await expect(cap().produce({ screen: '9', show: null, as: 's1', date: 'nov 20' })).rejects.toThrow(/proprietary/)
    expect(calls()).toEqual([])
  })
  it('the answer shows at most SHOW_MAX (25) rows, and says how many of the total it shows', async () => {
    asof.body = (b) => ({ state: 'done', result: RESULT({ requested: b.date, session: b.date, total: 40, rows: Array.from({ length: 40 }, (_, i) => ROW(`ZQ${i}`, 10 + i)) }) })
    const a = await answer({ date: 'nov 20', show: 100 })
    expect(a.table.rows).toHaveLength(25)
    expect(a.text).toContain('Showing the first 25.')
  })
})

describe('the server\'s receipt notes: EVERY one that applies is said, word for word, on the answer AND the producer (owner research bar: proxy disclosure)', () => {
  const NOTE_LINES = (text) => text.split('\n').slice(1)
  // the producer's receipt: its short summary, then its notes (compose gives each its own line)
  const produce = async (screen) => { const r = await cap().produce({ screen, show: null, as: 's1', date: 'nov 20' }); return { ...r, said: [r.summary, ...(r.notes || [])] } }
  it('a plain spec: only the always-on notes, each on its own line under the lead, which says where they are', async () => {
    const a = await answer({ date: 'nov 20' })
    expect(a.text.split('\n')[0]).toMatch(/How a past day is read is under Details\.$/)
    expect(NOTE_LINES(a.text)).toEqual(ALWAYS())
    const r = await produce('7')
    expect(r.notes).toEqual(ALWAYS())
  })
  it('the entry / forward-return sentence is never said (the forward fields are never shown)', async () => {
    const a = await answer({ date: 'nov 20' })
    const r = await produce('7')
    for (const s of [a.text, ...r.said]) { expect(s).not.toContain('entered at'); expect(s).not.toMatch(/later return/) }
  })
  it('a sector screen: today\'s classification (STATICS) is said', async () => {
    const a = await answer({ screen: '11', date: 'nov 20' })
    expect(NOTE_LINES(a.text)).toContain(STATICS)
    expect((await produce('11')).said).toContain(STATICS)
  })
  it('an optionable screen: today\'s flags (OPTIONS) are said', async () => {
    const a = await answer({ screen: '12', date: 'nov 20' })
    expect(NOTE_LINES(a.text)).toEqual([...ALWAYS(), OPTIONS])
    expect((await produce('12')).notes).toEqual([...ALWAYS(), OPTIONS])
  })
  it('a criterion rebuilt by rule on a backfilled day: its note is said, with the filings sentence', async () => {
    asof.source = 'backfill'
    const a = await answer({ screen: '13', date: 'nov 20' })
    expect(NOTE_LINES(a.text)).toEqual([...ALWAYS('backfill'), STAGES])
    expect((await produce('13')).notes).toEqual([...ALWAYS('backfill'), STAGES])
  })
  it('a note the Agent has never seen is passed through as the server words it (never re-worded, never dropped)', async () => {
    const odd = 'A made-up receipt sentence the server could add later.'
    asof.body = (b) => ({ state: 'done', result: RESULT({ requested: b.date, session: b.date, notes: [...NOTES, odd] }) })
    expect(NOTE_LINES((await answer({ date: 'nov 20' })).text)).toEqual([...ALWAYS(), odd])
    expect((await produce('7')).said).toContain(odd)
  })
  it('as presented: the card leads with the count and where the notes are; Details holds every note', async () => {
    const v = presentOf(await answer({ screen: '12', date: 'nov 20' }))
    expect(v.text).toMatch(/^“Optionable Movers” as of the close of Fri, Nov 20: 3 stocks matched\..*How a past day is read is under Details\.$/)
    for (const n of [...ALWAYS(), OPTIONS]) expect(v.details.text).toContain(n)
  })
  it('a past day that matched nothing still says its notes', async () => {
    asof.body = (b) => ({ state: 'done', result: RESULT({ requested: b.date, session: b.date, total: 0, rows: [] }) })
    const a = await answer({ date: 'nov 20' })
    expect(a.text).toMatch(/no stocks matched/)
    expect(NOTE_LINES(a.text)).toEqual(ALWAYS())
  })
})

describe('the producer\'s notes survive a reload: one receipt line each, every one in full (AUDIT-2 NO-GO at 7b635e861a)', () => {
  const PRODUCE = { action: 'screener.runSaved', target: '$screener', args: { screen: '12', show: null, as: 's1', compare: null, date: 'nov 20' } }
  const CHARTS = { action: 'widget.addCharts', target: 'workspace', args: { symbols: { from: 's1', top: 2 }, timeframe: null, chart_type: null, exact: null } }
  const board = () => makeBoard([{ id: 'c1', type: 'chart', x: 0, y: 0, w: 24, h: 20, color: 'N', opts: {} }], { 'N:c1': 'ZQZ' })
  const restored = (lines) => itemsFromTurns([{ id: 1, role: 'outcome', text: lines.join(' · '), data: { kind: 'applied', actions: ['screener.runSaved', 'widget.addCharts'], lines } }])[0]
  it('the producer returns its notes apart from a short summary', async () => {
    const r = await cap().produce(PRODUCE.args)
    expect(r.notes).toEqual([...ALWAYS(), OPTIONS])
    expect(r.summary).toBe('“Optionable Movers” as of the close of Fri, Nov 20: 3 matches (that session\'s, not today\'s)')
  })
  it('compose pushes the summary, then each note as its OWN receipt line, each under the restore cut', async () => {
    const r = await resolveRefs([PRODUCE, CHARTS], board().host)
    expect(r.ok).toBe(true)
    expect(r.lines).toEqual(['“Optionable Movers” as of the close of Fri, Nov 20: 3 matches (that session\'s, not today\'s)', ...ALWAYS(), OPTIONS])
    for (const l of r.lines) expect(l.length).toBeLessThan(300)
  })
  it('a restored receipt (itemFromTurn) of an as-of producer run holds EVERY note in full', async () => {
    asof.source = 'backfill'
    const PROD13 = { ...PRODUCE, args: { ...PRODUCE.args, screen: '13' } }
    const r = await resolveRefs([PROD13, CHARTS], board().host)
    const item = restored(r.lines)
    expect(item.role).toBe('receipt')
    for (const n of [...ALWAYS('backfill'), STAGES]) expect(item.lines).toContain(n)
  })
  it('a receipt line over 300 characters restores with a VISIBLE cut (an ellipsis), never cut silently; shorter lines are unchanged', () => {
    const long = `${'A made-up receipt sentence. '.repeat(14)}The end.`
    expect(long.length).toBeGreaterThan(300)
    const item = restored(['Short line.', long, 'x'.repeat(300)])
    expect(item.lines[0]).toBe('Short line.')
    expect(item.lines[1].endsWith('…')).toBe(true)
    expect(item.lines[1].length).toBeLessThanOrEqual(300)
    expect(long.startsWith(item.lines[1].slice(0, -1))).toBe(true)
    expect(item.lines[2]).toBe('x'.repeat(300))                    // exactly 300 is not cut
  })
})

describe('fail closed on the job state: a body with a result but not "done" is never shown (Q9)', () => {
  it.each([['running', 'the past-day scan could not be run'], ['error', 'the server failed']])('state "%s" with a result → refused, answer and producer', async (state, said) => {
    asof.body = (b) => ({ state, ...(state === 'error' ? { error: 'the server failed' } : {}), result: RESULT({ requested: b.date, session: b.date }) })
    const a = await answer({ date: 'nov 20' })
    expect(a.text).toBe(`I didn't run “Momentum Scan” as of Fri, Nov 20: ${said}.`)
    expect(a.table).toBeUndefined()
    await expect(cap().produce({ screen: '7', show: null, as: 's1', date: 'nov 20' })).rejects.toThrow(said)
  })
})

describe('routing: "as of <date>" with a scan / screen named is the screen\'s day, never Replay Mode crowding out the charts', () => {
  it.each([
    'chart the top 4 from my momentum scan as of last friday',
    'open charts for the top 5 of my breakout screen as of nov 20',
  ])('“%s” → the charts and the screener, not chartSetup', (q) => {
    const g = selectGroups(q).selected
    expect(g).toEqual(expect.arrayContaining(['charts', 'screener']))
    expect(g).not.toContain('chartSetup')
    expect(wordsSelect('chartSetup', q)).toBe(false)
  })
  it.each([
    'show me the chart as of last friday', 'show NVDA bars as of nov 20', 'replay my scan charts as of nov 20',
  ])('“%s” (no scan named, or replay said) → still Replay Mode\'s words (chartSetup)', (q) => {
    expect(wordsSelect('chartSetup', q)).toBe(true)
  })
})

describe('(d) date null — or absent, as in every plan before SC-8 and the fast path — runs today\'s screen BYTE FOR BYTE as before', () => {
  // recorded on master 41c0a193ca (before SC-8), these exact strings
  const BODY = {
    answer7: '{"filters":[{"key":"price","op":"gt","min":1}],"sort":{"key":"price","dir":"desc"},"columns":["ticker","company","price","chg_pct_1d","price"],"page":1,"page_size":10}',
    produce7: '{"filters":[{"key":"price","op":"gt","min":1}],"sort":{"key":"price","dir":"desc"},"columns":["ticker","price"],"page":1,"page_size":500}',
    answerS1: '{"filters":[{"key":"price","op":"lt","max":50}],"sort":{"key":"market_cap","dir":"desc"},"columns":["ticker","company","price","chg_pct_1d","price"],"page":1,"page_size":10}',
    produceS1: '{"filters":[{"key":"price","op":"lt","max":50}],"sort":{"key":"market_cap","dir":"desc"},"columns":["ticker"],"page":1,"page_size":500}',
  }
  it.each([['absent', {}], ['null', { date: null }]])('date %s: the same request bodies, to the same route', async (_k, extra) => {
    const got = []
    for (const screen of ['7', 's1']) {
      globalThis.fetch.mockClear(); await cap().answer(null, { screen, show: null, as: null, ...extra }); got.push(calls().map(([u, i]) => [u, i?.body]))
      globalThis.fetch.mockClear(); await cap().produce({ screen, show: null, as: 's1', ...extra }); got.push(calls().map(([u, i]) => [u, i?.body]))
    }
    expect(got).toEqual([[['/api/screener/scan', BODY.answer7]], [['/api/screener/scan', BODY.produce7]], [['/api/screener/scan', BODY.answerS1]], [['/api/screener/scan', BODY.produceS1]]])
  })
  it('a plan without `date` still validates, and the fast path claims "run my Momentum Scan screen" with no date', () => {
    expect(shapeError('screener.runSaved', { screen: '7', show: null, as: null })).toBeNull()
    expect(cap().fast({ raw: 'run my Momentum Scan screen' })).toEqual({ screen: '7', show: null, as: null })
    expect(cap().describeProduce({ screen: '7' })).toBe('Run your screen “Momentum Scan” — fresh when you apply')
  })
  it('a plan with `compare` (SC-7) and no `date` validates too: the two optional args are independent', () => {
    expect(shapeError('screener.runSaved', { screen: '7', show: null, as: null, compare: { screen: 's1', keep: 'both' } })).toBeNull()
    expect(shapeError('screener.runSaved', { screen: '7', show: null, as: null, date: 'nov 20' })).toBeNull()
  })
})

describe('SC-7 × SC-8: compare AND a past day in one op — refused together, nothing read', () => {
  const BOTH = { screen: '7', show: null, as: null, compare: { screen: 's1', keep: 'both' }, date: 'nov 20' }
  const SAID = "I can't compare “Momentum Scan” and “Starter Gap” as of Fri, Nov 20 yet: a comparison runs on today's results only. I can compare them for today, or run “Momentum Scan” as of Fri, Nov 20 on its own"
  it('answered: the sentence, and no read (never today\'s compare said as of a past day)', async () => {
    expect((await answer(BOTH)).text).toBe(`${SAID}.`)
    expect(calls()).toEqual([])
  })
  it('as a producer: refused before any card, and at Apply', async () => {
    expect(cap().validateProduce(BOTH)).toBe(SAID)
    await expect(cap().produce({ ...BOTH, as: 's1' })).rejects.toThrow(SAID)
    expect(calls()).toEqual([])
  })
})

// ⛔ RAIL (owner live test 12-05): "run my Momentum Leaders scan as of Nov 20, 2026" / "run my last scan for Nov 20" were
// answered with a comparison error. The model filled the required-nullable `compare` beside `date` with the date's other
// reference. A dated run is ONE screen: a `compare` that is the same screen, or names no screen at all, is not a comparison.
// Generated over what the model put in `compare` × how the member said the day; every one runs the screen as of that day.
describe('RAIL: a dated run of ONE screen never yields a comparison', () => {
  const FILLERS = {
    itself: { screen: '7', keep: 'both' },
    itselfByName: { screen: 'Momentum Scan', keep: 'first_only' },
    last: { screen: 'last', keep: 'both' },
    lastScreen: { screen: 'lastScreen', keep: 'both' },
    theDay: { screen: 'Nov 20, 2026', keep: 'both' },
    empty: { screen: '', keep: 'both' },
  }
  const DAYS = ['nov 20', 'as of Nov 20, 2026', 'for Nov 20', 'on 2026-11-20', '11/20/26']
  const cases = Object.entries(FILLERS).flatMap(([f, compare]) => DAYS.map(d => [f, d, compare]))
  it.each(cases)('compare = %s, date “%s”: the screen runs as of that day — no compare sentence, no compare read', async (_f, date, compare) => {
    const a = await answer({ compare, date })
    expect(a.text).toMatch(/^“Momentum Scan” as of the close of Fri, Nov 20: /)
    expect(a.text).not.toMatch(/compar/i)
    expect(calls().map(([u]) => u)).toEqual(['/api/screener/asof'])
    expect(cap().validateProduce({ screen: '7', show: null, as: 's1', compare, date })).toBeNull()
    expect(cap().describeProduce({ screen: '7', show: null, as: 's1', compare, date })).toMatch(/^Run your screen “Momentum Scan” as of the close of Fri, Nov 20/)
  })
  it('control: two DIFFERENT screens with a date is still the honest can’t-yet sentence (never a past-day compare, never one dropped)', async () => {
    expect((await answer({ compare: { screen: 's1', keep: 'both' }, date: 'nov 20' })).text).toMatch(/^I can't compare “Momentum Scan” and “Starter Gap” as of Fri, Nov 20 yet: .* I can compare them for today, or run “Momentum Scan” as of Fri, Nov 20 on its own\.$/)
    expect(calls()).toEqual([])
  })
  it('control: with no date, a compare is untouched (SC-7 as before)', async () => {
    expect(cap().validateProduce({ screen: '7', show: null, as: null, compare: { screen: 'last', keep: 'both' }, date: null })).toMatch(/couldn't find|no saved screen/i)   // said, never silently dropped
  })
  it('the hint tells the model a date is never a compare, inside the manifest cap', () => {
    expect(cap().hints).toMatch(/A date is never a compare/)
    expect(cap().hints.length).toBeLessThanOrEqual(1000)
  })
})
