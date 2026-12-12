// @vitest-environment node
// app/src/components/chart/pineExport/__tests__/pineExportRoundTrip.test.js
//
// ─── ⭐⭐ G13 PROOF: EVERY EXPORTED FIXTURE, RUN THROUGH UCT'S OWN PINE ENGINE, EQUALS THE FORMULA ──────
//
// For each fixture (the house set where it translates, and formulas that exercise every row of the
// translator table) the exported Pine script is handed to UCT's Pine door (`memberPaneDefinition`) on
// BOTH of its lanes (the per-bar runtime VM, forced, and the door's own choice, which is the host lane
// for most scripts), computed headless over UCT's reference series, and compared with the formula's own
// `computeHeadless` output bar by bar (both unknown, or within `CHECK_EPSILON`). This is the export's
// own evidence against UCT's Pine engine. It is NOT a TradingView capture and claims nothing about one.
import { describe, it, expect, vi, beforeAll } from 'vitest'
import { exportPine, CALL_TABLE } from '../pineExport'
import { checkPineExport, compareOutputs, checkedFormulaDefinition } from '../pineExportCheck'
import { computeHeadless } from '../../engine/headlessCompute'
import { referenceBars, referenceOptions } from '../../engine/referenceSeries'
import { memberPaneDefinition, __forceRuntimeLaneForTests } from '../../builder/memberPane/memberPaneDefinition'
import { __permitRuntimePaneForTests } from '../../engine/runtimePaneGate'
import { __allowEveryRuntimeScriptForTests } from '../../engine/runtimeKill'
import { parseFormula } from '../../engine/ast/parse'
import HOUSE from '../../house/houseIndicators.json'

vi.setConfig({ testTimeout: 600000 })

const stored = (d) => JSON.parse(JSON.stringify(d))

/** UCT's Pine door on one lane: `runtime` forces the per-bar VM, `door` lets the door choose. */
function doorOn(lane) {
  return (args) => {
    __permitRuntimePaneForTests()
    __allowEveryRuntimeScriptForTests()
    vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
    __forceRuntimeLaneForTests(lane === 'runtime')
    try { return memberPaneDefinition(args) } finally { __forceRuntimeLaneForTests(false); vi.unstubAllEnvs() }
  }
}
const LANES = ['runtime', 'door']

/** A formula definition from formula sources: `[[key, source, plotFields?], ...]`. */
function formulaDef(id, outputs, extra = {}) {
  const trees = {}
  const plots = []
  for (const [key, src, fields] of outputs) {
    const r = parseFormula(src)
    if (!r.ok) throw new Error(`${id}/${key}: ${r.error}`)
    trees[key] = r.ast
    plots.push({ key, label: key, style: 'line', color: '#2962FF', ...(fields || {}) })
  }
  const first = trees[outputs[0][0]]
  return stored({
    schemaVersion: 1, id, version: 1,
    compute: outputs.length === 1 ? { kind: 'ast', ast: first } : { kind: 'ast', ast: first, trees },
    meta: { name: id, ...(extra.meta || {}) },
    placement: extra.placement || { target: 'pane' },
    inputs: extra.inputs || [],
    plots: [...plots, ...(extra.plots || [])],
    ...(extra.paints ? { paints: extra.paints } : {}),
  })
}

