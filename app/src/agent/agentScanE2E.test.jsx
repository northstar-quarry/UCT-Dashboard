// P4 SCAN-E2E (owner Jan-1 beta priority 4: scanning). "Run my momentum scan, rank by RS, exclude earnings this week,
// open charts for the top four" is ONE composed plan the model writes from general capabilities, never a phrase reader:
//   screener.run {base: <a savedScreens id>, filters: [the exclusion], sort_field: <the order>, as: "screen1"}
//   → widget.addCharts {symbols: {from: "screen1", top: 4}}   (or → watchlist.create + watchlist.add {from, top})
// `base` starts the screen from the member's saved screen; the added conditions / order compose onto its stored spec by
// the refinement rules (scanRefine.composeRefine), and the saved screen is never changed. Every case runs through the
// REAL panel (capability-regression harness: mountCase / replay) with a scripted model plan; the harness engine applies
// the wire filters AND the wire sort to a synthetic universe (T01..T18: adr_pct 2+i, chg_pct_3m 30+2i, days_to_earnings i,
// price 10+5i, chg_pct_1m 20+i), so the charts opened prove the filter, the exclusion and the order. No market values.
import { describe, it, expect } from 'vitest'
import { replay } from './qa/capabilityRegression/testing/run'
import { sortedRows } from './qa/capabilityRegression/testing/harness'

const SCREENS = [
  { id: 7, name: 'Momentum Scan', spec: { filters: [{ key: 'adr_pct', op: 'gt', min: 5 }] } },
  { id: 8, name: 'Pullback Scan', spec: { filters: [{ key: 'chg_pct', op: 'lt', max: 5 }], sort: { key: 'chg_pct_1m', dir: 'desc' } } },
  // a saved screen built on a proprietary rating (F-16): the Agent refuses it by name, never strips the rating
  { id: 9, name: 'RS Leaders', spec: { filters: [{ key: 'rs_rank', op: 'gte', min: 90 }] } },
]
const seed = { screens: SCREENS, sortRows: true }   // sortRows: the harness engine applies the wire sort (opt-in)
const F = (field, op, value) => ({ field, op, value, max: null, values: null })
const RUN = (args) => ({ action: 'screener.run', target: '$screener', args: { filters: [], sort_field: null, sort_dir: null, mode: 'new', show: null, as: null, within: null, logic: null, rank: null, base: null, ...args } })
const CHARTS = (top, timeframe = null) => ({ action: 'widget.addCharts', target: '$workspace', args: { symbols: { from: 'screen1', top }, timeframe, chart_type: null, exact: null } })
const NO_SCAN = ['^POST /api/screener/scan', 'screen\\.run']
// the board's own chart (NVDA) first, the new charts after it in the screen's order
const charts = (...syms) => ({ count: syms.length + 1, symbols: ['NVDA', ...syms] })

// the canonical chain with a PUBLIC order (3-month change): base Momentum Scan (ADR > 5% → T05..T18), earnings this week
// excluded (days_to_earnings > 5 → T07..T18), highest 3-month change first → T18, T17, T16, T15
const CANONICAL_PLAN = (timeframe = null) => ({ disposition: 'propose', ops: [
  RUN({ base: '7', filters: [F('days_to_earnings', 'gt', 5)], sort_field: 'chg_pct_3m', sort_dir: 'desc', as: 'screen1' }), CHARTS(4, timeframe)] })
const TOP4 = ['T18', 'T17', 'T16', 'T15']

describe('the harness engine orders like the Screener (stable, nulls last)', () => {
  it('sorts by the wire key and direction, keeps universe order on a key no row carries', () => {
    const rows = [{ t: 'a', k: 1 }, { t: 'b', k: null }, { t: 'c', k: 3 }, { t: 'd' }]
    expect(sortedRows(rows, { key: 'k', dir: 'desc' }).map(r => r.t)).toEqual(['c', 'a', 'b', 'd'])
    expect(sortedRows(rows, { key: 'k', dir: 'asc' }).map(r => r.t)).toEqual(['a', 'c', 'b', 'd'])
    expect(sortedRows(rows, { key: 'market_cap', dir: 'desc' }).map(r => r.t)).toEqual(['a', 'b', 'c', 'd'])
  })
})

