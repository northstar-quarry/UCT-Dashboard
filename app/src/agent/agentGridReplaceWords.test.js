// "replace my charts with X" / "open X as an N chart grid" — the member's WORDS decide what happens to the board's charts, in
// precedence order, for every plan the model may make (an add, or a grid re-symbol) and every board (1, 2 or 3 charts):
//   1. REPLACE words ("replace / swap / change my charts …") → the board's charts are replaced, never added beside. Fewer
//      tickers than charts → the EXISTING approval-gated Replace (chartGrid.set replace: 'charts'): a card that names what
//      goes, then exactly the named charts, and Undo exact. Never a removal without the card.
//   2. A grid COUNT or SHAPE equal to the tickers ("as a 2 chart grid", "2-chart", "2x2" of 4) → that grid: the board's charts
//      reused; more charts on the board than tickers → ASKED (replace, or add beside), never added beside silently.
//   3. A count or shape that does NOT match the tickers ("SPY and QQQ as a 4 chart grid") → refused, never 2 charts applied.
//   4. Otherwise as before (#3865 G4): an add stays an add ("open SPY and QQQ" with no count adds beside).
// Made-up boards (NVDA / AMD / TSLA charts), no network: the ticker search answers every ticker as known.
import { describe, it, expect } from 'vitest'
import { registerBuiltins } from './builtins'
import { planOps, collectTargets, prepareOps, summarize } from './executor'
import { commitPlan, undoEntry } from './runtime'
import { screenChartGrid, gridChoiceFor, multiChartPlan } from './multiChart'
import { chartRailRefusal } from './chartRail'
import { makeBoard } from './__fixtures__/board'

registerBuiltins()
const CTX = { surface: 'charts' }
globalThis.fetch = async (url) => {
  const q = /ticker-search\?q=([^&]+)/.exec(String(url))
  return new Response(JSON.stringify(q ? { results: [{ ticker: decodeURIComponent(q[1]).toUpperCase() }] } : {}), { status: 200, headers: { 'content-type': 'application/json' } })
}
const C = (id, x, y, w, h) => ({ id, type: 'chart', x, y, w, h, color: 'N', opts: {} })
const BOARDS = {
  one: () => makeBoard([C('c1', 0, 0, 24, 20)], { 'N:c1': 'NVDA' }),
  two: () => makeBoard([C('c1', 0, 0, 12, 20), C('c2', 12, 0, 12, 20)], { 'N:c1': 'NVDA', 'N:c2': 'AMD' }),
  three: () => makeBoard([C('c1', 0, 0, 8, 20), C('c2', 8, 0, 8, 20), C('c3', 16, 0, 8, 20)], { 'N:c1': 'NVDA', 'N:c2': 'AMD', 'N:c3': 'TSLA' }),
}
const START = { one: 'NVDA', two: 'NVDA AMD', three: 'NVDA AMD TSLA' }
const SYMS = ['SPY', 'QQQ']
const PLANS = {
  add: () => [{ action: 'widget.addCharts', target: 'workspace', args: { symbols: SYMS, timeframe: null, chart_type: null, exact: null } }],
  grid: () => [{ action: 'chartGrid.set', target: 'board', args: { symbols: SYMS, timeframe: null, layout: null, new_charts: null, watchlist: null, replace: null } }],
  gridSPY: () => [{ action: 'chartGrid.set', target: 'board', args: { symbols: ['SPY'], timeframe: null, layout: null, new_charts: null, watchlist: null, replace: null } }],
  gridNVDASPY: () => [{ action: 'chartGrid.set', target: 'board', args: { symbols: ['NVDA', 'SPY'], timeframe: null, layout: null, new_charts: null, watchlist: null, replace: null } }],
}
const chartsOf = (b) => b.state.widgets.filter(w => w.type === 'chart').map(w => b.host.charts.read(w.id).symbol).join(' ')

