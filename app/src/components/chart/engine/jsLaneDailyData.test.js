// ⭐⭐ (2026-12-01) A JAVASCRIPT INDICATOR'S DAILY, INTRADAY AND UCT DATA READS, THROUGH THE FORMULA LANE.
//
//   * `bar.tf('D')` on a chart below a day is the formula lane's daily read (`tf(close, 'D')`; another symbol's is
//     `tf(sym('SPY', close), 'D')`), computed on the DAILY bars `dailyReadSupply.js` hands (it reads a script's declared
//     reads as its trees) and shown as the LAST FINISHED day, never today's forming one. No daily bars handed: refused by
//     name. On a daily chart: the formula lane's own refusal.
//   * `bar.tf('60')` on a 30 minute chart is the formula lane's `tf(close, '60')` (the last CLOSED bucket); on a chart
//     it is not above, the formula lane's own refusal.
//   * `bar.data(id)` is the formula lane's `sym(<id>, close)`: number for number the chart's formula column on the
//     committed parity fixture (`tests/fixtures/ast/unit8_server_families_parity.json`, which the server's script lane
//     is held to as well: tests/test_script_lane_dec1_reads.py); fetched as a formula's read is; a read this chart does
//     not serve refuses the run by the formula lane's own name; a read still gathering holds the run (never a hole).
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { computeFor, columnErrors } from './nativeRegistry'
import { validateDefinition } from './defSchema'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { symTickersOf, fetchableOtherSymbols, financialNeeded, storeTickerOf, scriptDataReadsOf } from './otherSymbols'
import { readTree, scriptReadTrees } from './jsLane/scriptReads.js'
import { dailyReadSupplyFor, dailyReadNeeds } from './dailyReadSupply.js'
import { frameKey } from './mtfProjection.js'
import { SOURCE_STATUS } from './secondaryBars.js'
import { FINANCIAL_KEY } from './pineFinancial'
import { EVENTS_KEY } from './pineEvents'
import { DAILY_READ_NO_DAILY_BARS } from './ast/interpret'
import './jsLane/install.js'

const UNIT8 = JSON.parse(fs.readFileSync(path.resolve(globalThis.process.cwd(), '..', 'tests/fixtures/ast/unit8_server_families_parity.json'), 'utf8'))
const close = { type: 'series', name: 'close' }
const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))
const script = (source, compute = {}, outputs = ['r']) => ({ id: 'u_jsdec1', name: 'js', version: 1,
  compute: { kind: 'script', fn: 'script:u_jsdec1', rev: 1, source, ...compute }, outputs: outputs.map((key) => ({ key, type: 'line' })) })
/** The formula lane's refusal of a tree on this chart: its column error, or the refusal its compute throws (the binder
 *  names a thrown refusal on the plot exactly as a column error). */
const refusalOf = (def, bars, c) => {
  try { const e = columnErrors(computeFor(def, bars, {}, c)).v; return e ? e.guard : null } catch (e) { return e && e.guard }
}
const formula = (tree, id = 'u_fdec1', extra = {}) => ({ schemaVersion: 1, id, version: 1,
  compute: { kind: 'ast', fn: `f:${id}`, rev: 1, ast: tree }, meta: { name: id, ...extra },
  placement: { target: 'pane', pane: { height: 0.15 } }, inputs: [], plots: [{ key: 'v', label: id, style: 'line', role: 'primary' }] })

// THREE SESSIONS of four 5 minute bars (09:30..09:45 New York, EST = UTC-5), as `ast/dailyRead.test.js` builds them
const DAYS = ['2026-01-12', '2026-01-13', '2026-01-14']
const FIVE = []
for (const d of DAYS) {
  for (let k = 0; k < 4; k += 1) {
    const c = 200 + FIVE.length
    FIVE.push({ t: Date.parse(`${d}T14:30:00Z`) / 1000 + k * 300, o: c, h: c + 1, l: c - 1, c, v: 1000 })
  }
}
const SPY5 = FIVE.map((b) => ({ ...b, o: b.o + 300, h: b.h + 300, l: b.l + 300, c: b.c + 300 }))
const FRAME_DAYS = ['2026-01-02', '2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09',
  '2026-01-12', '2026-01-13', '2026-01-14']