describe('saved scan → filter / exclude earnings → rank → open the top N charts, one composed plan', () => {
  const chain = (say, plan, afterCharts) => replay({ board: 'SCAN', seed, steps: [{
    say, model: plan,
    // the card: one proposal, the saved screen named, nothing run, nothing opened
    expect: { proposal: true, unchanged: true, proposalSays: ['Momentum Scan'], noCalls: NO_SCAN },
    approve: true,
    // Apply: the screen runs ONCE, fresh, on the saved spec + the added conditions, ordered; the charts are its top N
    afterApprove: { receipt: true, charts: afterCharts, reads: ['^POST /api/screener/scan .*"key":"adr_pct".*"key":"days_to_earnings","op":"gt","min":5.*"sort":\\{"key":"chg_pct_3m","dir":"desc"\\}'] },
  }] }, say)

  it('the canonical request (with a public order): the top four by 3-month change, earnings this week excluded', async () => {
    await chain('Run my momentum scan, rank by 3-month change, exclude earnings this week, open charts for the top four.', CANONICAL_PLAN(), charts(...TOP4))
  }, 40000)
  it.each([
    'pull up my Momentum Scan, drop anything reporting in the next few days, best 3-month performers first, and throw the top 4 on charts',
    'from my momentum screen give me 4 charts of the strongest 3 month movers that aren\'t reporting earnings this week',
    'momentum scan → no earnings this week → sort by 3m change → chart the first four',
    'can you take the names my Momentum Scan finds, skip the ones with earnings coming up this week, and open the four with the biggest 3 month gains',
  ])('unfamiliar phrasing: %s', async (say) => {
    await chain(say, CANONICAL_PLAN(), charts(...TOP4))
  }, 40000)
  it('the same chain on weekly charts (a timeframe on the charts op)', async () => {
    const m = await chain('open weekly charts of the top four from my momentum scan by 3 month change, no earnings this week', CANONICAL_PLAN('W'), { ...charts(...TOP4), tfs: ['D', 'W', 'W', 'W', 'W'] })
    expect(m).toBeTruthy()
  }, 40000)

  it('a different filter and order on the same saved scan: only names over $50, highest ADR first, the first three', async () => {
    // ADR > 5% (saved) AND price > $50 → T10..T18 (price 10+5i); highest ADR first → T18, T17, T16
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'take my momentum scan but just stocks above 50 bucks, order by ADR highest first, and open the first three',
      model: { disposition: 'propose', ops: [RUN({ base: '7', filters: [F('price', 'gt', 50)], sort_field: 'adr_pct', sort_dir: 'desc', as: 'screen1' }), CHARTS(3)] },
      expect: { proposal: true, unchanged: true, noCalls: NO_SCAN }, approve: true,
      afterApprove: { receipt: true, charts: charts('T18', 'T17', 'T16'), reads: ['^POST /api/screener/scan .*"key":"adr_pct".*"key":"price","op":"gt","min":50.*"sort":\\{"key":"adr_pct","dir":"desc"\\}'] },
    }] }, 'price+adr')
  }, 40000)

  it('a new order REPLACES the saved screen\'s own sort (Pullback Scan is stored by 1-month change)', async () => {
    // Pullback Scan: chg_pct < 5 → chg_pct = i-3 < 5 → T01..T08; re-ordered by days to earnings, fewest first → T01, T02
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'chart the two names from my pullback scan that report soonest',
      model: { disposition: 'propose', ops: [RUN({ base: '8', sort_field: 'days_to_earnings', sort_dir: 'asc', as: 'screen1' }), CHARTS(2)] },
      expect: { proposal: true, unchanged: true, proposalSays: ['Pullback Scan'] }, approve: true,
      afterApprove: { receipt: true, charts: charts('T01', 'T02'), reads: ['^POST /api/screener/scan .*"key":"chg_pct","op":"lt","max":5.*"sort":\\{"key":"days_to_earnings","dir":"asc"\\}'] },
    }] }, 'sort replaces')
  }, 40000)

  it('the same composition fills a NEW watchlist: the top ten of the saved scan, earnings this week excluded', async () => {
    const m = await replay({ board: 'SCAN', seed, steps: [{
      say: 'put the top 10 from my momentum scan by 3 month change, minus anything reporting this week, in a new watchlist called Leaders',
      model: { disposition: 'propose', ops: [
        RUN({ base: '7', filters: [F('days_to_earnings', 'gt', 5)], sort_field: 'chg_pct_3m', sort_dir: 'desc', as: 'screen1' }),
        { action: 'watchlist.create', target: '$watchlistLibrary', args: { name: 'Leaders', as: 'new1' } },
        { action: 'watchlist.add', target: 'new1', args: { symbols: { from: 'screen1', top: 10 } } }] },
      expect: { proposal: true, unchanged: true, noCalls: NO_SCAN }, approve: true,
      afterApprove: { receipt: true, watchlistOrder: { name: 'Leaders', symbols: ['T18', 'T17', 'T16', 'T15', 'T14', 'T13', 'T12', 'T11', 'T10', 'T09'] } },
    }] }, 'watchlist')
    expect((m.board.state.server.lists.find(l => l.name === 'Leaders')?.items || []).some(i => ['T05', 'T06', 'T07', 'T08'].includes(i.sym))).toBe(false)
  }, 40000)

  it('asked as a question (no later op): the saved scan + the added condition is answered as one screen, named', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'run the momentum scan but only stocks above $20',
      model: { ops: [RUN({ base: '7', filters: [F('price', 'gt', 20)] })] },
      expect: { unchanged: true, says: ['Momentum Scan: 14 stocks match'], reads: ['screen\\.run.*"key":"adr_pct".*"key":"price","op":"gt","min":20'] },
    }] }, 'answer')
  }, 40000)
})

