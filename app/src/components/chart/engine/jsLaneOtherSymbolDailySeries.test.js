// ⭐⭐ (2026-12-22, community program 825) ANOTHER SYMBOL'S DAILY READ WALKS THAT SYMBOL'S DAILY BARS ON AN INTRADAY CHART.
//
// ⚰️ The program shades an AMD chart by QQQ's daily averages and reads `ref.series.close[ref.index - n]`. The chart's own
// daily read had `series` below a day (SEC-06); another symbol's had none, so the program stopped on a 5 minute chart.
// `index` is QQQ's OWN daily row of the day the bar is inside (never the chart symbol's row number), so `series.close[index]`
// is the read's own close, and a day QQQ did not trade is -1. Server twin: tests/test_script_lane_other_symbol_daily.py.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { readSupply, resetScriptColumns, warmScriptLane } from './scriptColumns'
import { checkJs, definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { dailyReadSupplyFor } from './dailyReadSupply.js'
import { frameKey } from './mtfProjection.js'
import { SOURCE_STATUS } from './secondaryBars.js'
import './jsLane/install.js'

const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))
const KEYS = ['close', 'at', 'idx', 'time', 'prior', 'last', 'span', 'sma', 'ema']
const PORT = `var __dvH = { name: "Shade by QQQ", pane: "own", timeframes: ["D"], symbols: ["QQQ"], reqs: { ref: { tf: "D", sym: "QQQ", gaps: "raw" } } };
globalThis.__dvDef = { name: 'Shade by QQQ', panel: 'separate', params: {},
  outputs: { ${KEYS.map((k) => `${k}: { type: 'line' }`).join(', ')} },
  resolve: () => ({ ref: { symbol: 'QQQ', timeframe: '1D', gaps: 'raw' } }),
  compute: (bar) => {
    const r = bar.symbol('ref'), j = r.index, s = r.series;
    return { close: r.close, idx: j, at: j < 0 ? null : s.close[j], time: j < 0 ? null : s.time[j], prior: j < 1 ? null : s.close[j - 1],
      last: s.close.at(-1), span: s.close.length, sma: r.ta.sma('close', 5), ema: r.ta.ema('close', 8) };
  } };
indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));
`

// QQQ's days start 30 weekdays before AMD's, so its row number is never AMD's
const WEEKDAYS = []
for (let d = Date.UTC(2026, 7, 3); WEEKDAYS.length < 90; d += 86400000) {
  const wd = new Date(d).getUTCDay()
  if (wd !== 0 && wd !== 6) WEEKDAYS.push(new Date(d).toISOString().slice(0, 10))
}
const day = (t, c) => ({ t, o: c - 1, h: c + 2, l: c - 2, c, v: 1e6 })
const QQQ = WEEKDAYS.map((t, j) => day(t, 600 + 2 * j + 10 * Math.cos(j / 3)))
const AMD = WEEKDAYS.slice(30).map((t, j) => day(t, 400 + j))
const LAST = WEEKDAYS.slice(-6)
const dayOf = (i) => LAST[Math.floor(i / 4)]
const offset = (iso) => (iso < '2026-11-01' ? 4 : 5)
const fives = (base) => LAST.flatMap((d, n) => [0, 1, 2, 3].map((k) => {
  const c = base + n + k / 10
  return { t: Date.parse(`${d}T${String(9 + offset(d)).padStart(2, '0')}:30:00Z`) / 1000 + k * 300, o: c, h: c + 1, l: c - 1, c, v: 1000 }
}))
const AMD5 = fives(400)
const QQQ5 = fives(700)

const entry = (bars, forming = false) => ({ status: SOURCE_STATUS.AVAILABLE, bars, newestBarIsForming: forming })
const framesOf = ({ qqq = QQQ, amd = AMD, forming = false, sym = 'AMD' } = {}) => new Map([
  [frameKey('D', sym), entry(sym === 'QQQ' ? qqq : amd, forming)], ['QQQ', entry(QQQ5)],
  ...(qqq && sym !== 'QQQ' ? [[frameKey('D', 'QQQ'), entry(qqq, forming)]] : [])])
