// ⭐⭐ (2026-12-13) THE DAYS INSIDE A WEEKLY OR MONTHLY BAR: `bar.intrabars('D', src)`, Pine's request.security_lower_tf.
//
// ⚰️ set d multi_timeframe-D007 ("on my weekly chart, count how many of each week's daily bars closed up (0 to 5) and show it
// as columns with a 10 week average"), on 0de81b and ade5db2 alike: "a weekly bar has no daily bars inside it for a script to
// read, so open this on a daily chart". A script could read only HIGHER timeframes. Now it reads the days inside each bar:
//   * on a weekly chart, each bar's own week (a holiday week holds 4), on a monthly chart its month, on a daily the day;
//   * the chart fetches the symbol's daily bars for it and waits for them (`scriptIntrabarSupplyFor`); bars the store does
//     not hold read [] (never a wait without end);
//   * below a day it is refused by name; the key is the chart symbol's own only.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane, intrabarColumn, SCRIPT_INTRABARS_CHART } from './scriptColumns'
import { parseReadKey } from './jsLane/scriptReads.js'
import { scriptIntrabarNeeds, scriptIntrabarSupplyFor, dailyReadSupplyFor } from './dailyReadSupply.js'
import { frameKey } from './mtfProjection.js'
import { framesNeeded } from './useCalcFrames.js'
import { SOURCE_STATUS } from './secondaryBars.js'
import './jsLane/install.js'

const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))
const UPDAYS = `indicator({ name: 'Up days', pane: 'own', inputs: {}, data: [], symbols: [], timeframes: ['D'],
  outputs: { ups: { type: 'histogram', label: 'Up days' }, n: { type: 'line', label: 'Days' } },
  compute(bar) {
    const closes = bar.intrabars('D', 'close')
    let up = 0, before = bar.past('close', 1)
    for (const c of closes) { if (before !== null && c !== null && c > before) up++; before = c }
    return { ups: closes.length ? up : null, n: closes.length }
  },
})`
const script = (source) => ({ id: 'u_ib', name: 'js', version: 1,
  compute: { kind: 'script', fn: 'script:u_ib', rev: 1, source, timeframes: ['D'] }, outputs: [{ key: 'ups', type: 'histogram' }, { key: 'n', type: 'line' }] })

// three weeks: Mon 2025-12-01..Fri 12-05, Mon 12-08..Fri 12-12, then a holiday week (Thu 12-25 shut): 22, 23, 24, 26
const DAYS = ['2025-12-01', '2025-12-02', '2025-12-03', '2025-12-04', '2025-12-05', '2025-12-08', '2025-12-09', '2025-12-10',
  '2025-12-11', '2025-12-12', '2025-12-22', '2025-12-23', '2025-12-24', '2025-12-26']
const CLOSES = [101, 102, 101, 103, 104, 103, 102, 101, 100, 99, 100, 101, 102, 103]
const DAILY = DAYS.map((t, j) => ({ t, o: CLOSES[j] - 0.5, h: CLOSES[j] + 1, l: CLOSES[j] - 1, c: CLOSES[j], v: 1000 + j }))
const week = (from, to, close) => ({ t: DAYS[from], o: DAILY[from].o, h: 110, l: 90, c: close, v: 1 })
// the weekly bars, each dated its week's first session; a week with no days held (12-15) reads []
const WEEKS = [{ t: '2025-11-24', o: 99, h: 101, l: 98, c: 100, v: 1 }, week(0, 4, 104), week(5, 9, 99),
  { t: '2025-12-15', o: 99, h: 101, l: 98, c: 99, v: 1 }, week(10, 13, 103)]
const FRAMES = new Map([[frameKey('D', 'XOM'), { status: SOURCE_STATUS.AVAILABLE, bars: DAILY, newestBarIsForming: false }]])

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

const run = (def, bars, tf, extra = {}) => computeFor(def, bars, {}, { tf, sym: 'XOM', symbol: { ticker: 'XOM', exchange: 'NYSE' },
  newestBarIsForming: false, exchangeOf: () => null, ...extra })
async function settled(def, bars, tf, extra) {
  for (let i = 0; i < 200; i += 1) {
    const cols = run(def, bars, tf, extra)
    if ((cols && cols.ups) || columnErrors(cols || {}).ups) return cols
    await new Promise((r) => setTimeout(r, 10))
  }
  return run(def, bars, tf, extra)
}