const dailyOf = (base) => FRAME_DAYS.map((t, j) => ({ t, o: base + j, h: base + j + 2, l: base + j - 2, c: base + j, v: 5000 }))
const each = (a, b, c) => [a, a, a, a, b, b, b, b, c, c, c, c]
const FRAMES = new Map([
  [frameKey('D', 'AAPL'), { status: SOURCE_STATUS.AVAILABLE, bars: dailyOf(100), newestBarIsForming: false }],
  [frameKey('D', 'SPY'), { status: SOURCE_STATUS.AVAILABLE, bars: dailyOf(500), newestBarIsForming: false }],
])
const ctx5 = (def, extra = {}) => {
  const daily = dailyReadSupplyFor(def, FRAMES, 'AAPL', '5', {})
  return { tf: '5', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null,
    secondary: new Map([['SPY', { status: 'available', bars: SPY5 }]]),
    ...(daily && daily.frame ? { dailyFrame: daily.frame } : {}), ...extra }
}

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

const DAILY = `indicator({ symbols: ['SPY'], timeframes: ['D'], outputs: { d: {}, s: {}, h: {} }, compute(bar) {
  return { d: bar.tf('D', 'close'), s: bar.symbol('SPY', 'close', 'D'), h: bar.tf('D', 'hl2') } } })`

describe('bar.tf(D): the last FINISHED day, the formula lane\'s daily read', () => {
  const d = script(DAILY, { symbols: ['SPY'], timeframes: ['D'] }, ['d', 's', 'h'])

  it('⭐ the daily bars a script needs are asked for as a formula\'s are (its reads ARE formula trees)', () => {
    expect(scriptReadTrees(d)).toContainEqual({ type: 'tf', value: 'D', args: [close] })
    expect(readTree('SPY', 'D', 'close')).toEqual({ type: 'tf', value: 'D', args: [{ type: 'sym', value: 'SPY', args: [close] }] })
    expect(dailyReadNeeds(d, 'AAPL', {})).toEqual(['AAPL', 'SPY'])
    // (2026-12-20) a script declaring only W needs its own symbol's daily bars too: a weekly read below a day is computed
    // on them (`jsLaneWeeksOnDays.test.js`), never on weeks resampled from the chart's bars. CONTROL: one with no
    // timeframe read needs none
    expect(dailyReadNeeds(script(DAILY, { timeframes: ['W'] }), 'AAPL', {})).toEqual(['AAPL'])
    expect(dailyReadNeeds(script(DAILY, { symbols: ['SPY'] }), 'AAPL', {})).toEqual([])
  })

  it('⭐⭐ each bar of a session shows the day BEFORE it, equal to the formula lane\'s tf(close, D), bar by bar', () => {
    const cols = computeFor(d, FIVE, {}, ctx5(d))
    expect(columnErrors(cols)).toEqual({})
    // the daily close of row j is 100 + j: Monday 12th's bars read Friday 9th (105), never Monday's own (106)
    expect(vals(cols.d)).toEqual(each(105, 106, 107))
    expect(vals(cols.s)).toEqual(each(505, 506, 507))
    expect(vals(cols.h)).toEqual(each(105, 106, 107))                       // (high + low) / 2 of that same day
    const f = formula({ type: 'tf', value: 'D', args: [close] })
    expect(vals(cols.d)).toEqual(vals(computeFor(f, FIVE, {}, ctx5(f)).v))
    const fs2 = formula(readTree('SPY', 'D', 'close'), 'u_fdec1s')
    expect(vals(cols.s)).toEqual(vals(computeFor(fs2, FIVE, {}, ctx5(fs2)).v))
  })

  it('⛔ no daily bars handed: refused by name, never run on a column of blanks', () => {
    const cols = computeFor(d, FIVE, {}, { ...ctx5(d), dailyFrame: undefined })
    expect(columnErrors(cols).d).toMatchObject({ guard: DAILY_READ_NO_DAILY_BARS })
  })

  // ⭐⭐ (2026-12-19, the owner's ATR% cloud) once refused ("'D' is not above 'D'"); now the chart's own timeframe is the
  // chart's own bars, as Pine's request.security at the chart's timeframe is (`scriptColumns.js::ownTimeframeRead`)
  it('⭐ on a daily chart: the chart\'s own days (the formula lane alone still refuses a bare daily read there)', () => {
    const bars = dailyOf(100)
    const c = { tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null,
      secondary: new Map([['SPY', { status: 'available', bars: dailyOf(500) }]]) }
    const cols = computeFor(script(DAILY, { symbols: ['SPY'], timeframes: ['D'] }, ['d', 's', 'h']), bars, {}, c)
    expect(columnErrors(cols)).toEqual({})
    expect(Array.from(cols.d)).toEqual(bars.map((b) => b.c))
    expect(Array.from(cols.h)).toEqual(bars.map((b) => (b.h + b.l) / 2))
    expect(refusalOf(formula({ type: 'tf', value: 'D', args: [close] }), bars, c)).toBe('interpret:timeframe')
  })
})