/** The whole path a model plan takes: screen → the replace-or-add question → plan → (card) → chart rail → commit. */
async function run(board, text, plan) {
  const b = BOARDS[board]()
  const r = screenChartGrid(PLANS[plan](), text, b.host)
  const ask = gridChoiceFor(r.ops, text, b.host)
  if (ask) return { outcome: 'ask', choices: ask.choices.map(c => c.ref), charts: chartsOf(b), b, ask }
  const env = await prepareOps(r.ops)
  const p = planOps(collectTargets(b.host, ['board', 'workspace', 'chart']), r.ops, env, CTX)
  if (!p.ok) return { outcome: 'not-planned', charts: chartsOf(b), b }
  const card = p.plans.some(x => x.confirm)
  const refusal = chartRailRefusal(p, { words: text, host: b.host, mode: card ? 'propose' : 'apply' })
  if (refusal) return { outcome: 'refused', refusal, charts: chartsOf(b), b }
  if (card) {
    const before = chartsOf(b)
    const approved = chartRailRefusal(p, { words: text, host: b.host, mode: 'approved' })
    const c = approved ? { ok: false } : await commitPlan(b.host, p, { env })
    return { outcome: 'card', before, charts: chartsOf(b), committed: c.ok, ops: r.ops, b, commit: c, plan: p }
  }
  const c = await commitPlan(b.host, p, { env })
  return { outcome: c.ok ? 'applied' : 'not-applied', charts: chartsOf(b), b }
}

const REPLACE_WORDS = ['replace my charts with SPY and QQQ', 'replace these charts with SPY and QQQ', 'swap my charts for SPY and QQQ', 'change my charts to SPY and QQQ']
const GRID_OF_TWO = ['open SPY and QQQ as a 2 chart grid', 'open SPY and QQQ as a 2-chart grid', 'open SPY and QQQ in a 2 chart grid', 'show SPY and QQQ as a two-chart grid']
const MISMATCH = ['show SPY and QQQ as a 4 chart grid', 'open SPY and QQQ as a 4-chart grid', 'put SPY and QQQ in a 2x2', 'show SPY and QQQ as a three chart grid']
const MATRIX = (texts) => texts.flatMap(t => ['one', 'two', 'three'].flatMap(b => ['add', 'grid'].map(p => [b, t, p])))

describe('1. REPLACE words: the board\'s charts are replaced — never added beside', () => {
  it.each(MATRIX(REPLACE_WORDS))('[%s board] "%s" (%s plan)', async (board, text, plan) => {
    const r = await run(board, text, plan)
    if (board === 'three') {
      // fewer tickers than charts: the EXISTING approval-gated Replace — a card first, then exactly the named charts
      expect(r.outcome).toBe('card')
      expect(r.before).toBe(START.three)
      expect(r.ops).toEqual([expect.objectContaining({ action: 'chartGrid.set', args: expect.objectContaining({ symbols: SYMS, replace: 'charts', new_charts: null }) })])
      expect(r.committed).toBe(true)
      expect(r.charts).toBe('SPY QQQ')
    } else {
      expect(r.outcome).toBe('applied')
      expect(r.charts).toBe('SPY QQQ')
    }
  })
  it('the Replace card names what goes and that Undo brings it back; Undo restores the board exactly', async () => {
    const r = await run('three', 'replace my charts with SPY and QQQ', 'add')
    expect(r.outcome).toBe('card')
    const said = r.commit.lines.join(' ')
    expect(said).toMatch(/replacing your charts: removed the TSLA chart/)
    expect(said).toMatch(/Undo puts it back/)
    const snap = (b) => JSON.stringify(b.state.widgets.map(w => ({ id: w.id, x: w.x, y: w.y, w: w.w, h: w.h, sym: w.type === 'chart' ? b.host.charts.read(w.id).symbol : null })))
    const fresh = BOARDS.three()
    expect(r.commit.undo).toBeTruthy()
    expect((await undoEntry(r.b.host, r.commit.undo)).ok).toBe(true)
    expect(snap(r.b)).toBe(snap(fresh))
  })
})

describe('1b. the Replace card is the EXISTING one: what goes, what is kept, Undo', () => {
  const card = async (text) => {
    const b = BOARDS.three()
    const r = screenChartGrid(PLANS.add().map(o => ({ ...o, args: { ...o.args, symbols: text.match(/\b[A-Z]{2,5}\b/g) } })), text, b.host)
    const p = planOps(collectTargets(b.host, ['board', 'workspace', 'chart']), r.ops, await prepareOps(r.ops), CTX)
    return { p, lines: summarize(p.plans) }
  }
  it('shown BEFORE anything changes (a card: confirm), naming the chart that goes', async () => {
    const { p, lines } = await card('replace my charts with SPY and QQQ')
    expect(p.plans.some(x => x.confirm)).toBe(true)
    expect(lines).toEqual(['Set up two charts for SPY and QQQ side by side — replacing your charts: removed the TSLA chart (Daily) (Undo puts it back)'])
  })
  it('a ticker a chart already shows is KEPT, and the card says so', async () => {
    const { lines } = await card('replace my charts with NVDA and SPY')
    expect(lines.join(' ')).toMatch(/replacing your charts: removed the .*\(Undo puts it back\)\. Keeps: the NVDA chart, as it is$/)
  })
})

