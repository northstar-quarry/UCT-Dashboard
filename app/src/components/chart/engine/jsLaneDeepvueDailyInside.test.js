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
  it('its key is a daily read only, allowed where the declared read is', () => {
    expect(readKey('', 'D', 'sma(close,50)', 0, true)).toBe('|D|sma(close,50)|now')
    expect(parseReadKey('|D|sma(close,50)|now')).toMatchObject({ base: '|D|close', tf: 'D', back: 0, inside: true })
    expect(parseReadKey('|D|close|now')).toMatchObject({ base: '|D|close', inside: true })
    expect(parseReadKey('|W|close|now')).toBe(null)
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