// TWO SESSIONS of thirteen 30 minute bars, 09:30..15:30 New York
const THIRTY = []
for (const d of ['2026-01-12', '2026-01-13']) {
  for (let k = 0; k < 13; k += 1) {
    const c = 50 + THIRTY.length
    THIRTY.push({ t: Date.parse(`${d}T14:30:00Z`) / 1000 + k * 1800, o: c - 0.5, h: c + 1, l: c - 1, c, v: 100 + k })
  }
}

describe('bar.tf(60): the last CLOSED bucket, the formula lane\'s intraday read', () => {
  const src = "indicator({ timeframes: ['60'], outputs: { r: {} }, compute(bar) { return { r: bar.tf('60', 'close') } } })"
  const c30 = { tf: '30', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null }

  it('⭐⭐ equals tf(close, 60) bar by bar on a 30 minute chart, and is not vacuous', () => {
    const cols = computeFor(script(src, { timeframes: ['60'] }), THIRTY, {}, c30)
    expect(columnErrors(cols)).toEqual({})
    const ref = computeFor(formula({ type: 'tf', value: '60', args: [close] }), THIRTY, {}, c30)
    expect(columnErrors(ref)).toEqual({})
    expect(vals(cols.r)).toEqual(vals(ref.v))
    expect(vals(cols.r).some((v) => v !== null)).toBe(true)
    expect(vals(cols.r).some((v) => v === null)).toBe(true)
    // the forming bucket is never shown: no bar reads its own close
    vals(cols.r).forEach((v, i) => { if (v !== null) expect(v).not.toBe(THIRTY[i].c) })
  })

  it('⛔ on a chart it is BELOW: the formula lane\'s own refusal, by its name', () => {
    const c120 = { ...c30, tf: '120' }
    const got = columnErrors(computeFor(script(src, { timeframes: ['60'] }), THIRTY, {}, c120)).r
    const ref = refusalOf(formula({ type: 'tf', value: '60', args: [close] }), THIRTY, c120)
    expect(ref).toBe('interpret:timeframe')
    expect(got).toMatchObject({ guard: ref })
    expect(got.message).toContain("'60' minutes is not above")
  })
  it('⭐ (2026-12-19) on a chart OF its own timeframe: the chart\'s own bars', () => {
    const c60 = { ...c30, tf: '60' }
    const cols = computeFor(script(src, { timeframes: ['60'] }), THIRTY, {}, c60)
    expect(columnErrors(cols)).toEqual({})
    expect(Array.from(cols.r)).toEqual(THIRTY.map((b) => b.c))
  })
})

describe("bar.tf('15') on a 5 minute chart (2026-12-13, set d multi_timeframe-D005: \"the 15-minute EMA\")", () => {
  // one regular session of 5 minute bars, 09:30 to 16:00 New York (14:30Z in December)
  const t0 = Date.parse('2025-12-02T14:30:00Z') / 1000
  const FIVE = Array.from({ length: 78 }, (_, i) => ({ t: t0 + i * 300, o: 100 + i, h: 101 + i, l: 99 + i, c: 100 + i + 0.5, v: 1000 }))
  const c5 = { tf: '5', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null }
  const src15 = "indicator({ timeframes: ['15'], outputs: { r: {} }, compute(bar) { return { r: bar.tf('15', 'close') } } })"
  it('⭐ is the last CLOSED 15 minute bucket, the formula lane\'s tf(close, 15), bar by bar', () => {
    const cols = computeFor(script(src15, { timeframes: ['15'] }), FIVE, {}, c5)
    expect(columnErrors(cols)).toEqual({})
    const ref = computeFor(formula({ type: 'tf', value: '15', args: [close] }), FIVE, {}, c5)
    expect(vals(cols.r)).toEqual(vals(ref.v))
    // 09:45 reads the 09:30 bucket's close (its last bar, 09:40); 09:30 to 09:40 read none (no bucket has closed)
    expect(vals(cols.r).slice(0, 4)).toEqual([null, null, null, FIVE[2].c])
  })
})

const ctxD = (c) => {
  const secondary = new Map()
  for (const [t, p] of Object.entries(c.bars || {})) secondary.set(storeTickerOf(t), { status: 'available', ...p })
  if (c.financial) secondary.set(FINANCIAL_KEY, { status: 'available', financial: c.financial, symbol: 'AAPL', rev: '1' })
  if (c.events) secondary.set(EVENTS_KEY, { status: 'available', events: c.events, symbol: 'AAPL', rev: '1' })
  return { tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, historyFromListing: false,
    exchangeOf: () => null, secondary }
}
const PLAIN = UNIT8.cases.filter((c) => c.tree.type === 'sym')
const dataScript = (id) => script(`indicator({ data: ['${id}'], outputs: { r: {} }, compute(bar) { return { r: bar.data('${id}') } } })`, { data: [id] })