describe('2. a grid COUNT or SHAPE equal to the tickers is THAT grid: reused, or asked — never added beside silently', () => {
  it.each(MATRIX(GRID_OF_TWO))('[%s board] "%s" (%s plan)', async (board, text, plan) => {
    const r = await run(board, text, plan)
    if (board === 'three') {
      expect(r.outcome).toBe('ask')
      expect(r.choices.sort()).toEqual(['grid:add', 'grid:replace'])
      expect(r.charts).toBe(START.three)                               // nothing changed before the member picks
    } else {
      expect(r.outcome).toBe('applied')
      expect(r.charts).toBe('SPY QQQ')
    }
  })
})

describe('2b. the plan\'s own new_charts never outvotes the words (only the member\'s words say more)', () => {
  it('"SPY and QQQ on two charts" on three charts, planned as NEW charts → asked, nothing changed', async () => {
    const b = BOARDS.three()
    const planned = [{ action: 'chartGrid.set', target: 'board', args: { symbols: SYMS, timeframe: null, layout: 'grid', new_charts: true, watchlist: null, replace: null } }]
    const r = screenChartGrid(planned, 'SPY and QQQ on two charts', b.host)
    const ask = gridChoiceFor(r.ops, 'SPY and QQQ on two charts', b.host)
    expect(ask?.kind).toBe('ask')
    expect(ask.choices.map(c => c.ref).sort()).toEqual(['grid:add', 'grid:replace'])
    expect(chartsOf(b)).toBe(START.three)
  })
  it('…while "two NEW charts for SPY and QQQ" is the member\'s own add: not asked', () => {
    const b = BOARDS.three()
    const planned = [{ action: 'chartGrid.set', target: 'board', args: { symbols: SYMS, timeframe: null, layout: 'grid', new_charts: true, watchlist: null, replace: null } }]
    expect(gridChoiceFor(planned, 'open two new charts for SPY and QQQ', b.host)).toBeNull()
  })
})

describe('3. a count or shape that does NOT match the tickers is refused — never 2 charts applied, never added beside', () => {
  it.each(MATRIX(MISMATCH))('[%s board] "%s" (%s plan)', async (board, text, plan) => {
    const r = await run(board, text, plan)
    expect(['refused', 'ask']).toContain(r.outcome)
    expect(r.charts).toBe(START[board])
    if (r.outcome === 'refused') expect(r.refusal).toMatch(/-chart grid/)
  })
})

describe('the instant reader (multiChartPlan, no model) reads the same words the same way', () => {
  const instant = (board, text) => multiChartPlan(text, { host: BOARDS[board]().host })
  it.each(['replace my charts with SPY and QQQ', 'swap my charts for SPY and QQQ', 'change my charts to SPY and QQQ'])('"%s" on three charts: left to the model (pinned above), never new charts here', (text) => {
    const p = instant('three', text)
    expect(p == null || !/"new_charts":true|widget\.addCharts/.test(JSON.stringify(p))).toBe(true)
  })
  it.each(['open SPY and QQQ as a 2 chart grid', 'open SPY and QQQ in a 2 chart grid'])('"%s": on three charts ASKED; on one or two, that grid (reused)', (text) => {
    expect(instant('three', text)?.kind).toBe('ask')
    for (const b of ['one', 'two']) {
      const p = instant(b, text)
      expect(p?.kind).toBe('ops')
      expect(p.ops).toEqual([expect.objectContaining({ action: 'chartGrid.set', args: expect.objectContaining({ symbols: SYMS, new_charts: null, replace: null }) })])
    }
  })
  it('"open two new charts for SPY and QQQ" (new said) still adds beside', () => {
    const p = instant('three', 'open two new charts for SPY and QQQ')
    expect(p?.kind).toBe('ops')
    expect(JSON.stringify(p.ops)).not.toMatch(/"replace":"charts"/)
    expect(p.ops[0].action === 'widget.addCharts' || p.ops[0].args.new_charts === true).toBe(true)
  })
})