describe('honest refusals: nothing is proposed, run or opened', () => {
  it('the canonical words with RS Rank (a proprietary rating, owner F-16): refused before any card, the public alternative named', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'Run my momentum scan, rank by RS, exclude earnings this week, open charts for the top four.',
      model: { disposition: 'propose', ops: [RUN({ base: '7', filters: [F('days_to_earnings', 'gt', 5)], sort_field: 'rs_rank', sort_dir: 'desc', as: 'screen1' }), CHARTS(4)] },
      expect: { proposal: false, unchanged: true, noCalls: NO_SCAN, says: ["can't screen on UCT's proprietary ratings", 'public alternative: 3-month price change'] },
    }] }, 'rs')
  }, 40000)
  it.each([
    ['an invented id', '99'],
    ['the member\'s words for a scan they do not have', 'breakout'],
  ])('a saved scan that does not exist (%s): a clear answer with the real names, nothing opened', async (_what, base) => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'run my breakout scan, sort by 3 month change and open the top four',
      model: { disposition: 'propose', ops: [RUN({ base, sort_field: 'chg_pct_3m', sort_dir: 'desc', as: 'screen1' }), CHARTS(4)] },
      expect: { proposal: false, unchanged: true, noCalls: NO_SCAN, says: ["couldn't find", 'Momentum Scan, Pullback Scan'] },
    }] }, `missing ${base}`)
  }, 40000)
  it('the same for screener.runSaved as the producer: refused before the card (it used to fail only at Apply)', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'run my breakout scan and chart the top 4',
      model: { disposition: 'propose', ops: [{ action: 'screener.runSaved', target: '$screener', args: { screen: '99', show: null, as: 'screen1' } }, CHARTS(4)] },
      expect: { proposal: false, unchanged: true, noCalls: NO_SCAN, says: ["couldn't find"] },
    }] }, 'runSaved missing')
  }, 40000)
  it('a saved scan built on a proprietary rating is refused by its own name, never run without the rating', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'open the top 4 from my RS Leaders scan by 3 month change',
      model: { disposition: 'propose', ops: [RUN({ base: '9', sort_field: 'chg_pct_3m', sort_dir: 'desc', as: 'screen1' }), CHARTS(4)] },
      expect: { proposal: false, unchanged: true, noCalls: NO_SCAN, says: ['RS Leaders', "can't screen on UCT's proprietary ratings"] },
    }] }, 'rated base')
  }, 40000)
  it('the saved screen itself is never changed by a composed run', async () => {
    const m = await replay({ board: 'SCAN', seed, steps: [{ say: 'chart the top four of my momentum scan by 3 month change without earnings this week', model: CANONICAL_PLAN(), expect: { proposal: true }, approve: true, afterApprove: { receipt: true } }] }, 'unchanged saved')
    expect(m.p.st.calls.some(c => /^\/api\/screener\/saved-screens\//.test(c[1]) || (c[1] === '/api/screener/saved-screens' && c[0] !== 'GET'))).toBe(false)
  }, 40000)
})