// ─── the synthetic fixtures: together they reach every CALL_TABLE row ────────────────────────────
const SYNTH = [
  formulaDef('averages', [['s', 'sma(close, 20)'], ['e', 'ema(close, 21)'], ['r', 'rma(close, 14)'], ['w', 'wma(close, 10)'], ['h', 'hma(close, 20)']]),
  formulaDef('windows', [['hi', 'highest(high, 20)'], ['lo', 'lowest(low, 20)'], ['su', 'sum(volume, 10)'], ['sd', 'stdev(close, 20)'],
    ['dv', 'dev(close, 20)'], ['md', 'median(close, 20)'], ['ch', 'change(close)']]),
  formulaDef('bars_back', [['hb', 'highestbars(high, 20)'], ['lb', 'lowestbars(low, 50)'], ['ri', 'rising(close, 3)'], ['fa', 'falling(close, 3)']]),
  formulaDef('bounded_state', [['bs', 'barssince(close > open * 1.03, 20)'], ['vw', 'valuewhen(close > open * 1.03, low, 20)'],
    ['xo', 'crossOver(close, sma(close, 10))'], ['xu', 'crossUnder(close, sma(close, 10))'], ['xa', 'crossAny(close, sma(close, 10))']]),
  formulaDef('math', [['ab', 'abs(close - open)'], ['mn', 'min(open, close)'], ['mx', 'max(open, close)'], ['sg', 'sign(close - open)'],
    ['ro', 'round(close / 7)'], ['fl', 'floor(close / 7)'], ['ce', 'ceil(close / 7)'], ['sq', 'sqrt(close - open)'],
    ['ln', 'ln(close - 60)'], ['lg', 'log10(close)'], ['si', 'sin(close)'], ['co', 'cos(close)'], ['ta', 'tan(close / 100)'],
    ['at', 'atan(close)'], ['ac', 'acos((close - open) / (high - low))'], ['as', 'asin((close - open) / (high - low))']]),
  formulaDef('unknowns', [['na', 'na(close[1])'], ['nz', 'nz(close[1], 0)'], ['hole', 'close > close[1] ? close : 0 / 0'],
    ['emaHole', 'ema(close > close[1] ? close : 0 / 0, 5)'], ['smaHole', 'sma(close > close[1] ? close : 0 / 0, 5)'],
    ['hiHole', 'highest(close > close[1] ? close : 0 / 0, 5)'], ['loHole', 'lowest(close > close[1] ? close : 0 / 0, 5)'],
    ['rmaHole', 'rma(close > close[1] ? close : 0 / 0, 5)'], ['wmaHole', 'wma(close > close[1] ? close : 0 / 0, 5)'],
    ['sumHole', 'sum(close > close[1] ? close : 0 / 0, 5)'],
    ['sdHole', 'stdev(close > close[1] ? close : 0 / 0, 5)'], ['devHole', 'dev(close > close[1] ? close : 0 / 0, 5)'],
    ['medHole', 'median(close > close[1] ? close : 0 / 0, 5)'], ['chHole', 'change(close > close[1] ? close : 0 / 0)'],
    ['xoHole', 'crossOver(close > close[1] ? close : 0 / 0, sma(close, 5))'], ['absHole', 'abs(close > close[1] ? close - open : 0 / 0)'],
    ['maxHole', 'max(close > close[1] ? close : 0 / 0, open)'], ['roHole', 'round(close > close[1] ? close : 0 / 0)'],
    ['flHole', 'floor(close > close[1] ? close : 0 / 0)'], ['sgHole', 'sign(close > close[1] ? close - open : 0 / 0)'],['logic', '(close > close[1] ? 1 : 0 / 0) && open < close'],
    ['notU', '!(close > close[1] ? 1 : 0 / 0)'], ['orU', '(close > close[1] ? 1 : 0 / 0) || open < close'],
    ['selU', '(close > close[1] ? 1 : 0 / 0) ? high : low'], ['bsHole', 'barssince((close > close[1] ? 1 : 0 / 0) && close > open, 10)'],
    ['vwHole', 'valuewhen((close > close[1] ? 1 : 0 / 0) && close > open, low, 10)']]),
  formulaDef('wilder', [['atr', 'atr(high, low, close, 14)'], ['atrP', 'atrPine(high, low, close, 14)'], ['rsi', 'rsi(close, 14)'],
    ['cci', 'cci(high, low, close, 20)'], ['wr', 'williamsR(high, low, close, 14)'], ['st', 'stochPine(high, low, close, 14)'],
    ['macd', 'macd(close, 12, 26)']]),
  formulaDef('compare_all', [['gt', 'close > open'], ['lt', 'close < open'], ['ge', 'close >= close[1]'], ['le', 'close <= close[1]'],
    ['eq', 'round(close) == round(close[1])'], ['ne', 'round(close) != round(close[1])'], ['neg', '-(close - open)'],
    ['ar', '(close * 2 - open / 3 + 1) * 0.5']]),
  formulaDef('compare_semantics2', [['gt', 'close > close[1]'], ['eq', 'round(close) == round(close[1])'], ['ne', 'close != close[2]'],
    ['and', 'close > close[1] && volume > volume[1]']], { meta: { semantics: 2 } }),
  formulaDef('weekly', [['w', `tf(sma(close, 10), 'W')`], ['m', `tf(close, 'M')`], ['d', `(close - tf(sma(close, 10), 'W')) / tf(sma(close, 10), 'W') * 100`]]),
  formulaDef('settings', [['avg', 'sma(close, 50) * 1.02'], ['band', 'sma(close, 50) * 1.02 + stdev(close, 50) * 2'], ['back', 'close - close[5]']],
    { placement: { target: 'price' } }),
  formulaDef('markers_and_paints', [['sig', 'close > highest(high, 20)[1] && volume > sma(volume, 50)',
    { style: 'markers', marker: { shape: 'arrowUp', position: 'belowBar', text: 'BO', size: 1 } }],
  ['state', 'close > ema(close, 21) ? 0 : 1', { hidden: true }],
  ['line', 'ema(close, 21)', { colorMode: 'column:state', colorPalette: ['#089981', '#F23645'] }]],
  { placement: { target: 'price' }, paints: [{ kind: 'bgcolor', title: 'Above', colorMode: 'column:state', colorUp: '#FFEB3B', colorDown: 'transparent', opacity: 0.2 }] }),
]

