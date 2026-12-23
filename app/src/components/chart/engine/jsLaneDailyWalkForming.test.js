// ⭐⭐⭐ (2026-12-22) A COPIED PROGRAM THAT WALKS THE DAILY BARS ITSELF, ON AN INTRADAY CHART: what the member sees, bar for bar.
//
// `daily.series.high[k]` up to `daily.index`, an ATR and an average by hand. The chart's daily bars end with the day that is
// forming, so the walk includes today so far. The alert lane's ended with the last finished day: its index was -1 on every
// bar of today and the alert was silent all session, unsaid.
//
// This file writes and holds `tests/fixtures/daily_raw_walk_parity.json` (`WRITE_DAILY_WALK=1`): the chart's answer at each
// bar AS IT STOOD WHEN THAT BAR CLOSED (its bars up to there, its daily bars with the day so far through there). The server's
// twin, `tests/test_alert_raw_daily_walk.py`, holds the alert lane to the same numbers.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { checkJs, definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { dailyReadSupplyFor } from './dailyReadSupply.js'
import { frameKey } from './mtfProjection.js'
import { SOURCE_STATUS } from './secondaryBars.js'
import './jsLane/install.js'

const FILE = path.resolve(process.cwd(), '../tests/fixtures/daily_raw_walk_parity.json')
const KEYS = ['stretch', 'atr', 'sma', 'idx', 'held', 'newest', 'day', 'prior', 'hot']
const body = (ref) => `
  outputs: { ${KEYS.map((k) => `${k}: { type: 'line' }`).join(', ')} },
  compute(bar) {
    const n = 5, d = ${ref}, out = { hot: 0, idx: d.index };
    if (d.index < n) return out;
    const s = d.series;
    let range = 0, sum = 0;
    for (let k = d.index - n + 1; k <= d.index; k++) {
      range += Math.max(s.high[k] - s.low[k], Math.abs(s.high[k] - s.close[k - 1]), Math.abs(s.low[k] - s.close[k - 1]));
      sum += s.close[k];
    }
    out.atr = range / n; out.sma = sum / n;
    out.stretch = (s.close[d.index] - out.sma) / out.atr;
    out.held = s.close.length; out.newest = s.close[s.close.length - 1]; out.day = s.time[d.index]; out.prior = s.volume[d.index - 1];
    out.hot = out.stretch > 1 ? 1 : 0;
    if (out.hot) bar.alert('stretched ' + out.stretch.toFixed(2));
    return out;
  },
};
globalThis.__dvDef = globalThis.__own;
indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));
`
const OWN = `var __dvH = { name: "Daily stretch", pane: "own", timeframes: ["D"], reqs: { daily: { tf: "D", gaps: "raw" } } };
globalThis.__own = { name: 'Daily stretch', panel: 'pane', params: {},
  resolve: () => ({ daily: { timeframe: '1D', gaps: 'raw' } }),${body("bar.tf('daily')")}`
const OTHER = `var __dvH = { name: "Their stretch", pane: "own", timeframes: ["D"], symbols: ["QQQ"], reqs: { ref: { tf: "D", sym: "QQQ", gaps: "raw" } } };
globalThis.__own = { name: 'Their stretch', panel: 'pane', params: {},
  resolve: () => ({ ref: { symbol: 'QQQ', timeframe: '1D', gaps: 'raw' } }),${body("bar.symbol('ref')")}`

