// ⭐⭐ (2026-12-20) A WEEKLY OR MONTHLY READ ON AN INTRADAY CHART IS COMPUTED ON THE DAILY BARS.
//
// ⚰️ A Deepvue weekly EMA cloud (community 284, run as written) on a 5 minute chart read weeks RESAMPLED from the chart's
// own 5 minute bars: a week closed on its last 5 minute bar (not the official close; the post-market's with extended
// hours on) and the EMA began where the chart's history did. Deepvue (and TradingView) read real weekly bars. Now the
// read is computed on the symbol's daily bars, the official closes, and placed on the day each chart bar is inside: on a
// daily chart each day shows the last COMPLETED week, so every 5 minute bar shows the last completed week, as before.
//
// ✅ MEASURED ON DEEPVUE 2026-12-21 (do not flip this to "the week the bar is inside"): community 284 run as written on
// a GME 1 minute chart, Monday 21 Dec 2:59 PM, read weekly EMA 8 / 9 = 23.68 / 23.74. Computed from GME's official daily
// closes: the last COMPLETED week gives 23.68 / 23.74 (to the cent); the week the bar is inside (with Monday's 20.32)
// gives 22.94 / 23.06. A chart's OWN DAILY read below a day is the other way, the day the bar is inside (SEC-15).
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { checkJs, definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { dailyReadSupplyFor, dailyReadNeeds } from './dailyReadSupply.js'
import { frameKey } from './mtfProjection.js'
import { SOURCE_STATUS } from './secondaryBars.js'
import './jsLane/install.js'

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
// the official weekly closes, and the EMA 3 of the weeks completed before `iso`'s week (Pine's: an SMA seed)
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

describe('a weekly read on an intraday chart', () => {
  it('⭐⭐ THE CASE: each 5 minute bar reads the last completed week, from the OFFICIAL daily closes, with every week held', async () => {
    const d = await stored(WEEKLY('W'), 'u_wkdays')
    const cols = computeFor(d, FIVE, {}, ctx5(d, framesOf(DAILY)))
    expect(columnErrors(cols)).toEqual({})
    const wc = vals(cols.wc)
    const e8 = vals(cols.e8)
    FIVE.forEach((_, i) => {
      const cl = weeksBefore(dayOfBar(i))
      expect(wc[i], `wc[${i}] ${dayOfBar(i)}`).toBeCloseTo(cl[cl.length - 1], 9)
      expect(e8[i], `e8[${i}]`).toBeCloseTo(ema3(cl), 9)
    })
    // the six sessions span a week boundary, so the value steps there (not vacuous)
    expect(new Set(wc).size).toBe(2)
  })

  it('the chart fetches the daily bars for it (a script declaring W asks for the symbol\'s daily bars below a day)', async () => {
    const d = await stored(WEEKLY('W'), 'u_wkdays')
    expect(dailyReadNeeds(d, 'NVDA', {})).toEqual(['NVDA'])
  })

  it('a monthly read is the last completed month, from the daily bars', async () => {
    const d = await stored(WEEKLY('M'), 'u_mndays')
    const cols = computeFor(d, FIVE, {}, ctx5(d, framesOf(DAILY)))
    expect(columnErrors(cols)).toEqual({})
    const want = [...DAILY].reverse().find((b) => b.t.slice(0, 7) < dayOfBar(0).slice(0, 7)).c
    expect(vals(cols.wc)[0]).toBeCloseTo(want, 9)
  })

  it('CONTROL: with no daily bars handed it reads weeks resampled from the chart\'s own bars, as before (too few here)', async () => {
    const d = await stored(WEEKLY('W'), 'u_wkdays')
    const cols = computeFor(d, FIVE, {}, ctx5(d, null))
    const wc = vals(cols.wc)
    // the one completed week the 5 minute bars hold closes on its last 5 minute bar, 0.37 under the official close
    const last = wc.filter((x) => x !== null)
    if (last.length) expect(last[last.length - 1]).not.toBeCloseTo(weeksBefore(dayOfBar(FIVE.length - 1)).slice(-1)[0], 2)
    expect(vals(cols.e8).every((x) => x === null)).toBe(true)
  })
})