describe('bar.data(id): the formula lane\'s sym(<id>, close)', () => {
  it('the fixture is not vacuous: a bars-venue read and a financial-door read, each drawn somewhere and withheld somewhere', () => {
    expect(PLAIN.map((c) => c.tree.value)).toEqual(expect.arrayContaining(['AAII:BULLS', 'US:ADR', 'EV-FIV-D0']))
    for (const c of PLAIN) expect(c.expect.some((v) => v === null) && c.expect.some((v) => v !== null)).toBe(true)
  })

  it.each(PLAIN.map((c) => [c.id, c]))('⭐⭐ %s: the chart\'s formula column, number for number', (_id, c) => {
    const d = dataScript(c.tree.value)
    const cols = computeFor(d, UNIT8.chart, {}, ctxD(c))
    expect(columnErrors(cols)).toEqual({})
    expect(vals(cols.r)).toEqual(c.expect)
  })

  it('⭐ it is listed and fetched as a formula\'s read is', () => {
    const d = script('x', { data: ['AAII:BULLS', 'EV-FIV-D0', 'MY:OWN_ENTRIES', 'NOT-A-READ'] })
    expect(scriptDataReadsOf(d)).toEqual(['AAII:BULLS', 'EV-FIV-D0', 'MY:OWN_ENTRIES'])
    expect(symTickersOf(d)).toEqual(expect.arrayContaining(['AAII:BULLS', 'EV-FIV-D0', 'MY:OWN_ENTRIES']))
    expect(fetchableOtherSymbols(d)).toEqual(expect.arrayContaining([storeTickerOf('AAII:BULLS')]))
    expect(financialNeeded(script('x', { data: ['EV-FIV-D0'] }))).toBe(true)
    // CONTROL: a script declaring none fetches none
    expect(financialNeeded(script('x', {}))).toBe(false)
    expect(symTickersOf(script('x', {}))).toEqual([])
  })

  it('the save gate accepts the vocabulary, another symbol\'s earnings and the member\'s own series, and nothing else', () => {
    const errs = (data) => (validateDefinition(script("indicator({ outputs: { r: {} }, compute(bar) { return { r: 1 } } })", { data })).errors || [])
      .filter((e) => e.startsWith('compute.data'))
    expect(errs(['UCTA50', 'EV-FRA-D0@NVDA', 'MY:OWN_ENTRIES', 'MY:OWN_AVG_R_VCP'])).toEqual([])
    expect(errs(['MY:SOMEONE_ELSE'])).not.toEqual([])
    expect(errs(['NOT-A-READ'])).not.toEqual([])
  })

  it('⛔ still gathering: the run waits (computing), never draws on a hole', () => {
    const c = PLAIN.find((x) => x.tree.value === 'AAII:BULLS')
    const cols = computeFor(dataScript('AAII:BULLS'), UNIT8.chart, {}, { ...ctxD(c), secondary: new Map() })
    expect(Object.keys(cols)).toEqual([])
    expect(columnErrors(cols)).toEqual({})
  })

  it('⛔ below a day with no daily bars handed: refused by name, as a script daily read is', () => {
    // a company's daily options reading on a chart below a day, with no daily bars handed
    // ⭐⭐ (2026-12-04, A1936 / A2679) below a day the read IS the formula lane's daily read (E1,
    // `jsLaneDataReadDaily.test.js`, `tf(sym(<id>, close), 'D')`), never the bare read: served from the daily bars, and
    // refused by the daily read's own name when none are handed, as a script's `bar.tf('D')` is
    const c = PLAIN.find((x) => x.tree.value === 'EV-FIV-D0')
    const c5 = { ...ctxD(c), tf: '5' }
    const own = script(`indicator({ timeframes: ['D'], outputs: { r: {} }, compute(bar) { return { r: bar.tf('D', 'close') } } })`, { timeframes: ['D'] })
    const ref = columnErrors(computeFor(own, FIVE, {}, c5)).r
    expect(ref && ref.guard).toBe(DAILY_READ_NO_DAILY_BARS)
    expect(columnErrors(computeFor(dataScript('EV-FIV-D0'), FIVE, {}, c5)).r).toMatchObject({ guard: ref.guard })
  })
})