const FULL = '2026-12-22', EVE = '2026-12-21', HALF = '2026-12-24', HALF_EVE = '2026-12-23'
const at = (day, minute) => Date.parse(`${day}T00:00:00Z`) / 1000 + (minute + 300) * 60       // December: UTC-5
const r2 = (x) => Math.round(x * 100) / 100
/** One session of made-up bars that drifts up; the hourly grid gives the 9:30 half hour its own bar, as our hourly bars do. */
function session(day, tf, base, { from = 570, to = 960, skip = [], drift = 6 } = {}) {
  const out = []
  let m = from
  while (m < to) {
    const x = (m - 570) / 390, c = r2(base + drift * x + 1.5 * Math.sin(m / 23)), o = r2(c - 0.3 * Math.cos(m / 11))
    if (!skip.includes(m)) out.push({ t: at(day, m), o, h: r2(Math.max(o, c) + 0.2 + (m % 7) / 10), l: r2(Math.min(o, c) - 0.2 - (m % 5) / 10), c, v: 100 + (m % 97) })
    m = tf === 60 && m === 570 ? 600 : m + tf
  }
  return out
}
function daily(day, n, base) {
  const out = []
  for (let d = Date.parse(`${day}T00:00:00Z`) - 86400000; out.length < n; d -= 86400000) {
    if ([0, 6].includes(new Date(d).getUTCDay())) continue
    const j = out.length, c = r2(base + 2 * Math.sin(j / 3))
    out.push({ t: new Date(d).toISOString().slice(0, 10), o: r2(c - 0.4), h: r2(c + 1.1 + (j % 3) / 4), l: r2(c - 1.2 - (j % 4) / 5), c, v: 10000 + j * 13 })
  }
  return out.reverse()
}
const two = (eve, day, tf, over = {}) => [...session(eve, tf, 100, over.eve), ...session(day, tf, 101, over.day)]
const CASES = {
  '5 minutes, a full day': { tf: '5', day: FULL, eve: EVE, bars: two(EVE, FULL, 5) },
  '60 minutes, a full day': { tf: '60', day: FULL, eve: EVE, bars: two(EVE, FULL, 60) },
  '5 minutes, a half day with bars after its close': { tf: '5', day: HALF, eve: HALF_EVE, bars: two(HALF_EVE, HALF, 5, { day: { to: 840 } }) },
  '15 minutes, before the open and after the close': { tf: '15', day: FULL, eve: EVE, bars: two(EVE, FULL, 15, { eve: { from: 480, to: 1050 }, day: { from: 480, to: 1050 } }) },
  '5 minutes, gaps and a late first trade': { tf: '5', day: FULL, eve: EVE, bars: two(EVE, FULL, 5, { day: { skip: [570, 575, 660, 665, 670] } }) },
  "5 minutes, another symbol's days": { tf: '5', day: FULL, eve: EVE, bars: two(EVE, FULL, 5), other: true, theirs: [...session(EVE, 5, 300), ...session(FULL, 5, 301, { drift: -5, skip: [570, 700] })] },
}
const CLOSES = { [HALF]: 780 }
const dayOf = (b) => new Date((b.t - 300 * 60) * 1000).toISOString().slice(0, 10)
const minuteOf = (b) => Math.round((b.t - at(dayOf(b), 0)) / 60)

/** The daily bars as the chart held them when bar `i` closed: the days before its own, and its own day so far
 *  (after its close, the finished bar of a day whose bar is stored). */
function daysAt(rows, bars, bar) {
  const d = dayOf(bar), seen = bars.filter((b) => dayOf(b) === d && b.t <= bar.t && minuteOf(b) >= 570 && minuteOf(b) < (CLOSES[d] || 960))
  const past = rows.filter((r) => r.t < d)
  if (!seen.length) return past
  const finished = rows.find((r) => r.t === d)
  if (finished && minuteOf(bar) >= (CLOSES[d] || 960)) return [...past, finished]       // after the close: the day's own bar
  return [...past, { t: d, o: seen[0].o, h: Math.max(...seen.map((b) => b.h)), l: Math.min(...seen.map((b) => b.l)), c: seen[seen.length - 1].c, v: seen.reduce((s, b) => s + b.v, 0) }]
}
const held = (bars) => ({ status: SOURCE_STATUS.AVAILABLE, bars, newestBarIsForming: false })