// ── AUDIT-2 (NO-GO on 30542b0459) pins: the list scope (K5b) and the saved order (K7b) survive the composition; the name
// fallback (K6), `standing` (K3) and the unloaded saved list (K8). The faithful engine (seed.sortRows) applies the wire
// sort AND the `list` scope (wl:<id>) from the board's own watchlists.
describe('AUDIT-2 pins: what the saved screen brings is kept, what the request adds is applied', () => {
  // Pullback Scan (id 8): chg_pct < 5 → T01..T08, stored by 1-month change, highest first (chg_pct_1m 20+i).
  // The board's Swing list (w3) holds T02, T05, T07, T12 (T12 fails the saved filter).
  it('K5b + K7b: a saved scan run "in" a list is scoped to the list AND keeps its own order', async () => {
    // list ∩ saved filter = T02, T05, T07; saved order (1M change desc) → T07, T05, T02. (Whole market would give
    // T08, T07, T06; the universe order would give T02, T05, T07.)
    await replay({ board: 'SCAN_LISTS', seed, steps: [{
      say: 'open the top three of my pullback scan in my Swing list',
      model: { disposition: 'propose', ops: [RUN({ base: '8', within: '$ctx:watchlists.1.ref', as: 'screen1' }), CHARTS(3)] },
      expect: { proposal: true, unchanged: true, noCalls: NO_SCAN, proposalSays: ['Pullback Scan'] }, approve: true,
      afterApprove: { receipt: true, charts: charts('T07', 'T05', 'T02'),
        reads: ['^POST /api/screener/scan .*"key":"chg_pct","op":"lt","max":5.*"key":"list","op":"in","value":"wl:w3".*"sort":\\{"key":"chg_pct_1m","dir":"desc"\\}'] },
    }] }, 'K5b list scope + saved order')
  }, 40000)
  it('K7b: a filter added to a saved scan keeps the saved scan\'s own order', async () => {
    // saved T01..T08 ∩ price > 25 (10+5i) → T05..T08; saved order (1M change desc) → T08, T07, T06 (unsorted: T05, T06, T07)
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'my pullback scan, only names above $25 — chart the first three',
      model: { disposition: 'propose', ops: [RUN({ base: '8', filters: [F('price', 'gt', 25)], as: 'screen1' }), CHARTS(3)] },
      expect: { proposal: true, unchanged: true, noCalls: NO_SCAN }, approve: true,
      afterApprove: { receipt: true, charts: charts('T08', 'T07', 'T06'),
        reads: ['^POST /api/screener/scan .*"key":"chg_pct","op":"lt","max":5.*"key":"price","op":"gt","min":25.*"sort":\\{"key":"chg_pct_1m","dir":"desc"\\}'] },
    }] }, 'K7b saved order kept')
  }, 40000)
  it('K6: the model wrote the screen\'s NAME as base: that screen is used', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'chart the top two of my momentum scan by 3 month change',
      model: { disposition: 'propose', ops: [RUN({ base: 'Momentum Scan', sort_field: 'chg_pct_3m', sort_dir: 'desc', as: 'screen1' }), CHARTS(2)] },
      expect: { proposal: true, unchanged: true, proposalSays: ['Momentum Scan'] }, approve: true,
      afterApprove: { receipt: true, charts: charts('T18', 'T17'), reads: ['^POST /api/screener/scan .*"key":"adr_pct","op":"gt","min":5.*"sort":\\{"key":"chg_pct_3m","dir":"desc"\\}'] },
    }] }, 'K6 by name')
  }, 40000)
  it('K6: an ambiguous name is refused with the real names, nothing run or opened', async () => {
    const two = { ...seed, screens: [...SCREENS, { id: 11, name: 'Breakout Daily', spec: { filters: [{ key: 'price', op: 'gt', min: 20 }] } }, { id: 12, name: 'Breakout Weekly', spec: { filters: [{ key: 'price', op: 'gt', min: 40 }] } }] }
    await replay({ board: 'SCAN', seed: two, steps: [{
      say: 'chart the top two of my breakout scan',
      model: { disposition: 'propose', ops: [RUN({ base: 'Breakout', sort_field: 'chg_pct_3m', sort_dir: 'desc', as: 'screen1' }), CHARTS(2)] },
      expect: { proposal: false, unchanged: true, noCalls: NO_SCAN, says: ["couldn't find one saved screen called “Breakout”", 'Breakout Daily, Breakout Weekly'] },
    }] }, 'K6 ambiguous')
  }, 40000)
  it('K3: a base screen right after another screen is never mistaken for a carried copy of it (no "narrow or new?" ask)', async () => {
    // step 1: a tech screen (a list value). Step 2's words never name tech, and its plan writes the sector on the saved scan:
    // with `standing` counted for a base screen, the carried-list guard would ask "narrow your last screen or start new?"
    await replay({ board: 'SCAN', seed, steps: [
      { say: 'find tech stocks above $50', model: { ops: [RUN({ filters: [{ field: 'sector', op: 'in', value: null, max: null, values: ['technology'] }, F('price', 'gt', 50)] })] }, expect: { unchanged: true, reads: ['screen\\.run.*"sector"'] } },
      { say: 'chart the top two of my momentum scan by 3 month change',
        model: { disposition: 'propose', ops: [RUN({ base: '7', filters: [{ field: 'sector', op: 'in', value: null, max: null, values: ['technology'] }], sort_field: 'chg_pct_3m', sort_dir: 'desc', as: 'screen1' }), CHARTS(2)] },
        expect: { proposal: true, unchanged: true, saysNot: ['narrow your last screen'] }, approve: true,
        afterApprove: { receipt: true, charts: charts('T18', 'T17'), reads: ['^POST /api/screener/scan (?!.*"key":"price").*"key":"adr_pct".*"key":"sector"'] } },
    ] }, 'K3 standing')
  }, 40000)
})