describe('controls: what the words do not change', () => {
  it.each([
    // no count, no shape, no replace word: an add stays an add (#3865 G4); "new" with a count adds beside
    ['one', 'open SPY and QQQ', 'add', 'applied', 'NVDA SPY QQQ'],
    ['three', 'open SPY and QQQ', 'add', 'applied', 'NVDA AMD TSLA SPY QQQ'],
    ['one', 'add SPY and QQQ', 'add', 'applied', 'NVDA SPY QQQ'],
    ['two', 'include SPY and QQQ too', 'add', 'applied', 'NVDA AMD SPY QQQ'],
    ['one', 'open two new charts for SPY and QQQ', 'add', 'applied', 'NVDA SPY QQQ'],
    ['two', 'open two new charts for SPY and QQQ', 'add', 'applied', 'NVDA AMD SPY QQQ'],
    // ADD NEVER REPLACES (hotfix 11-13): an add verb with a grid plan is refused, as on master
    ['one', 'add SPY and QQQ', 'grid', 'refused', 'NVDA'],
    // the GRID-REUSE ruling as before: "on two charts" names the grid
    ['one', 'SPY and QQQ on two charts', 'add', 'applied', 'SPY QQQ'],
    ['two', 'SPY and QQQ on two charts', 'grid', 'applied', 'SPY QQQ'],
  ])('[%s board] "%s" (%s plan) → %s, %s', async (board, text, plan, outcome, charts) => {
    const r = await run(board, text, plan)
    expect(r.outcome).toBe(outcome)
    expect(r.charts).toBe(charts)
  })
})

// ── AUDIT-2 NO-GO at 8b3832af4c ──
// A. "change / switch / turn my charts to …" is a replace ONLY when what follows is the TICKER list: a timeframe, scale or style
//    change is never a Replace card (approved, it would have removed every chart)
const SETTING_WORDS = [
  'switch my charts to the weekly, then open SPY and QQQ',
  'change my charts to weekly and show SPY and QQQ',
  'switch my charts to log scale and open SPY and QQQ',
  'change my charts to candles and show SPY and QQQ',
]
describe('A. a timeframe / scale / style change of "my charts" is never a Replace', () => {
  it.each(MATRIX(SETTING_WORDS))('[%s board] "%s" (%s plan) → never a Replace, no chart removed', async (board, text, plan) => {
    const r = await run(board, text, plan)
    const replaces = (r.ops || []).some(o => o?.args?.replace === 'charts') || (r.plan?.plans || []).some(p => p.kind === 'board' && p.confirm)
    expect(replaces).toBe(false)
    expect(r.outcome).not.toBe('card')
    // whatever happens, no chart is removed (a grid plan's re-symbol of the board is the pre-existing reading, as on master)
    expect(r.charts.split(' ').length).toBeGreaterThanOrEqual(START[board].split(' ').length)
  })
  it.each(['change my charts to weekly and show SPY and QQQ', 'change my charts to candles and show SPY and QQQ'])('[three board] "%s" (grid plan): the replace-or-add question, as for any grid of fewer tickers (no Replace taken from the words)', async (text) => {
    const r = await run('three', text, 'grid')
    expect(r.outcome).toBe('ask')
    expect(r.charts).toBe(START.three)
  })
  it('the screen alone: the replace reading is gone for every setting word (screenChartGrid on a grid plan never adds replace)', () => {
    for (const text of SETTING_WORDS) {
      const b = BOARDS.three()
      const r = screenChartGrid(PLANS.grid(), text, b.host)
      expect(r.ops.some(o => o?.args?.replace === 'charts')).toBe(false)
    }
  })
})