describe("bar.intrabars('D'): the days inside each bar", () => {
  it('the key is the chart symbol\'s own, a field of the list, at D; anything else is no read', () => {
    expect(parseReadKey('|D|close[]')).toEqual({ base: '|D|close', sym: '', tf: 'D', field: 'close', back: 0, intrabars: true })
    expect(parseReadKey('|D|time[]').field).toBe('time')
    for (const k of ['SPY|D|close[]', '|W|close[]', '|D|hl2[]', '|D|close[]|1']) expect(parseReadKey(k), k).toBe(null)
  })

  it('a week holds its own days, a holiday week four, a week the store lacks none; a month its month; a day itself', () => {
    expect(intrabarColumn(WEEKS, DAILY, 'W', 'close')).toEqual([[], CLOSES.slice(0, 5), CLOSES.slice(5, 10), [], CLOSES.slice(10)])
    const months = [{ t: '2025-11-01', c: 1 }, { t: '2025-12-01', c: 1 }]
    expect(intrabarColumn(months, DAILY, 'M', 'volume')).toEqual([[], DAILY.map((b) => b.v)])
    expect(intrabarColumn(DAILY.slice(0, 2), null, 'D', 'close')).toEqual([[101], [102]])
    expect(intrabarColumn(WEEKS, DAILY, 'W', 'time')[1][0]).toBe(Date.parse('2025-12-01T00:00:00Z'))
    expect(intrabarColumn(WEEKS, DAILY, '60', 'close'), 'below a day: none').toBe(null)
  })

  it('⭐ on a weekly chart the script counts each week\'s up days from its days, and the holiday week from four', async () => {
    const def = script(UPDAYS)
    const supply = scriptIntrabarSupplyFor(def, FRAMES, 'XOM', 'W')
    const cols = await settled(def, WEEKS, 'W', { intrabarDays: supply.bars })
    expect(columnErrors(cols).ups).toBeUndefined()
    // week 1 from 100: 101 102 101 103 104 -> 4 up; week 2 from 104: all down -> 0; week 4 from 99: 4 up
    expect(vals(cols.ups)).toEqual([null, 4, 0, null, 4])
    expect(vals(cols.n)).toEqual([0, 5, 5, 0, 4])
  })

  it('the chart fetches the daily bars only for a script declaring D on a weekly or monthly chart, and waits for them', () => {
    const def = script(UPDAYS)
    expect(scriptIntrabarNeeds(def, 'xom', 'W')).toEqual(['XOM'])
    expect(scriptIntrabarNeeds(def, 'XOM', 'M')).toEqual(['XOM'])
    for (const tf of ['D', '60']) expect(scriptIntrabarNeeds(def, 'XOM', tf), tf).toEqual([])
    expect(scriptIntrabarNeeds({ compute: { kind: 'script', timeframes: ['W'] } }, 'XOM', 'W'), 'CONTROL: no D').toEqual([])
    expect(scriptIntrabarSupplyFor(def, new Map(), 'XOM', 'W')).toEqual({ pending: true })
    const loading = new Map([[frameKey('D', 'XOM'), { status: SOURCE_STATUS.LOADING, bars: [] }]])
    expect(scriptIntrabarSupplyFor(def, loading, 'XOM', 'W')).toEqual({ pending: true })
    const none = new Map([[frameKey('D', 'XOM'), { status: SOURCE_STATUS.NO_DATA, bars: [] }]])
    expect(scriptIntrabarSupplyFor(def, none, 'XOM', 'W').bars, 'not held: read as none, never a wait').toEqual([])
    expect(scriptIntrabarSupplyFor(def, FRAMES, 'XOM', 'W').bars).toBe(DAILY)
    // the chart's fetch plan holds the daily window on a weekly chart, and none on a daily one
    const insts = () => [{ instanceId: 'i1', defId: 'u_ib', inputs: {} }]
    expect(framesNeeded(insts(), () => def, 'XOM', 'W')).toEqual([{ frame: 'D', symbol: 'XOM' }])
    expect(framesNeeded(insts(), () => def, 'XOM', 'D')).toEqual([])
  })

  it('⛔ below a day it is refused by name', async () => {
    const t0 = Date.parse('2025-12-01T14:30:00Z') / 1000
    const bars = Array.from({ length: 5 }, (_, i) => ({ t: t0 + i * 3600, o: 1, h: 2, l: 0.5, c: 1 + i, v: 1 }))
    const def = script(UPDAYS)
    const daily = dailyReadSupplyFor(def, FRAMES, 'XOM', '60', {})
    const cols = await settled(def, bars, '60', { dailyFrame: daily.frame })
    expect(columnErrors(cols).ups.guard).toBe(SCRIPT_INTRABARS_CHART)
  })
})
