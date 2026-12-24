// ⭐⭐⭐ (2026-12-20, SEC-15 MEASURED on Deepvue) A DEEPVUE PROGRAM'S DAILY READ ON AN INTRADAY CHART IS THE DAY THE BAR
// IS INSIDE.
//
// ⚰️ The owner's ATR% Multiple Cloud (`tests/fixtures/authoring/deepvue_atr_cloud.js`, run here as written) reads a 50-day
// SMA and a 14-day ATR on daily bars on every chart. Read off Deepvue in the owner's Chrome (AMD, 5 minute and daily, the
// seven levels backed out to the SMA and ATR they came from): on the 5 minute chart the cloud steps at each day's open,
// and a past day carries THAT day's final values (Dec 17 12:50: SMA 496.20, the day's final 496.19; the morning's own
// close would have given 495.98). UCT drew the LAST FINISHED day there, so its cloud ran one day behind Deepvue's.
// Now a Deepvue daily read on an intraday chart is the day the bar is inside (`scriptReads.js::READ_INSIDE`), the forming
// day's so far; any other script's daily read is still the last finished day (CONTROL).
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { checkJs, definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { dailyReadSupplyFor } from './dailyReadSupply.js'
import { frameKey, projectFrameColumns } from './mtfProjection.js'
import { SOURCE_STATUS } from './secondaryBars.js'
import { parseReadKey, readKey, readTree } from './jsLane/scriptReads.js'
import './jsLane/install.js'

const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))
const PROGRAM = fs.readFileSync(path.resolve(globalThis.process.cwd(), '..', 'tests/fixtures/authoring/deepvue_atr_cloud.js'), 'utf8')
// the shape `script_server_lane.port_deepvue` writes for this program (its declarations line, the program with its
// container renamed, the one indicator() call)
const PORTED = `var __dvH = { name: "ATR% Multiple Cloud", pane: "price", timeframes: ["D"], symbols: [], reqs: { daily: { tf: "D", sym: null } } };
${PROGRAM.replace('globalThis.indicator = {', 'globalThis.__dvDef = {')}
indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));
`

// 70 weekdays of daily bars that move (so each day's SMA and ATR differ from the day before's)
const DAYS = []
for (let d = Date.UTC(2026, 8, 1); DAYS.length < 70; d += 86400000) {
  const wd = new Date(d).getUTCDay()
  if (wd !== 0 && wd !== 6) DAYS.push(new Date(d).toISOString().slice(0, 10))
}
const DAILY = DAYS.map((t, j) => {
  const c = 400 + 3 * j + 25 * Math.sin(j / 4)
  return { t, o: c - 4, h: c + 9 + (j % 5), l: c - 11 - (j % 3), c, v: 1e6 + j }
})
// the last three sessions as 5 minute bars (09:30..09:45 New York, EDT in September/October = UTC-4... and EST after)
const LAST3 = DAYS.slice(-3)
const etOffsetH = (iso) => (iso < '2026-11-01' ? 4 : 5)
const FIVE = []
for (const d of LAST3) {
  for (let k = 0; k < 4; k += 1) {
    const c = DAILY[DAYS.indexOf(d)].c - 2 + k
    FIVE.push({ t: Date.parse(`${d}T${String(9 + etOffsetH(d)).padStart(2, '0')}:30:00Z`) / 1000 + k * 300, o: c, h: c + 1, l: c - 1, c, v: 1000 })
  }
}
const dayOfBar = (i) => LAST3[Math.floor(i / 4)]

// the program's own arithmetic, on the daily bars up to and including day `j`: SMA 50 of the close and Wilder's ATR 14
function levelsAt(j, bars = DAILY) {
  const sma = bars.slice(j - 49, j + 1).reduce((s, b) => s + b.c, 0) / 50
  const tr = bars.map((b, i) => (i ? Math.max(b.h - b.l, Math.abs(b.h - bars[i - 1].c), Math.abs(b.l - bars[i - 1].c)) : b.h - b.l))
  let atr = tr.slice(0, 14).reduce((s, x) => s + x, 0) / 14
  for (let i = 14; i <= j; i += 1) atr = (atr * 13 + tr[i]) / 14
  return [7, 13].map((m) => (sma + Math.sqrt(sma * sma + 4 * m * atr * sma)) / 2)
}

