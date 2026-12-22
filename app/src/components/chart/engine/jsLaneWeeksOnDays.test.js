// ⭐⭐⭐ (2026-12-21, MEASURED on Deepvue's REAL chart) A DEEPVUE WEEKLY OR MONTHLY READ OF THE CHART'S SYMBOL IS THE PERIOD
// THE BAR IS INSIDE, on a daily chart and below a day, from the symbol's DAILY bars.
//
// Community 284 (weekly EMA 9 / EMA 8 cloud) on the owner's AMD DAILY chart, last bar Mon 2026-12-21, legend 482.92 / 481.63.
// From UCT's AMD daily bars: the week holding Monday (inside) gives 482.92 / 481.63 exactly; the last COMPLETED week gives
// 477.41 / 474.98, which UCT drew. On Deepvue's real AMD 5 MINUTE chart the same program reads the same 482.92 / 481.63:
// the week the bar is inside below a day too. A past bar shows its week's final values, the forming week its values so far (as SEC-15
// measured for the daily read). A monthly read follows the same rule (not measured). Another symbol's weekly or monthly
// read is still the last completed period (not measured). A script that is not Deepvue's keeps the last completed week.
//
// ⛔ NEVER USE A COMMUNITY PREVIEW AS THE ORACLE FOR A CURRENT-PERIOD READ: the preview chart's data stops at the previous
// session. A GME 1 minute PREVIEW read 23.68 / 23.74 (= the last completed week) and this file briefly held "completed"
// (PR #5754); the real chart is inside. The same lag made #757 read "completed" in its preview.
//
// (2026-12-20) A weekly read below a day is computed on the DAILY bars (the official closes, every week held), never on
// weeks resampled from the chart's own 5 minute bars (a week closed on its last 5 minute bar, the history cut short).
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { checkJs, definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { dailyReadSupplyFor, dailyReadNeeds } from './dailyReadSupply.js'
import { frameKey } from './mtfProjection.js'
import { SOURCE_STATUS } from './secondaryBars.js'
import { DAILY_READ_NO_DAILY_BARS } from './ast/interpret'
import './jsLane/install.js'
import fs from 'node:fs'

const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))
const WEEKLY = (code) => `var __dvH = { name: "Weekly EMA", pane: "price", timeframes: ["${code}"], symbols: [], reqs: { weekly: { tf: "${code}", sym: null } } };
globalThis.__dvDef = {
  name: 'Weekly EMA',
  panel: 'overlay',
  outputs: { e8: { type: 'line', color: '#00BCD4', label: 'EMA 8' }, wc: { type: 'line', color: '#FF9800', label: 'Week close' } },
  resolve: () => ({ weekly: { timeframe: '${code === 'W' ? '1W' : '1M'}', gaps: 'raw' } }),
  compute: (bar) => {
    const w = bar.tf('weekly');
    if (!w || w.index < 0 || !Number.isFinite(w.close)) return { e8: null, wc: null };
    return { e8: w.ta.ema('close', 3), wc: w.close };
  },
};
indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));`

// 30 weeks of daily bars (Mon Jun 1 .. ), each day's close moving
const DAYS = []
for (let d = Date.UTC(2026, 5, 1); DAYS.length < 150; d += 86400000) {
  const wd = new Date(d).getUTCDay()
  if (wd !== 0 && wd !== 6) DAYS.push(new Date(d).toISOString().slice(0, 10))
}
const DAILY = DAYS.map((t, j) => { const c = 100 + j + 7 * Math.sin(j / 3); return { t, o: c - 1, h: c + 2, l: c - 2, c, v: 1e6 } })
// the last 6 sessions as 5 minute bars whose LAST bar closes 0.37 under the official close (the closing auction)
const LAST = DAYS.slice(-6)
const FIVE = []
for (const d of LAST) {
  for (let k = 0; k < 4; k += 1) {
    const c = DAILY[DAYS.indexOf(d)].c - (k === 3 ? 0.37 : 1 + k)
    FIVE.push({ t: Date.parse(`${d}T${d < '2026-11-01' ? 13 : 14}:30:00Z`) / 1000 + k * 300, o: c, h: c + 1, l: c - 1, c, v: 1000 })
  }
}
const dayOfBar = (i) => LAST[Math.floor(i / 4)]
const weekOf = (iso) => { const d = new Date(`${iso}T00:00:00Z`); return new Date(d - ((d.getUTCDay() + 6) % 7) * 86400000).toISOString().slice(0, 10) }
// the official weekly closes up to and including `iso`'s week (each week's FINAL close: its last daily bar)
function weeksThrough(iso) {
  const out = []
  for (const b of DAILY) {
    const w = weekOf(b.t)
    if (w > weekOf(iso)) break
    if (out.length && out[out.length - 1].w === w) out[out.length - 1].c = b.c
    else out.push({ w, c: b.c })
  }
  return out.map((x) => x.c)
}
// the weeks completed before `iso`'s week (what a script that is not Deepvue's reads)
function weeksBefore(iso) {
  const out = []
  for (const b of DAILY) {
    const w = weekOf(b.t)
    if (w >= weekOf(iso)) break
    if (out.length && out[out.length - 1].w === w) out[out.length - 1].c = b.c
    else out.push({ w, c: b.c })
  }
  return out.map((x) => x.c)
}
const ema3 = (cl) => { let e = (cl[0] + cl[1] + cl[2]) / 3; for (const x of cl.slice(3)) e = 0.5 * x + 0.5 * e; return e }