// B. a count naming a SUBSET of the board ("the two charts" on three) asks which charts (refused, nothing changed) — never a
//    Replace of the whole board, never the replace-all-or-add question
const SUBSET_WORDS = ['change the two charts to SPY and QQQ', 'replace my two charts with SPY and QQQ', 'replace both charts with SPY and QQQ']
describe('B. a count naming a subset of the board asks which — never the whole board', () => {
  it.each(SUBSET_WORDS.flatMap(t => ['add', 'grid'].map(p => [t, p])))('[three board] "%s" (%s plan) → refused (which charts?), board unchanged', async (text, plan) => {
    const r = await run('three', text, plan)
    expect(r.outcome).toBe('refused')
    expect(r.refusal).toMatch(/you named 2 of your 3 charts but not which ones/)
    expect(r.charts).toBe(START.three)
  })
  it.each(SUBSET_WORDS.flatMap(t => ['add', 'grid'].map(p => [t, p])))('[two board] "%s" (%s plan) → the count is the whole board: applied as named', async (text, plan) => {
    const r = await run('two', text, plan)
    expect(r.outcome).toBe('applied')
    expect(r.charts).toBe('SPY QQQ')
  })
  // a subset said with no replace word ("on my two charts"): the stated count equals the tickers, so before this it was the
  // replace-ALL-or-add question — both choices act on the whole board
  const SUBSET_PLAIN = ['put SPY and QQQ on my two charts', 'SPY and QQQ on the two charts', 'show SPY and QQQ on both charts']
  it.each(SUBSET_PLAIN)('[three board] "%s" (grid plan): never the replace-all-or-add question; refused (which charts?)', async (text) => {
    expect(gridChoiceFor(PLANS.grid(), text, BOARDS.three().host)).toBeNull()
    const r = await run('three', text, 'grid')
    expect(r.outcome).toBe('refused')
    // ("both charts" with no replace word meets the rail's MULTI rule first — refused all the same, nothing changed)
    expect(r.refusal).toMatch(/you named 2 of your 3 charts but not which ones|would have changed 2 of your charts at once/)
    expect(r.charts).toBe(START.three)
  })
  it.each([...SUBSET_WORDS, ...SUBSET_PLAIN])('the instant reader on three charts: "%s" → nothing read (no ops, no question)', (text) => {
    expect(multiChartPlan(text, { host: BOARDS.three().host }) ?? null).toBeNull()
  })
  it('the subset is never the replace-or-add question (both of whose choices act on the whole board)', () => {
    const b = BOARDS.three()
    const planned = [{ action: 'chartGrid.set', target: 'board', args: { symbols: SYMS, timeframe: null, layout: null, new_charts: null, watchlist: null, replace: null } }]
    expect(gridChoiceFor(planned, 'change the two charts to SPY and QQQ', b.host)).toBeNull()
  })
})

// C. AUDIT-2 NO-GO at d28a52225d (pre-existing on master): with a GRID plan, other words that only change the charts' settings
//    read as the rail's REPLACE, so an add / open of the tickers silently re-symbolled the board ("switch my charts to the weekly,
//    then open SPY and QQQ" on three: NVDA AMD → SPY QQQ, TSLA kept). ADD NEVER REPLACES: asked — add beside, or replace (card)
const ADD_WITH_SETTINGS = ['switch my charts to the weekly, then open SPY and QQQ', 'change my charts to dark mode and add SPY and QQQ', 'change my charts to D, then open SPY and QQQ']
describe('C. an add / open of the tickers beside a settings change is never a silent re-symbol', () => {
  it.each(ADD_WITH_SETTINGS.flatMap(t => ['one', 'two', 'three'].map(b => [b, t])))('[%s board] "%s" (grid plan) → asked (add beside, or replace), nothing changed', async (board, text) => {
    const r = await run(board, text, 'grid')
    expect(r.outcome).toBe('ask')
    expect(r.choices.slice().sort()).toEqual(['grid:add', 'grid:replace'])
    expect(r.charts).toBe(START[board])
  })
  it.each(['one', 'two', 'three'])('[%s board] picking "add" puts SPY and QQQ beside the charts, every chart kept', async (board) => {
    const text = ADD_WITH_SETTINGS[0]
    const r = await run(board, text, 'grid')
    const ops = r.ask.options.add
    const p = planOps(collectTargets(r.b.host, ['board', 'workspace', 'chart']), ops, await prepareOps(ops), CTX)
    expect(p.ok).toBe(true)
    expect(p.plans.some(x => x.confirm)).toBe(false)
    expect((await commitPlan(r.b.host, p, { env: await prepareOps(ops) })).ok).toBe(true)
    expect(chartsOf(r.b)).toBe(`${START[board]} SPY QQQ`)
  })
  // control: the rail's REPLACE words WITHOUT an add / open verb are the member's own re-symbol, never asked here
  it('[two board] "change the left chart to SPY and the right one to QQQ" (grid plan) → applied as named, no question', async () => {
    const r = await run('two', 'change the left chart to SPY and the right one to QQQ', 'grid')
    expect(r.outcome).toBe('applied')
    expect(r.charts).toBe('SPY QQQ')
  })
  it.each(ADD_WITH_SETTINGS)('"%s" (add plan) on three charts: adds beside (the plan is already the add)', async (text) => {
    const r = await run('three', text, 'add')
    expect(r.outcome).toBe('applied')
    expect(r.charts).toBe(`${START.three} SPY QQQ`)
  })
})