describe('K8: the saved screens not loaded when the plan is checked — said, read fresh at Apply, never guessed', () => {
  it('validateProduce defers, the card says so, and produce reads the list then runs (or refuses) the real screen', async () => {
    const { registerBuiltins } = await import('./builtins')
    const { getCapability } = await import('./capabilities')
    const { _resetScreenerCache, loadMeta, savedScreensNow } = await import('./capabilities/screener')
    registerBuiltins()
    _resetScreenerCache()
    const sent = []
    const prev = globalThis.fetch
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url); const body = init.body ? JSON.parse(init.body) : null
      sent.push([init.method || 'GET', u, body])
      const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
      if (u.startsWith('/api/screener/fields')) return json({ fields: [{ key: 'adr_pct', label: 'ADR %', type: 'range', unit: '%' }, { key: 'chg_pct_3m', label: 'Change 3M', type: 'range', unit: '%' }] })
      if (u === '/api/screener/saved-screens') return json({ saved: SCREENS, starters: [] })
      if (u === '/api/screener/scan') return json({ total: 2, rows: [{ ticker: 'T18', chg_pct_3m: 64 }, { ticker: 'T17', chg_pct_3m: 62 }], snapshot_date: '2026-10-07' })
      return json({})
    }
    try {
      await loadMeta()
      expect(savedScreensNow()).toBe(null)
      const run = getCapability('screener.run')
      const args = { filters: [], sort_field: 'chg_pct_3m', sort_dir: 'desc', mode: 'new', show: null, as: 'screen1', within: null, logic: null, rank: null, base: '7' }
      expect(run.validateProduce(args, 'screener', null)).toBe(null)
      expect(run.describeProduce(args, 'screener', null)).toMatch(/read when you apply, and nothing runs if it isn't there/)
      expect(getCapability('screener.runSaved').validateProduce({ screen: '7' })).toBe(null)
      const out = await run.produce(args, null)
      expect(out.symbols).toEqual(['T18', 'T17'])
      expect(sent.some(c => c[1] === '/api/screener/saved-screens')).toBe(true)
      expect(sent.find(c => c[1] === '/api/screener/scan')[2]).toMatchObject({ filters: [{ key: 'adr_pct', op: 'gt', min: 5 }], sort: { key: 'chg_pct_3m', dir: 'desc' } })
      _resetScreenerCache(); await loadMeta()
      await expect(run.produce({ ...args, base: '99' }, null)).rejects.toThrow(/couldn't find that saved screen/)
    } finally { globalThis.fetch = prev; _resetScreenerCache() }
  })
})