const HOUSE_DEFS = HOUSE.indicators.map((h) => ({ slug: h.slug, def: stored(h.definition) }))

/** The house set: the slugs that export whole, and the node each other one is refused on (pinned). */
const HOUSE_EXPORTED = ['distribution_day_count', 'atr_extension', 'percent_distance_from_10_week_ma', 'volume_with_50_average',
  'tight_weekly_closes', 'gap_up_on_volume', 'inside_outside_bars', 'flat_base', 'up_down_volume_ratio_50', 'follow_through_day',
  'ema_10_21_trend']
const HOUSE_REFUSED = {
  relative_strength_vs_spy: '`SPY`',
  rs_new_high_vs_spy: '`SPY`',
  average_daily_range: 'the drawing program (labels, tables, lines)',
  previous_week_high_low: 'the drawing program (labels, tables, lines)',
  trailing_stop_21_ema: '`accum`',
  highest_volume_day_52_weeks: 'the marker\'s value label',
  avwap_highest_volume_60: '`cum`',
  swing_anchored_vwaps: '`pivothigh`',
  // ⭐ (2026-11-30) starter L20's table, and starter L14, a JavaScript document (no Pine form at all)
  eps_sales_growth_4q: 'the drawing program (labels, tables, lines)',
  flat_base_box: 'the indicator',
}
/** The house indicators a PARTIAL export draws (each left-out part listed in its header). */
const HOUSE_PARTIAL = ['previous_week_high_low', 'highest_volume_day_52_weeks']

let BARS
let OPTS
beforeAll(() => { BARS = referenceBars(); OPTS = referenceOptions() })

const RESULTS = []
function expectEqual(name, def, lane, partial = false) {
  const c = checkPineExport(def, { bars: BARS, opts: OPTS, door: doorOn(lane), partial })
  expect(c.reason, `${name} on the ${lane} lane`).toBeUndefined()
  expect(c.ok).toBe(true)
  expect(c.compared.bars).toBe(BARS.length)
  RESULTS.push(`${name.padEnd(34)} ${lane.padEnd(8)} ${String(c.compared.outputs).padStart(2)} outputs x ${c.compared.bars} bars, max |diff| ${c.maxDiff} (${c.lane} lane)`)
}

/** Every call a definition's trees make. */
function callsIn(def) {
  const out = new Set()
  const walk = (n) => {
    if (!n || typeof n !== 'object') return
    if (n.type === 'call') out.add(n.name)
    for (const a of n.args || []) walk(a)
  }
  const c = def.compute || {}
  walk(c.ast)
  for (const t of Object.values(c.trees || {})) walk(t)
  return out
}
const houseDef = (slug) => HOUSE_DEFS.find((h) => h.slug === slug).def

