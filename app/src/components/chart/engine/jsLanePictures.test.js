// (2026-12-31) `bar.congress()`, `bar.segments()`, `bar.calls()`: lists as they stand now, on the newest bar of any chart, and the groups
// a chart asks the server for because an indicator on it reads them.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { computeFor, columnErrors, runtimeRunPendingOf } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { FINANCIAL_KEY } from './pineFinancial'
import { currentLevelsNeeded } from './otherSymbols'
import { clearFinancial, ensureFinancial, fetchFinancial, FINANCIAL_MAX_AGE_MS, LEVELS_MAX_AGE_MS } from './financialSupply'
import { pictureStamp } from './jsLane/pictures'
import './jsLane/install.js'

const DAY = 86400000
const iso = (ms) => new Date(ms).toISOString().slice(0, 10)
const LAST = Date.UTC(2026, 11, 18)                                          // a Friday
/** n bars of a timeframe ending at LAST: sessions, weeks (stamped on their Monday), or five-minute bars of the last day. */
function barsOf(tf, n = 60) {
  const row = (t) => ({ t, o: 100, h: 101, l: 99, c: 100, v: 1000 })
  if (tf === '5') return Array.from({ length: n }, (_, i) => row(Date.UTC(2026, 11, 18, 15, 0) + (i - n + 1) * 300000))
  if (tf === 'W') return Array.from({ length: n }, (_, i) => row(iso(LAST - 4 * DAY - (n - 1 - i) * 7 * DAY)))
  const out = []
  for (let t = LAST; out.length < n; t -= DAY) if (![0, 6].includes(new Date(t).getUTCDay())) out.unshift(row(iso(t)))
  return out
}
const trade = (side, traded, disclosed) => ({ member: 'A. Member', chamber: 'House', owner: 'Self', side, amount: '$1,001 - $15,000',
  low: 1001, high: 15000, asset: 'Stock', traded, disclosed, lag: 30 })
const CONGRESS = { asOf: Date.UTC(2026, 11, 18, 15) / 1000, missing: [],
  trades: [trade('buy', '2026-11-02', '2026-12-16'), trade('sell', '2026-11-30', '2026-12-12'), trade('buy', '2020-01-02', '2020-02-01')] }
const FIELD = (now, v = 3) => ({ state: 'ok', current: true, now, points: [{ v, publicAt: 1 }] })
const docOf = (key, field, symbol = 'AAPL') => ({ schema: 'uct.pine-financial/v1', symbol, state: 'ready', familyState: 'ok', refreshedAt: 1, fields: { [key]: field } })
const ctx = (entry, tf) => ({ tf, symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null,
  secondary: new Map(entry ? [[FINANCIAL_KEY, entry]] : []) })
const ready = (key, field, symbol = 'AAPL') => ({ status: 'available', financial: docOf(key, field, symbol), symbol, rev: '1' })
const KEY = 'UCT_CONGRESS_NOW:D'
const defOf = (body, id = 'EV-FCX-D0') => ({ id: 'u_pic', name: 'p', version: 1, meta: {},
  compute: { kind: 'script', fn: 'script:u_pic', rev: 1, data: [id],
    source: `indicator({ pane: 'own', data: ['${id}'], outputs: { a: { type: 'line' }, b: { type: 'line' }, c: { type: 'line' } }, compute(bar) { ${body} } })` },
  outputs: ['a', 'b', 'c'].map((key) => ({ key, type: 'line' })) })
const BODY = 'const x = bar.congress(); return x ? { a: x.trades[0].disclosedBar, b: x.trades[1].disclosedBar, c: x.buys * 10 + x.sells } : { a: null, b: null, c: null }'
const last = (cols) => ['a', 'b', 'c'].map((k) => cols[k][cols[k].length - 1])

describe('lists as they stand now', () => {
  beforeAll(() => warmScriptLane())
  beforeEach(() => resetScriptColumns())

  it('PI1 ⭐ a day falls on its own bar: the next session of a daily chart, the week that holds it on a weekly one', () => {
    for (const [tf, day1, day2] of [['D', '2026-12-16', '2026-12-14'], ['W', '2026-12-14', '2026-12-07']]) {
      const bars = barsOf(tf)
      const cols = computeFor(defOf(BODY), bars, {}, ctx(ready(KEY, FIELD(CONGRESS)), tf))
      expect(columnErrors(cols), tf).toEqual({})
      const [a, b, c] = last(cols)
      expect([bars[a].t, bars[b].t, c], tf).toEqual([day1, day2, 11])         // 90 days: the 2020 trade is in no count
      expect(Array.from(cols.a).slice(0, -1).some(Number.isFinite), tf).toBe(false)
    }
  })

  it('PI2 a day before the chart begins has no bar', () => {
    const cols = computeFor(defOf('const x = bar.congress(); return { a: x && x.trades[2].disclosedBar === null ? 1 : null, b: x ? x.trades[0].disclosedBar : null, c: null }'),
      barsOf('5'), {}, ctx(ready(KEY, FIELD(CONGRESS)), '5'))
    expect(last(cols)[0]).toBe(1)
    expect(Number.isFinite(last(cols)[1])).toBe(false)                         // disclosed two days before these five-minute bars
  })

  it('PI3 while the list is on its way the run waits; where UCT has none it draws without one', () => {
    for (const entry of [null, { status: 'loading' }, { status: 'pending' }, ready(KEY, FIELD(CONGRESS), 'MSFT')]) {
      const cols = computeFor(defOf(BODY), barsOf('D'), {}, ctx(entry, 'D'))
      expect(runtimeRunPendingOf(defOf(BODY), cols), JSON.stringify(entry && entry.status)).toBeTruthy()
    }
    const cols = computeFor(defOf(BODY), barsOf('D'), {}, ctx(ready(KEY, { state: 'none', points: [], why: 'none' }), 'D'))
    expect(columnErrors(cols)).toEqual({})
    expect(last(cols).some(Number.isFinite)).toBe(false)
  })

  it('PI4 a newer list is drawn, not the last answer again', () => {
    const run = (now) => last(computeFor(defOf(BODY), barsOf('D'), {}, ctx(ready(KEY, FIELD(now)), 'D')))[2]
    expect(run(CONGRESS)).toBe(11)
    expect(run({ ...CONGRESS, trades: [CONGRESS.trades[0], CONGRESS.trades[2]] })).toBe(10)
    expect(pictureStamp(CONGRESS)).toBe(pictureStamp(CONGRESS))
    expect(pictureStamp(CONGRESS)).not.toBe(pictureStamp({ ...CONGRESS }))
    expect(pictureStamp(null)).toBe('-')
  })

  it('PI5 a program that writes on what it was handed changes nothing for the next run', () => {
    const body = 'const x = bar.congress(); if (!x) return { a: null, b: null, c: null }; x.trades.pop(); x.trades[0].member = "Z"; const y = bar.congress(); return { a: y.trades.length, b: y.trades[0].member === "A. Member" ? 1 : 0, c: 0 }'
    expect(last(computeFor(defOf(body), barsOf('D'), {}, ctx(ready(KEY, FIELD(CONGRESS)), 'D')))).toEqual([3, 1, 0])
  })

  it('PI6 a wrong name for a split or a period is said', () => {
    const cols = computeFor(defOf("bar.segments({ by: 'segment' }); return { a: null, b: null, c: null }", 'EV-FSG-D0'), barsOf('D'), {},
      ctx(ready('UCT_SEGMENTS_NOW:D', FIELD({ asOf: 1, product: { year: [], quarter: [] }, region: { year: [], quarter: [] } })), 'D'))
    expect(columnErrors(cols).a.message).toContain("'product' or 'region'")
  })
})

