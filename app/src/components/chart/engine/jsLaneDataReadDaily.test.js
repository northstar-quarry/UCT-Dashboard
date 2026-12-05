// ⭐⭐ (2026-12-04, capability matrix A1936 / A2679) E1 IN THE JAVASCRIPT LANE: `bar.data(id)` BELOW A DAY IS THE FORMULA
// LANE'S DAILY READ, `tf(sym(<id>, close), 'D')`, the last FINISHED day on each bar.
//
// The value oracle found JavaScript indicators reading a UCT daily series ("Nasdaq Record High Percent", "US
// Momentum") on 60 minute charts drawing NOTHING: `bar.data(id)` was `sym(id, close)` at the chart's minutes, the chart
// asked `/api/bars/<id>?tf=60`, the server answered daily rows and the exact time join matched none (coverage 0/1982).
// A formula reading the same series is wrapped in a daily read by the door (E1); the JavaScript lane had no such rule.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane, dataReadDefinition } from './scriptColumns'
import { scriptDataReadsOf } from './otherSymbols'
import { dailyReadSupplyFor, dailyReadNeeds, dailyDataTree } from './dailyReadSupply.js'
import { frameKey } from './mtfProjection.js'
import { SOURCE_STATUS } from './secondaryBars.js'
import { DAILY_READ_NO_DAILY_BARS } from './ast/interpret'
import { storeTickerOf } from './otherSymbols'
import './jsLane/install.js'

const close = { type: 'series', name: 'close' }
const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))
const VIX = 'CBOE:VIX'

// THREE SESSIONS of four 5 minute bars (09:30..09:45 New York), Monday 12 to Wednesday 14 January 2026
const CHART = []
for (const d of ['2026-01-12', '2026-01-13', '2026-01-14']) {
  for (let k = 0; k < 4; k += 1) {
    CHART.push({ t: Date.parse(`${d}T14:30:00Z`) / 1000 + k * 300, o: 200, h: 201, l: 199, c: 200 + CHART.length, v: 1000 })
  }
}
const FRAME_DAYS = ['2026-01-07', '2026-01-08', '2026-01-09', '2026-01-12', '2026-01-13', '2026-01-14']
const dailyOf = (base) => FRAME_DAYS.map((t, j) => ({ t, o: base + j, h: base + j + 1, l: base + j - 1, c: base + j, v: 1 }))
const entry = (bars) => ({ status: SOURCE_STATUS.AVAILABLE, bars, newestBarIsForming: true })
const FRAMES = new Map([[frameKey('D', 'AAPL'), entry(dailyOf(100))], [frameKey('D', VIX), entry(dailyOf(20))]])
const each = (a, b, c) => [a, a, a, a, b, b, b, b, c, c, c, c]

const dataScript = (id) => ({ id: 'u_jse1', name: 'js', version: 1,
  compute: { kind: 'script', fn: 'script:u_jse1', rev: 1, data: [id],
    source: `indicator({ data: ['${id}'], outputs: { r: {} }, compute(bar) { return { r: bar.data('${id}') } } })` },
  outputs: [{ key: 'r', type: 'line' }] })
const formula = (tree) => ({ schemaVersion: 1, id: 'u_fe1', version: 1, compute: { kind: 'ast', fn: 'f:u_fe1', rev: 1, ast: tree },
  meta: { name: 'f', formulaDataReads: [] }, placement: { target: 'pane', pane: { height: 0.15 } }, inputs: [],
  plots: [{ key: 'v', label: 'f', style: 'line', role: 'primary' }] })
const ctx5 = (def, extra = {}) => {
  const daily = dailyReadSupplyFor(def, FRAMES, 'AAPL', '5', {})
  return { tf: '5', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null,
    // VIX's own bars entry, as a chart below a day holds it (its fetch answers daily rows): a bars-venue read is fetched
    // like any symbol, and a missing entry is a wait
    secondary: new Map([[storeTickerOf(VIX), entry(dailyOf(20))]]), ...(daily && daily.frame ? { dailyFrame: daily.frame, frames: { D: daily.frame } } : {}), ...extra }
}

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

describe('bar.data(id) below a day: the last finished day, as a formula reads it', () => {
  const d = dataScript(VIX)

  it('the precondition: VIX is a declared data read of the script', () => {
    expect(scriptDataReadsOf(d)).toEqual([VIX])
  })

  it('⭐ its daily bars are asked for, as a formula\'s daily read asks for them', () => {
    expect(dailyReadNeeds(d, 'AAPL', {})).toEqual(['AAPL', VIX])
    expect(dailyReadNeeds(formula(dailyDataTree(VIX)), 'AAPL', {})).toEqual(['AAPL', VIX])
  })

  it('⭐ the read is the formula lane\'s daily read below a day, and the plain read on a daily chart', () => {
    expect(dataReadDefinition(d, VIX, true).compute.ast).toEqual({ type: 'tf', value: 'D', args: [{ type: 'sym', value: VIX, args: [close] }] })
    expect(dataReadDefinition(d, VIX).compute.ast).toEqual({ type: 'sym', value: VIX, args: [close] })
  })

  it('⭐⭐ THE CASE: each intraday bar shows the PRIOR finished session, equal to the formula column bar by bar', () => {
    const cols = computeFor(d, CHART, {}, ctx5(d))
    expect(columnErrors(cols)).toEqual({})
    expect(vals(cols.r)).toEqual(each(22, 23, 24))                     // never Wednesday's own 25, never a blank column
    const f = formula(dailyDataTree(VIX))
    expect(vals(cols.r)).toEqual(vals(computeFor(f, CHART, {}, ctx5(f)).v))
  })

  it('⛔ no daily bars handed: refused by name, never run on a column of blanks', () => {
    const cols = computeFor(d, CHART, {}, { ...ctx5(d), dailyFrame: undefined, frames: undefined })
    expect(columnErrors(cols).r).toMatchObject({ guard: DAILY_READ_NO_DAILY_BARS })
  })
})