const defs = {}
beforeAll(async () => {
  await warmScriptLane()
  for (const [id, source] of [['own', OWN], ['other', OTHER]]) {
    const ok = await checkJs(source, { bars: CASES['5 minutes, a full day'].bars })
    expect(ok).toMatchObject({ ok: true })
    defs[id] = definitionFromScript({ source }, ok.meta, { id: `u_walk_${id}` })
  }
})
beforeEach(() => resetScriptColumns())

function chartAt(kase, rows, i) {
  const def = defs[kase.other ? 'other' : 'own'], bars = kase.bars.slice(0, i + 1), bar = bars[i]
  const frames = new Map([[frameKey('D', 'AMD'), held(daysAt(rows.AMD, bars, bar))],
    ...(kase.other ? [[frameKey('D', 'QQQ'), held(daysAt(rows.QQQ, kase.theirs, bar))], ['QQQ', held(kase.theirs.filter((b) => b.t <= bar.t))]] : [])])
  const supply = dailyReadSupplyFor(def, frames, 'AMD', kase.tf, {})
  const cols = computeFor(def, bars, {}, { tf: kase.tf, sym: 'AMD', symbol: { ticker: 'AMD', exchange: 'NASDAQ' }, newestBarIsForming: false,
    exchangeOf: () => null, secondary: frames, dailyFrame: supply.frame })
  expect(columnErrors(cols)).toEqual({})
  return KEYS.map((k) => (Number.isFinite(cols[k][i]) ? cols[k][i] : null))
}
/** The bars checked: the eve's last three (a cycle just after the open still judges them) and every bar of the day. */
const checked = (kase) => kase.bars.map((b, i) => i).filter((i) => dayOf(kase.bars[i]) === kase.day || i >= kase.bars.findIndex((b) => dayOf(b) === kase.day) - 3)

function theFixture() {
  const cases = {}
  for (const [name, kase] of Object.entries(CASES)) {
    const rows = { AMD: daily(kase.day, 40, 100), ...(kase.other ? { QQQ: daily(kase.day, 47, 300) } : {}) }
    const pack = (bars) => bars.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v])
    cases[name] = { tf: kase.tf, day: kase.day, program: kase.other ? 'other' : 'own', bars: pack(kase.bars), ...(kase.other ? { theirs: pack(kase.theirs) } : {}),
      daily: Object.fromEntries(Object.entries(rows).map(([s, r]) => [s, pack(r)])), chart: Object.fromEntries(checked(kase).map((i) => [i, chartAt(kase, rows, i)])) }
  }
  return { keys: KEYS, programs: { own: OWN, other: OTHER }, cases }
}

describe('a program that walks the daily bars by hand, on an intraday chart', () => {
  it("the committed fixture IS the chart's answer (regenerate with WRITE_DAILY_WALK=1)", () => {
    const got = JSON.parse(JSON.stringify(theFixture()))
    if (process.env.WRITE_DAILY_WALK === '1') fs.writeFileSync(FILE, `${JSON.stringify(got)}\n`)
    const want = JSON.parse(fs.readFileSync(FILE, 'utf8'))
    for (const [name, kase] of Object.entries(got.cases)) {
      for (const [i, row] of Object.entries(kase.chart)) expect(row, `${name}, bar ${i}`).toEqual(want.cases[name].chart[i])
    }
    expect(JSON.stringify(got) === JSON.stringify(want)).toBe(true)
  })

  it('the walk includes the day that is forming, and moves bar by bar through it', () => {
    const { cases } = JSON.parse(fs.readFileSync(FILE, 'utf8'))
    const kase = cases['5 minutes, a full day'], rows = Object.values(kase.chart).slice(3)
    expect(rows.every((r) => r[KEYS.indexOf('idx')] === kase.daily.AMD.length)).toBe(true)
    expect(new Set(rows.map((r) => r[0])).size).toBeGreaterThan(70)
    for (const c of Object.values(cases)) {
      const hot = Object.values(c.chart).map((r) => r[KEYS.indexOf('hot')])
      if (!c.theirs) expect(new Set(hot)).toEqual(new Set([0, 1]))         // CONTROL: the rule turns on somewhere in every case
    }
  })
})