const ctxOf = (def, frames, sym = 'AMD') => {
  const daily = dailyReadSupplyFor(def, frames, sym, '5', {})
  return { tf: '5', sym, symbol: { ticker: sym, exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null,
    secondary: frames, ...(daily && daily.frame ? { dailyFrame: daily.frame } : {}) }
}

let def
beforeAll(async () => {
  await warmScriptLane()
  const ok = await checkJs(PORT, { bars: AMD5 })
  expect(ok).toMatchObject({ ok: true })
  def = definitionFromScript({ source: PORT }, ok.meta, { id: 'u_byqqq' })
})
beforeEach(() => resetScriptColumns())

function run(over = {}, bars = AMD5) {
  const cols = computeFor(def, bars, {}, ctxOf(def, framesOf(over), over.sym))
  expect(columnErrors(cols)).toEqual({})
  expect(Object.keys(cols)).toContain('close')              // computed, not pending
  return Object.fromEntries(KEYS.map((k) => [k, vals(cols[k])]))
}
// the averages worked out here from QQQ's own daily bars
const smaAt = (j, rows = QQQ) => rows.slice(j - 4, j + 1).reduce((s, b) => s + b.c, 0) / 5
function emaAt(j, rows = QQQ) {
  let e = rows.slice(0, 8).reduce((s, b) => s + b.c, 0) / 8
  for (let i = 8; i <= j; i += 1) e += (rows[i].c - e) * (2 / 9)
  return e
}

describe("another symbol's daily bars, walked on an intraday chart", () => {
  it('⭐⭐ THE CASE: index is QQQ\'s own row of the day each bar is inside, and series is every daily bar of QQQ', () => {
    const r = run()
    AMD5.forEach((_, i) => {
      const j = WEEKDAYS.indexOf(dayOf(i))
      expect(r.idx[i], `idx[${i}]`).toBe(j)
      expect(r.at[i], `at[${i}]`).toBe(r.close[i])
      expect(r.close[i]).toBeCloseTo(QQQ[j].c, 9)
      expect(r.prior[i]).toBeCloseTo(QQQ[j - 1].c, 9)
      expect(r.time[i]).toBe(Date.parse(`${WEEKDAYS[j]}T00:00:00Z`))
      expect(r.span[i]).toBe(QQQ.length)
      expect(r.last[i]).toBeCloseTo(QQQ[QQQ.length - 1].c, 9)
    })
    expect(r.close[4]).not.toBeCloseTo(r.close[3], 3)       // it steps at the day (not vacuous)
  })

  it('its averages are the averages of QQQ\'s daily bars', () => {
    const r = run()
    AMD5.forEach((_, i) => {
      const j = WEEKDAYS.indexOf(dayOf(i))
      expect(r.sma[i], `sma[${i}]`).toBeCloseTo(smaAt(j), 6)
      expect(r.ema[i], `ema[${i}]`).toBeCloseTo(emaAt(j), 6)
    })
  })

  it('a day QQQ did not trade has index -1 and no close, never the day before, and the days after are still right', () => {
    const gone = LAST[2]
    const qqq = QQQ.filter((b) => b.t !== gone)
    const r = run({ qqq })
    AMD5.forEach((_, i) => {
      const j = qqq.findIndex((b) => b.t === dayOf(i))
      expect(r.idx[i], `idx[${i}]`).toBe(j)
      expect(r.close[i]).toEqual(j < 0 ? null : expect.closeTo(qqq[j].c, 9))
      expect(r.at[i]).toBe(r.close[i])
      if (j >= 0) expect(r.sma[i]).toBeCloseTo(smaAt(j, qqq), 6)
    })
    expect(r.idx.slice(8, 12)).toEqual([-1, -1, -1, -1])
    const read = readSupply(def, AMD5, ctxOf(def, framesOf({ qqq })), computeFor).supply.read('QQQ|D|index|raw').v
    expect(read).toEqual(r.idx)                               // the read itself says so, not only its missing close
    expect(r.span[0]).toBe(QQQ.length - 1)
  })

  it('no look-ahead: a later 5 minute bar and a later day leave every earlier bar as it was', () => {
    const before = run({ forming: true })
    const spiked = AMD5.map((b, i) => (i === AMD5.length - 1 ? { ...b, h: 9999, c: 9999 } : b))
    resetScriptColumns()
    const bar = run({ forming: true }, spiked)
    for (const k of KEYS) expect(bar[k], k).toEqual(before[k])
    resetScriptColumns()
    const later = run({ forming: true, qqq: QQQ.map((b, j) => (j === QQQ.length - 1 ? { ...b, h: 9999, c: 9999 } : b)) })
    for (const k of KEYS.filter((x) => x !== 'last')) expect(later[k].slice(0, -4), k).toEqual(before[k].slice(0, -4))
    expect(later.close.slice(-4)).toEqual([9999, 9999, 9999, 9999])          // the forming day reads its row so far
    expect(later.at.slice(-4)).toEqual(later.close.slice(-4))
  })

  it('QQQ\'s daily bars landing after the chart\'s, and its forming day moving, are new runs', () => {
    const none = run({ qqq: null })
    expect(new Set(none.idx)).toEqual(new Set([-1]))
    expect(none.close.every((v) => v === null)).toBe(true)
    const landed = run()                                      // the cache is not cleared: the key alone decides
    expect(landed.idx[0]).toBe(WEEKDAYS.indexOf(LAST[0]))
    const moved = run({ qqq: QQQ.map((b, j) => (j === QQQ.length - 1 ? { ...b, c: b.c + 5 } : b)) })
    expect(moved.close[AMD5.length - 1]).toBeCloseTo(landed.close[AMD5.length - 1] + 5, 9)
  })

  it('on QQQ\'s own chart the named read is the same bars', () => {
    const r = run({ sym: 'QQQ' }, QQQ5)
    QQQ5.forEach((_, i) => expect(r.idx[i], `idx[${i}]`).toBe(WEEKDAYS.indexOf(dayOf(i))))
    expect(r.at).toEqual(r.close)
  })

  it('each array is built once a run, not once a bar', async () => {
    const asked = []
    const { supply } = readSupply(def, AMD5, ctxOf(def, framesOf()), computeFor)
    const reads = { ...supply, read: (key) => { const v = supply.read(key); asked.push([key, v.v.length]); return v } }
    runScript(await loadSandbox(), PORT, { bars: AMD5, reads })
    const raw = asked.filter(([k]) => k.endsWith('|raw'))
    expect(raw.length).toBe(new Set(raw.map(([k]) => k)).size)
    // one value per chart bar, then one per daily bar of QQQ
    expect(Object.fromEntries(raw)).toMatchObject({ 'QQQ|D|index|raw': AMD5.length, 'QQQ|D|close|raw': QQQ.length })
  })
})