describe('a moment on a bar', () => {
  beforeAll(() => warmScriptLane())
  beforeEach(() => resetScriptColumns())
  const blocksAt = (at, day) => ({ asOf: 1, of: 1, since: day, total: 5e6, items: [{ at, day, time: '10:00', price: 100, size: 5e4, dollars: 5e6 }] })
  const run = (tf, at, day, bars = barsOf(tf)) => {
    const cols = computeFor(defOf('const x = bar.blocks(); return { a: x ? x.blocks[0].bar : null, b: x && "at" in x.blocks[0] ? 1 : 0, c: null }', 'EV-FDB-D0'), bars, {},
      ctx(ready('UCT_BLOCKS_NOW:D', FIELD(blocksAt(at, day))), tf))
    expect(columnErrors(cols)).toEqual({})
    return [bars, last(cols)]
  }
  it('PI9 ⭐ below a day it is the bar it happened in; before that day\'s first bar, or after its last, a bar of the same day', () => {
    const five = barsOf('5'), secs = (b) => b.t / 1000, k = Math.floor(five.length / 2)
    const dayOf = (s) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(s * 1000))
    const day = dayOf(secs(five[k])), same = five.map((b, i) => (dayOf(secs(b)) === day ? i : -1)).filter((i) => i >= 0)
    expect(run('5', secs(five[k]) + 120, day)[1]).toEqual([k, 0, NaN])
    expect(run('5', secs(five[same[0]]) - 3600, day)[1][0]).toBe(same[0])
    expect(run('5', secs(five[same[same.length - 1]]) + 7200, day)[1][0]).toBe(same[same.length - 1])
  })
  it('PI10 on a daily chart it is the bar of its day, whatever the hour', () => {
    const bars = barsOf('D'), day = bars[bars.length - 3].t
    expect(run('D', Date.parse(day) / 1000 + 86000, day)[1][0]).toBe(bars.length - 3)
  })
})

describe('the groups a chart asks for', () => {
  const defs = (data) => ({ ...defOf(BODY), compute: { ...defOf(BODY).compute, data } })
  it('PI7 ⭐ a list, or a dated count, is asked for because an indicator on the chart reads it', () => {
    expect(currentLevelsNeeded(defs(['EV-FCL-D0', 'EV-FSG-D0']))).toBe('calls,segments')
    expect(currentLevelsNeeded(defs(['EV-FCB-D0']))).toBe('congress')
    expect(currentLevelsNeeded(defs(['EV-FRR-D0']))).toBe('')
    expect(currentLevelsNeeded(defs(['EV-FHL-D0', 'EV-FDB-D0', 'EV-FPR-D0', 'EV-FTH-D0', 'EV-FCH-D0']))).toBe('blocks,chain,headlines,holders,prints')
  })
})

describe('how long an answer is kept', () => {
  beforeEach(() => { clearFinancial(); vi.useFakeTimers({ now: 1_800_000_000_000 }) })
  afterEach(() => { vi.useRealTimers(); clearFinancial() })
  it('PI8 a list that changes by the day is held as the figures are; one read beside a gamma wall is not', async () => {
    for (const [levels, again] of [['congress,segments', 1], ['congress,gex', 2]]) {
      clearFinancial()
      const fetchJson = vi.fn(async () => docOf(KEY, FIELD(CONGRESS)))
      await fetchFinancial('AAPL', fetchJson, levels)
      vi.setSystemTime(Date.now() + LEVELS_MAX_AGE_MS + 1000)
      ensureFinancial('AAPL', fetchJson, levels)
      await vi.advanceTimersByTimeAsync(0)
      expect(fetchJson.mock.calls.length, levels).toBe(again)
    }
    expect(FINANCIAL_MAX_AGE_MS).toBeGreaterThan(LEVELS_MAX_AGE_MS)
  })
})