const framesOf = (bars, forming = false) => new Map([[frameKey('D', 'AMD'), { status: SOURCE_STATUS.AVAILABLE, bars, newestBarIsForming: forming }]])
const ctx5 = (def, frames) => {
  const daily = dailyReadSupplyFor(def, frames, 'AMD', '5', {})
  return { tf: '5', sym: 'AMD', symbol: { ticker: 'AMD', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null,
    ...(daily && daily.frame ? { dailyFrame: daily.frame } : {}) }
}

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

async function stored(source, id) {
  const ok = await checkJs(source, { bars: FIVE })
  expect(ok).toMatchObject({ ok: true })
  return definitionFromScript({ source }, ok.meta, { id })
}

describe('a Deepvue daily read on an intraday chart', () => {
  it('⭐⭐⭐ THE FINDING: each 5 minute bar draws the cloud of ITS OWN day, as Deepvue does (the owner\'s script, as written)', async () => {
    const d = await stored(PORTED, 'u_dvatr')
    const cols = computeFor(d, FIVE, {}, ctx5(d, framesOf(DAILY)))
    expect(columnErrors(cols)).toEqual({})
    const l7 = vals(cols.l7)
    const l13 = vals(cols.l13)
    FIVE.forEach((_, i) => {
      const [w7, w13] = levelsAt(DAYS.indexOf(dayOfBar(i)))
      expect(l7[i], `l7[${i}] ${dayOfBar(i)}`).toBeCloseTo(w7, 6)
      expect(l13[i], `l13[${i}]`).toBeCloseTo(w13, 6)
    })
    // it steps at each day's open, and the day before's levels are a different number (not vacuous)
    expect(l7[3]).toBe(l7[0])
    expect(l7[4]).not.toBeCloseTo(l7[3], 3)
    expect(levelsAt(DAYS.length - 2)[0]).not.toBeCloseTo(levelsAt(DAYS.length - 1)[0], 3)
  })

  it('the forming day draws its values so far (Deepvue\'s live cloud moves with the day), never withheld', async () => {
    const d = await stored(PORTED, 'u_dvatr')
    const cols = computeFor(d, FIVE, {}, ctx5(d, framesOf(DAILY, true)))
    expect(columnErrors(cols)).toEqual({})
    const l7 = vals(cols.l7)
    expect(l7[FIVE.length - 1]).toBeCloseTo(levelsAt(DAYS.length - 1)[0], 6)
  })

  it('a day the daily bars do not hold draws nothing there, never an older day\'s cloud', async () => {
    const d = await stored(PORTED, 'u_dvatr')
    const cols = computeFor(d, FIVE, {}, ctx5(d, framesOf(DAILY.slice(0, -1))))
    const l7 = vals(cols.l7)
    expect(l7.slice(0, 8).every((v) => v !== null)).toBe(true)
    expect(l7.slice(8)).toEqual([null, null, null, null])
  })

  it('CONTROL: a script that is not Deepvue\'s still reads the LAST FINISHED day (no look-ahead for Pine or UCT scripts)', async () => {
    const src = `indicator({ timeframes: ['D'], outputs: { s: {} }, compute(bar) { return { s: bar.tfTa('D', 'sma', 'close', 50) } } })`
    const d = { id: 'u_plain', name: 'js', version: 1, compute: { kind: 'script', fn: 'script:u_plain', rev: 1, source: src, timeframes: ['D'] },
      outputs: [{ key: 's', type: 'line' }] }
    const cols = computeFor(d, FIVE, {}, ctx5(d, framesOf(DAILY)))
    expect(columnErrors(cols)).toEqual({})
    const s = vals(cols.s)
    const smaAt = (j) => DAILY.slice(j - 49, j + 1).reduce((a, b) => a + b.c, 0) / 50
    FIVE.forEach((_, i) => expect(s[i], `s[${i}]`).toBeCloseTo(smaAt(DAYS.indexOf(dayOfBar(i)) - 1), 6))
  })
})

describe('the inside read, rule by rule', () => {
  it('its key is a daily read (any symbol), or a weekly or monthly read of the chart\'s own symbol', () => {
    expect(readKey('', 'D', 'sma(close,50)', 0, true)).toBe('|D|sma(close,50)|now')
    expect(parseReadKey('|D|sma(close,50)|now')).toMatchObject({ base: '|D|close', tf: 'D', back: 0, inside: true })
    expect(parseReadKey('|D|close|now')).toMatchObject({ base: '|D|close', inside: true })
    expect(parseReadKey('|W|close|now')).toMatchObject({ base: '|W|close', tf: 'W', inside: true })
    expect(parseReadKey('|M|ema(close,10)|now')).toMatchObject({ base: '|M|close', tf: 'M', inside: true })
    expect(parseReadKey('SPY|D|close|now')).toMatchObject({ base: 'SPY|D|close', sym: 'SPY', inside: true })
    expect(parseReadKey('SPY|W|close|now')).toBe(null)
    expect(parseReadKey('|60|close|now')).toBe(null)
    expect(parseReadKey('|D|close|3')).not.toHaveProperty('inside')
    expect(readTree('', 'D', 'close', 0, true)).toMatchObject({ type: 'tf', value: 'D', inside: true })
    expect(readTree('', 'D', 'close')).not.toHaveProperty('inside')
  })

  it('the projection: inside picks the period the bar is in (the forming one too); the default the last closed one', () => {
    const chart = FIVE.slice(8)                    // the last day's bars
    const col = { v: DAILY.map((_, j) => j) }
    const closed = projectFrameColumns(DAILY, col, 'D', chart, '5', { newestFinal: true })
    const inside = projectFrameColumns(DAILY, col, 'D', chart, '5', { newestFinal: false, inside: true })
    expect(vals(closed.columns.v)).toEqual([68, 68, 68, 68])
    expect(vals(inside.columns.v)).toEqual([69, 69, 69, 69])
    expect(inside.stale).toBe(false)
  })
})

// ⭐⭐ (2026-12-20, SEC-06) seven of the 63 community scripts walk another read's OWN bars: five of them `daily.series` on an
// intraday chart (an ADR max entry, a big daily-change display, a position sizer, floor pivots, an intraday trend tool).
// It was given only at the chart's own timeframe, so `daily.series.close[daily.index - 1]` threw on a 5 minute chart.
const WALKS = `var __dvH = { name: "Walks the days", pane: "price", timeframes: ["D"], symbols: [], reqs: { daily: { tf: "D", sym: null } } };
globalThis.__dvDef = {
  name: 'Walks the days',
  panel: 'overlay',
  outputs: { pdc: { type: 'line', color: '#FFFFFF', label: 'Prior day close' }, idx: { type: 'line', color: '#FF0000', label: 'Day index' },
    span: { type: 'line', color: '#00FF00', label: 'Days held' }, tday: { type: 'line', color: '#0000FF', label: 'Day time' } },
  resolve: () => ({ daily: { timeframe: '1D', gaps: 'raw' } }),
  compute: (bar) => {
    const d = bar.tf('daily');
    if (d.index < 1) return { pdc: null, idx: null, span: null, tday: null };
    return { pdc: d.series.close[d.index - 1], idx: d.index, span: d.series.time.length, tday: d.time };
  },
};
indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));`

describe('a Deepvue program walks the daily bars on an intraday chart (SEC-06)', () => {
  it('⭐⭐ THE CASE: daily.index is the day the bar is inside, and daily.series holds every daily bar', async () => {
    const d = await stored(WALKS, 'u_dvwalk')
    const cols = computeFor(d, FIVE, {}, ctx5(d, framesOf(DAILY)))
    expect(columnErrors(cols)).toEqual({})
    const idx = vals(cols.idx)
    const pdc = vals(cols.pdc)
    FIVE.forEach((_, i) => {
      const j = DAYS.indexOf(dayOfBar(i))
      expect(idx[i], `idx[${i}]`).toBe(j)
      expect(pdc[i], `pdc[${i}]`).toBeCloseTo(DAILY[j - 1].c, 9)
      expect(vals(cols.tday)[i]).toBe(Date.parse(`${DAYS[j]}T00:00:00Z`))
    })
    expect(vals(cols.span)[0]).toBe(DAILY.length)
    expect(pdc[4]).not.toBeCloseTo(pdc[3], 3)               // a new day reads a new prior close (not vacuous)
  })

  it('a day the daily bars do not hold has no index (the program sees -1 and draws nothing there)', async () => {
    const d = await stored(WALKS, 'u_dvwalk')
    const cols = computeFor(d, FIVE, {}, ctx5(d, framesOf(DAILY.slice(0, -1))))
    expect(columnErrors(cols)).toEqual({})
    expect(vals(cols.idx).slice(8)).toEqual([null, null, null, null])
    expect(vals(cols.idx)[7]).toBe(DAILY.length - 2)
  })

  it('its keys are daily reads only (another symbol\'s too, 2026-12-22)', () => {
    expect(parseReadKey('|D|close|raw')).toMatchObject({ base: '|D|close', tf: 'D', field: 'close', raw: true })
    expect(parseReadKey('|D|index|raw')).toMatchObject({ field: 'index', raw: true })
    expect(parseReadKey('|D|time|raw')).toMatchObject({ field: 'time', raw: true })
    expect(parseReadKey('SPY|D|close|raw')).toMatchObject({ base: 'SPY|D|close', sym: 'SPY', field: 'close', raw: true })
    for (const bad of ['|W|close|raw', 'SPY|W|close|raw', '|D|sma(close,5)|raw', '|D|bogus|raw']) expect(parseReadKey(bad)).toBe(null)
  })
})

// ⭐⭐ (2026-12-21, MEASURED on Deepvue) ANOTHER SYMBOL'S DAILY READ IS THE DAY THE BAR IS INSIDE, as the chart's own
// daily read is (SEC-15). An AMD 5 minute chart's bar.symbol('spy') at '1D', gaps 'raw', read SPY's SAME-DAY close:
// 719.14 on Thu 12-17 10:35 AM (SPY's 12-17 close) and 727.39 on Fri 12-18 10:55 AM (the 12-18 close), while AMD's own
// daily read on those bars was AMD's same-day close (507.18, 512.84). UCT read the LAST COMPLETED day there, one day behind.
// (A weekly or monthly read of the chart's symbol is the period the bar is inside too; jsLaneWeeksOnDays.test.js.)
describe('another symbol\'s daily read in a Deepvue program, on an intraday chart', () => {
  const portOf = (name, header, resolve, compute, outs) => `var __dvH = { name: "${name}", pane: "own", ${header} };
globalThis.__dvDef = { name: '${name}', panel: 'separate', params: {},
  outputs: { ${outs.map((k) => `${k}: { type: 'line' }`).join(', ')} },
  resolve: () => (${resolve}),
  compute: (bar) => (${compute}) };
indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));
`
  // eight sessions of 5 minute bars, 09:30..09:45 New York
  const LAST8 = DAYS.slice(-8)
  const FIVE8 = []
  for (const d of LAST8) {
    for (let k = 0; k < 4; k += 1) {
      const c = DAILY[DAYS.indexOf(d)].c - 2 + k
      FIVE8.push({ t: Date.parse(`${d}T${String(9 + etOffsetH(d)).padStart(2, '0')}:30:00Z`) / 1000 + k * 300, o: c, h: c + 1, l: c - 1, c, v: 1000 })
    }
  }
  const dayOf8 = (i) => LAST8[Math.floor(i / 4)]

  it('⭐⭐ another symbol\'s daily read is that symbol\'s day the bar is inside, its helpers too', async () => {
    const SPY = DAILY.map((b, j) => ({ ...b, c: 600 + 2 * j + 10 * Math.cos(j / 3), o: 600, h: 700, l: 500 }))
    const src = portOf('Spy daily', 'timeframes: ["D"], symbols: ["SPY"], reqs: { spy: { tf: "D", sym: "SPY", gaps: "raw" } }',
      "{ spy: { symbol: 'SPY', timeframe: '1D', gaps: 'raw' } }", "{ sc: bar.symbol('spy').close, ss: bar.symbol('spy').ta.sma('close', 5) }", ['sc', 'ss'])
    const d = await stored(src, 'u_dvspyd')
    // SPY at the chart's own timeframe too (a declared symbol is read there as well), and its daily bars
    const SPY5 = FIVE8.map((b) => ({ ...b, c: b.c + 200, o: b.o + 200, h: b.h + 200, l: b.l + 200 }))
    const frames = new Map([...framesOf(DAILY), [frameKey('D', 'SPY'), { status: SOURCE_STATUS.AVAILABLE, bars: SPY, newestBarIsForming: false }],
      ['SPY', { status: SOURCE_STATUS.AVAILABLE, bars: SPY5 }]])
    const cols = computeFor(d, FIVE8, {}, { ...ctx5(d, frames), secondary: frames })
    expect(columnErrors(cols)).toEqual({})
    expect(Object.keys(cols)).toContain('sc')            // computed, not pending
    const sc = vals(cols.sc), ss = vals(cols.ss)
    FIVE8.forEach((_, i) => {
      const j = DAYS.indexOf(dayOf8(i))
      expect(sc[i], `sc[${i}] ${dayOf8(i)}`).toBeCloseTo(SPY[j].c, 6)
      expect(ss[i], `ss[${i}]`).toBeCloseTo(SPY.slice(j - 4, j + 1).reduce((s, b) => s + b.c, 0) / 5, 6)
    })
  })
})