// D. AUDIT-2 (12-04, pre-existing on master): the same ruling with NO settings words — a grid plan for an add / open of the
//    tickers, no grid count or shape said, never re-symbols a chart silently on any board: "open" is ASKED (add beside, or
//    replace); an explicit "add" (no replace words) stays the rail's ADDITIVE refusal (census agentAddNeverReplaces) — never silent
const ADD_OPEN = [['open SPY and QQQ', 'grid', 'SPY QQQ'], ['open SPY', 'gridSPY', 'SPY']]
describe('D. an add / open of the tickers with a grid plan never re-symbols silently (any board)', () => {
  it.each([
    ...['one', 'two', 'three'].map(b => [b, 'add SPY and QQQ', 'grid']),
    ...['one', 'two', 'three'].map(b => [b, 'add SPY', 'gridSPY']),
  ])('[%s board] "%s" (%s plan) → refused by the rail (you asked for more charts), nothing changed', async (board, text, plan) => {
    const r = await run(board, text, plan)
    expect(r.outcome).toBe('refused')
    expect(r.refusal).toMatch(/you asked for more charts/)
    expect(r.charts).toBe(START[board])
  })
  it.each(ADD_OPEN.flatMap(([t, p, s]) => ['one', 'two', 'three'].map(b => [b, t, p, s])))('[%s board] "%s" (%s plan) → asked (add beside, or replace), nothing changed', async (board, text, plan) => {
    const r = await run(board, text, plan)
    expect(r.outcome).toBe('ask')
    expect(r.choices.slice().sort()).toEqual(['grid:add', 'grid:replace'])
    expect(r.charts).toBe(START[board])
  })
  it.each(ADD_OPEN.flatMap(([t, p, s]) => ['one', 'two', 'three'].map(b => [b, t, p, s])))('[%s board] "%s" (%s plan): picking "add" puts %s beside, every chart kept', async (board, text, plan, added) => {
    const r = await run(board, text, plan)
    const ops = r.ask.options.add
    const env = await prepareOps(ops)
    const p = planOps(collectTargets(r.b.host, ['board', 'workspace', 'chart']), ops, env, CTX)
    expect(p.ok).toBe(true)
    expect((await commitPlan(r.b.host, p, { env })).ok).toBe(true)
    expect(chartsOf(r.b)).toBe(`${START[board]} ${added}`)
  })
  it('[two board] "open NVDA and SPY" (grid plan): the AMD chart shows neither ticker, so the grid would re-symbol it → asked, nothing changed', async () => {
    const r = await run('two', 'open NVDA and SPY', 'gridNVDASPY')
    expect(r.outcome).toBe('ask')
    expect(r.charts).toBe(START.two)
  })
  it('control: a grid that re-symbols NO chart (every chart already shows a named ticker) is not asked — "open NVDA and SPY" on the NVDA chart', async () => {
    const r = await run('one', 'open NVDA and SPY', 'gridNVDASPY')
    expect(r.outcome).not.toBe('ask')
    expect(r.charts.split(' ')).toContain('NVDA')
  })
})

describe('AUDIT-2 controls', () => {
  it('"replace my charts with SPY and QQQ" on three charts is still the Replace card', async () => {
    const r = await run('three', 'replace my charts with SPY and QQQ', 'add')
    expect(r.outcome).toBe('card')
    expect(r.charts).toBe('SPY QQQ')
  })
  it('"change my charts to SPY and QQQ" (the ticker list) on three charts is still the Replace card', async () => {
    const r = await run('three', 'change my charts to SPY and QQQ', 'add')
    expect(r.outcome).toBe('card')
  })
  it.each(['one', 'two', 'three'])('[%s board] "turn all my charts dark and open SPY and QQQ" (add plan) adds beside', async (board) => {
    const r = await run(board, 'turn all my charts dark and open SPY and QQQ', 'add')
    expect(r.outcome).toBe('applied')
    expect(r.charts).toBe(`${START[board]} SPY QQQ`)
  })
})