describe('G13 round trip: the export, run through UCT\'s Pine engine, equals the formula bar by bar', () => {
  it('the house set: which export whole, and the named node each other one is refused on', () => {
    expect(HOUSE_DEFS.filter(({ def }) => exportPine(def).ok).map((h) => h.slug)).toEqual(HOUSE_EXPORTED)
    for (const [slug, node] of Object.entries(HOUSE_REFUSED)) {
      const r = exportPine(houseDef(slug))
      expect(r.ok, slug).toBe(false)
      expect(r.refusals.map((x) => x.node), slug).toContain(node)
    }
    expect(HOUSE_EXPORTED.length + Object.keys(HOUSE_REFUSED).length).toBe(HOUSE_DEFS.length)
  })
  for (const slug of HOUSE_EXPORTED) {
    for (const lane of LANES) it(`house ${slug} (${lane} lane)`, () => expectEqual(slug, houseDef(slug), lane))
  }
  for (const slug of HOUSE_PARTIAL) {
    for (const lane of LANES) it(`house ${slug}, partial (${lane} lane)`, () => expectEqual(`${slug} (partial)`, houseDef(slug), lane, true))
  }
  for (const def of SYNTH) {
    for (const lane of LANES) it(`${def.id} (${lane} lane)`, () => expectEqual(def.id, def, lane))
  }

  it('every row of the call table is reached by a fixture that round-trips', () => {
    const reached = new Set()
    for (const def of [...SYNTH, ...HOUSE_EXPORTED.map(houseDef)]) for (const c of callsIn(def)) reached.add(c)
    for (const name of Object.keys(CALL_TABLE)) expect(reached.has(name), name).toBe(true)
  })

  it('at least twelve representative definitions round-trip', () => {
    expect(HOUSE_EXPORTED.length + HOUSE_PARTIAL.length + SYNTH.length).toBeGreaterThanOrEqual(12)
  })

  it('a changed setting: the Pine input moved to a new value equals the formula with that number changed', () => {
    const at = (n) => formulaDef('settings', [['avg', `sma(close, ${n}) * 1.02`], ['band', `sma(close, ${n}) * 1.02 + stdev(close, ${n}) * 2`],
      ['back', 'close - close[5]']], { placement: { target: 'price' } })
    const ex = exportPine(at(50), { check: true })
    expect(ex.ok).toBe(true)
    const titlesOf = (re) => ex.script.split('\n').filter((l) => re.test(l)).map((l) => l.match(/"([^"]+)"/)[1])
    // the two lengths holding 50 (the average's and the deviation's), and the multiple 1.02
    const lengths = titlesOf(/= input\.int\(50, /)
    const multiple = titlesOf(/= input\.float\(1\.02, /)
    expect(lengths).toHaveLength(2)
    expect(multiple).toHaveLength(1)
    const run = (lane, moves, want) => {
      const r = doorOn(lane)({ source: ex.script, id: 'u_setting', name: 'setting' })
      expect(r.ok, r.reason).toBe(true)
      const given = {}
      for (const [title, value] of moves) {
        const spec = (r.definition.inputs || []).find((i) => i.label === title || i.title === title)
        expect(spec, `the input titled ${title} on the ${lane} lane`).toBeTruthy()
        given[spec.key] = value
      }
      const cmp = compareOutputs(want.outputs, computeHeadless(r.definition, BARS, { ...OPTS, inputs: given }).outputs)
      expect(cmp.reason, lane).toBeUndefined()
      expect(cmp.ok).toBe(true)
    }
    const fig = (n, k) => formulaDef('settings', [['avg', `sma(close, ${n}) * ${k}`], ['band', `sma(close, ${n}) * ${k} + stdev(close, ${n}) * 2`],
      ['back', 'close - close[5]']], { placement: { target: 'price' } })
    const want = (d) => computeHeadless(checkedFormulaDefinition(d, ex.columns), BARS, OPTS)
    expect(at(50)).toEqual(fig(50, 1.02))
    // a multiple, on both lanes
    for (const lane of LANES) run(lane, [[multiple[0], 1.05]], want(fig(50, 1.05)))
    // the lengths, on the per-bar runtime (the host lane folds a length input into its tree at translation, so a moved
    // length is that lane's own settings form's business, not a value this rail can hand it)
    run('runtime', lengths.map((t) => [t, 30]), want(fig(30, 1.02)))
  })

  it('the rail can fail: a script wrong by one built-in is caught on both lanes', () => {
    const def = houseDef('atr_extension')
    const ex = exportPine(def, { check: true })
    const wrong = ex.script.replace('ta.rma(uct_true_range(high, low, close), ', 'ta.sma(uct_true_range(high, low, close), ')
    expect(wrong).not.toBe(ex.script)
    const want = computeHeadless(checkedFormulaDefinition(def, ex.columns), BARS, OPTS)
    for (const lane of LANES) {
      const r = doorOn(lane)({ source: wrong, id: 'u_wrong', name: 'wrong' })
      expect(r.ok).toBe(true)
      expect(compareOutputs(want.outputs, computeHeadless(r.definition, BARS, OPTS).outputs).ok).toBe(false)
    }
  })

  it('prints the measurement table', () => {
    console.log(['G13 round trip over UCT\'s reference series:', ...RESULTS].join('\n'))
    expect(RESULTS.length).toBe((HOUSE_EXPORTED.length + HOUSE_PARTIAL.length + SYNTH.length) * LANES.length)
  })
})
