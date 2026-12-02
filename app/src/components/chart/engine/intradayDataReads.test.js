// app/src/components/chart/engine/intradayDataReads.test.js
//
// ─── ⭐⭐ E1 (2026-12-02) — UCT DATA ON A CHART BELOW A DAY: VIX, BREADTH, FRED AND MY: AS THE PRIOR SESSION ──────
//
// The 2026-12-01/02 sweeps: VIX, UCT breadth, FRED and a member's own series (`MY:`) failed on every intraday chart.
// U-DAILY (E107) already read the `@event` / `USI` data reads INSIDE a daily read (`tf(sym(<read>, close), 'D')`) as
// the last finished day; the `bars`-venue reads and the member's own series were excluded. They are daily series like
// SPY's daily bars, so they take the same road: fetched on the daily frame, their feed's freshness marked
// (`dailyReadSupply.js::freshDailySeries`, the daily chart's H10 rule), and shown on each intraday bar as the PRIOR
// finished session's value, never today's unfinished one. Outside a daily read they keep their refusal by name.
import { describe, it, expect } from 'vitest'
import { interpret, DATA_LATE_CODE } from './ast/interpret.js'
import { sentenceFor } from './ast/sentence.js'
import { frameKey } from './mtfProjection.js'
import { dailyReadSupplyFor, dailyReadNeeds } from './dailyReadSupply.js'
import { SOURCE_STATUS } from './secondaryBars.js'
import { gateTree } from '../builder/authoring/applyPatch'

const S = (name) => ({ type: 'series', name })
const TF = (value, child) => ({ type: 'tf', value, args: [child] })
const SYM = (value, child = S('close')) => ({ type: 'sym', value, args: [child] })
const O = (name, ...args) => ({ type: 'op', name, args })

// THREE SESSIONS of four 5 minute bars (09:30..09:45 New York), Monday 12 to Wednesday 14 January 2026
const DAYS = ['2026-01-12', '2026-01-13', '2026-01-14']
const CHART = []
for (const d of DAYS) {
  for (let k = 0; k < 4; k += 1) {
    const t = Date.parse(`${d}T14:30:00Z`) / 1000 + k * 300
    CHART.push({ t, o: 200, h: 201, l: 199, c: 200 + CHART.length, v: 1000 })
  }
}
const FRAME_DAYS = ['2026-01-07', '2026-01-08', '2026-01-09', '2026-01-12', '2026-01-13', '2026-01-14']
const dailyOf = (base) => FRAME_DAYS.map((t, j) => ({ t, o: base + j, h: base + j + 1, l: base + j - 1, c: base + j, v: 1 }))
const OWN = dailyOf(100)          // the chart symbol's daily bars
const VIX = dailyOf(20)           // CBOE:VIX daily closes 20..25: Friday 9th = 22, Monday 12th = 23, Tuesday 13th = 24, Wed = 25
const entry = (bars, extra = {}) => ({ status: SOURCE_STATUS.AVAILABLE, bars, newestBarIsForming: true, ...extra })
const each = (a, b, c) => [a, a, a, a, b, b, b, b, c, c, c, c]
const defOf = (ast) => ({ id: 'd', compute: { kind: 'ast', ast }, plots: [{ key: 'value', style: 'line' }],
  meta: { formulaDataReads: [] } })

function computeOn(chart, ast, vixEntry = entry(VIX), opts = {}) {
  const def = defOf(ast)
  const frames = new Map([[frameKey('D', 'AAPL'), entry(OWN)], [frameKey('D', 'CBOE:VIX'), vixEntry]])
  const supply = dailyReadSupplyFor(def, frames, 'AAPL', '5')
  expect(supply && supply.frame, 'the daily supply is in hand').toBeTruthy()
  return Array.from(interpret(ast, chart, {}, undefined, undefined, { tf: '5', frames: { D: supply.frame }, ...opts }))
}

describe('a bars-venue data read inside a daily read on an intraday chart', () => {
  const VIX_D = TF('D', SYM('CBOE:VIX'))

  it('is fetched on the daily frame like any symbol a daily read names', () => {
    expect(dailyReadNeeds(defOf(VIX_D), 'AAPL')).toEqual(['AAPL', 'CBOE:VIX'])
  })

  it('⭐ each intraday bar shows the PRIOR finished session\'s VIX close, never today\'s', () => {
    // Monday shows Friday (22), Tuesday Monday (23), Wednesday Tuesday (24); Wednesday's own 25 is never shown
    const got = computeOn(CHART, VIX_D)
    expect(got).toEqual(each(22, 23, 24))
    expect(got).not.toContain(25)
  })

  it('⭐ NO LOOK-AHEAD: bar by bar on the chart up to that bar equals the whole series', () => {
    const tree = O('-', S('close'), TF('D', SYM('CBOE:VIX')))
    const whole = computeOn(CHART, tree)
    for (let i = 0; i < CHART.length; i++) {
      const upTo = computeOn(CHART.slice(0, i + 1), tree)
      expect(upTo[i], `bar ${i}`).toBe(whole[i])
    }
  })

  it('⛔ a late feed is withheld and named (data:late), never the last value carried as if current', () => {
    // the feed last updated Monday 12th and Tuesday's value was due: Tuesday 13th on is late
    const late = entry(VIX, { freshness: { rule: 'daily', lastUpdated: '2026-01-12', nextDue: '2026-01-13', lateFrom: '2026-01-13' } })
    const sink = new Map()
    const got = computeOn(CHART, VIX_D, late, { chartClockSink: sink })
    expect(got.slice(0, 8)).toEqual(each(22, 23, 24).slice(0, 8))   // Monday and Tuesday read Friday and Monday
    for (const v of got.slice(8)) expect(Number.isNaN(v)).toBe(true)  // Wednesday would read Tuesday's late value
    const fresh = computeOn(CHART, VIX_D, entry(VIX, { freshness: { rule: 'daily', lastUpdated: '2026-01-14', nextDue: '2026-01-15', lateFrom: '2026-01-15' } }))
    expect(fresh).toEqual(each(22, 23, 24))                            // CONTROL: a fresh feed draws every bar
    expect(typeof DATA_LATE_CODE).toBe('string')
  })

  it('the read-back says it is the last finished day', () => {
    expect(sentenceFor(VIX_D, {})).toMatch(/as of the last finished day/)
  })
})

describe('the patch gate below a day', () => {
  const codeOf = (fn) => { try { fn(); return null } catch (e) { return e && e.code } }
  const FIFTEEN = { tf: '15', symbol: 'AAPL' }
  for (const t of ['CBOE:VIX', 'UCTA10', 'FRED:BAMLC0A0CM', 'MY:OWN_ENTRIES']) {
    it(`${t}: admitted inside a daily read, refused outside it with the way in`, () => {
      expect(codeOf(() => gateTree(TF('D', SYM(t)), {}, 'value', FIFTEEN)), t).toBe(null)
      expect(codeOf(() => gateTree(SYM(t), {}, 'value', FIFTEEN)), t).toBe('tree:data-read')
    })
  }
  it('CONTROL: on a daily chart the bare read is admitted as before', () => {
    expect(codeOf(() => gateTree(SYM('CBOE:VIX'), {}, 'value', { tf: 'D', symbol: 'AAPL' }))).toBe(null)
  })
})