const framesOf = (bars) => new Map([[frameKey('D', 'NVDA'), { status: SOURCE_STATUS.AVAILABLE, bars, newestBarIsForming: false }]])
const ctx5 = (def, frames) => {
  const daily = frames ? dailyReadSupplyFor(def, frames, 'NVDA', '5', {}) : null
  return { tf: '5', sym: 'NVDA', symbol: { ticker: 'NVDA', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null,
    ...(daily && daily.frame ? { dailyFrame: daily.frame } : {}) }
}

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

async function stored(source, id) {
  const ok = await checkJs(source, { bars: FIVE })
  expect(ok).toMatchObject({ ok: true })
  return definitionFromScript({ source }, ok.meta, { id })
}

describe('a Deepvue weekly read on an intraday chart', () => {
  it('⭐⭐⭐ THE CASE: each 5 minute bar reads the week it is INSIDE, from the official daily closes, with every week held', async () => {
    const d = await stored(WEEKLY('W'), 'u_wkdays')
    const cols = computeFor(d, FIVE, {}, ctx5(d, framesOf(DAILY)))
    expect(columnErrors(cols)).toEqual({})
    const wc = vals(cols.wc)
    const e8 = vals(cols.e8)
    FIVE.forEach((_, i) => {
      const cl = weeksThrough(dayOfBar(i))
      expect(wc[i], `wc[${i}] ${dayOfBar(i)}`).toBeCloseTo(cl[cl.length - 1], 9)
      expect(e8[i], `e8[${i}]`).toBeCloseTo(ema3(cl), 9)
      // never the last completed week's (what UCT drew before)
      expect(e8[i]).not.toBeCloseTo(ema3(weeksBefore(dayOfBar(i))), 3)
    })
    // the six sessions span a week boundary, so the value steps there (not vacuous)
    expect(new Set(wc).size).toBe(2)
  })

  it('the chart fetches the daily bars for it (a script declaring W asks for the symbol\'s daily bars below a day)', async () => {
    const d = await stored(WEEKLY('W'), 'u_wkdays')
    expect(dailyReadNeeds(d, 'NVDA', {})).toEqual(['NVDA'])
  })

  it('a monthly read is the month the bar is inside, from the daily bars (the same rule; not measured on Deepvue)', async () => {
    const d = await stored(WEEKLY('M'), 'u_mndays')
    const cols = computeFor(d, FIVE, {}, ctx5(d, framesOf(DAILY)))
    expect(columnErrors(cols)).toEqual({})
    FIVE.forEach((_, i) => {
      const want = [...DAILY].reverse().find((b) => b.t.slice(0, 7) === dayOfBar(i).slice(0, 7)).c
      expect(vals(cols.wc)[i], `wc[${i}]`).toBeCloseTo(want, 9)
    })
  })

  it('CONTROL: with no daily bars handed it is not computed, said by name (never weeks resampled from 5 minute bars)', async () => {
    const d = await stored(WEEKLY('W'), 'u_wkdays')
    const cols = computeFor(d, FIVE, {}, ctx5(d, null))
    const errs = Object.values(columnErrors(cols))
    expect(errs.length).toBeGreaterThan(0)
    expect(errs[0].guard).toBe(DAILY_READ_NO_DAILY_BARS)
  })
})

describe('a Deepvue weekly read on a daily chart (THE MEASURED CHART)', () => {
  it('⭐⭐⭐ each day reads the week it is inside: that week\'s final close, and an EMA over the weeks through it', async () => {
    const d = await stored(WEEKLY('W'), 'u_wkdaily')
    const ctxD = { tf: 'D', sym: 'NVDA', symbol: { ticker: 'NVDA', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null }
    const cols = computeFor(d, DAILY, {}, ctxD)
    expect(columnErrors(cols)).toEqual({})
    const wc = vals(cols.wc), e8 = vals(cols.e8)
    let checked = 0
    DAILY.forEach((b, i) => {
      const cl = weeksThrough(b.t)
      if (cl.length < 3) return
      expect(wc[i], `wc[${i}] ${b.t}`).toBeCloseTo(cl[cl.length - 1], 9)
      expect(e8[i], `e8[${i}] ${b.t}`).toBeCloseTo(ema3(cl), 9)
      // never the last COMPLETED week's (what UCT drew before, 477.41 / 474.98 on the measured AMD chart)
      const before = weeksBefore(b.t)
      if (before.length >= 3) expect(e8[i], `e8[${i}] not completed`).not.toBeCloseTo(ema3(before), 3)
      checked += 1
    })
    expect(checked).toBeGreaterThan(100)
  })
})

describe('CONTROL: a script that is not Deepvue\'s', () => {
  it('still reads the last COMPLETED week below a day (no look-ahead for Pine or UCT scripts)', async () => {
    const src = "indicator({ pane: 'own', timeframes: ['W'], outputs: { wc: {} }, compute(bar) { return { wc: bar.tf('W', 'close') } } })"
    const d = await stored(src, 'u_wknative')
    const cols = computeFor(d, FIVE, {}, ctx5(d, framesOf(DAILY)))
    expect(columnErrors(cols)).toEqual({})
    FIVE.forEach((_, i) => {
      const cl = weeksBefore(dayOfBar(i))
      expect(vals(cols.wc)[i], `wc[${i}]`).toBeCloseTo(cl[cl.length - 1], 9)
    })
  })
})

// ⭐⭐ (2026-12-21) LANE PARITY: one generated fixture (`tools/value_cases/periods_inside_fixture.py`, the values computed there
// by hand), both lanes held to it (the server's twin: `tests/test_deepvue_periods_inside.py`). A partial first week, a month
// and a year end, helpers (an EMA, an SMA), the high and the low, and a row no day can be read from (milliseconds): in no
// period, no value, never a thrown read.
const FIXTURE = JSON.parse(fs.readFileSync('../tests/fixtures/deepvue/periods_inside.json', 'utf8'))
const PERIODS = (code) => `var __dvH = { name: "Periods", pane: "price", timeframes: ["${code}"], symbols: [], reqs: { p: { tf: "${code}", sym: null } } };
globalThis.__dvDef = {
  name: 'Periods', panel: 'overlay',
  outputs: { close: { type: 'line', color: '#00BCD4' }, high: { type: 'line', color: '#00BCD4' }, low: { type: 'line', color: '#00BCD4' },
    e3: { type: 'line', color: '#00BCD4' }, s2: { type: 'line', color: '#00BCD4' } },
  resolve: () => ({ p: { timeframe: '${code === 'W' ? '1W' : '1M'}', gaps: 'raw' } }),
  compute: (bar) => {
    const p = bar.tf('p');
    if (!p || p.index < 0) return { close: null, high: null, low: null, e3: null, s2: null };
    return { close: p.close, high: p.high, low: p.low, e3: p.ta.ema('close', 3), s2: p.ta.sma('close', 2) };
  },
};
indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));`
const OUT_OF = { close: 'close', high: 'high', low: 'low', 'ema(close,3)': 'e3', 'sma(close,2)': 's2' }

describe('⭐⭐ LANE PARITY: the shared fixture, on a daily chart (the chart\'s own bars are the days)', () => {
  for (const code of ['W', 'M']) {
    it(`every ${code === 'W' ? 'weekly' : 'monthly'} case, row by row, as the server computes it`, async () => {
      const src = PERIODS(code)
      const d = await stored(src, `u_par${code}`)
      const cols = computeFor(d, FIXTURE.rows, {}, { tf: 'D', sym: 'NVDA', symbol: { ticker: 'NVDA', exchange: 'NASDAQ' },
        newestBarIsForming: false, exchangeOf: () => null })
      expect(columnErrors(cols)).toEqual({})
      const cases = FIXTURE.cases.filter((c) => c.tf === code)
      expect(cases.length).toBeGreaterThan(2)
      for (const c of cases) {
        const got = vals(cols[OUT_OF[c.field]])
        let n = 0
        c.want.forEach((w, j) => {
          if (w === null) { expect(got[j], `${c.field}[${j}]`).toBe(null); return }
          expect(got[j], `${code} ${c.field}[${j}]`).toBeCloseTo(w, 9)
          n += 1
        })
        expect(n).toBeGreaterThan(40)
      }
    })
  }
})
