// ⭐⭐ (2026-12-21, rig P5712) bar.trade.enter(side, { flat: 'session' }) closes ON the regular session's last bar. A script
// that looked for its exit with exitBar === bar.index never saw a session close (it was told on the bar after, with exitBar
// the bar before): exits went unmarked, a hand-kept stop went stale and no entry was taken for the rest of the month. The
// last bar is known by the clock (its span reaches the close: 16:00, or 13:00 on a half day, 2026-12-22); the newest bar,
// which may be forming, never closes; a session whose last bars are missing is told on the bar after (the fallback).
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'

let Q
beforeAll(async () => { Q = await loadSandbox() })
const ET = (mo, d, hh, mm) => Date.UTC(2026, mo, d, hh + 5, mm) / 1000          // January and late November: UTC-5
const flat = (cs) => cs.map((c) => [c, c + 0.2, c - 0.2, c])
const REASON = { session: 1, stop: 2, exit: 3, target: 4, time: 5 }
// per bar: seen = the idiom (trades(1)[0].exitBar === bar.index); told = bar.trade.last set; xb / px / why of that last
const run = (stamps, ohlc, enterOn, opts, extra = '') => {
  const bars = stamps.map((t, i) => ({ t, o: ohlc[i][0], h: ohlc[i][1], l: ohlc[i][2], c: ohlc[i][3], v: 10 }))
  const src = `indicator({ outputs: { seen: { type: 'value' }, told: { type: 'value' }, xb: { type: 'value' }, px: { type: 'value' },
      why: { type: 'value' }, open: { type: 'value' }, sk: { type: 'value' } }, compute(bar) {
    ${extra}
    if (${JSON.stringify(enterOn)}.includes(bar.index)) bar.trade.enter('long', ${opts})
    const t1 = bar.trade.trades(1)[0], L = bar.trade.last
    return { seen: t1 && t1.exitBar === bar.index ? 1 : 0, told: L ? 1 : 0, xb: L ? L.exitBar : null, px: L ? L.exit : null,
      why: L ? ${JSON.stringify(REASON)}[L.reason] : null, open: bar.trade.open ? 1 : 0, sk: bar.trade.stats().skipped } } })`
  const r = runScript(Q, src, { bars, inputs: {} })
  if (r.error) throw new Error(JSON.stringify(r.error))
  const col = (k) => Array.from(r.columns[k], (v) => (Number.isFinite(v) ? v : null))
  return { seen: col('seen'), told: col('told'), xb: col('xb'), px: col('px'), why: col('why'), open: col('open'), sk: col('sk') }
}
// Mon 5 Jan: 15:50, 15:55 regular; 16:00, 16:05 after hours; Tue 6 Jan: 09:25 pre-market, 09:30, 09:35 regular
const S5 = [ET(0, 5, 15, 50), ET(0, 5, 15, 55), ET(0, 5, 16, 0), ET(0, 5, 16, 5), ET(0, 6, 9, 25), ET(0, 6, 9, 30), ET(0, 6, 9, 35)]
const C5 = [100, 101, 90, 80, 70, 95, 96]
const FLAT = "{ flat: 'session' }"

describe("bar.trade.enter flat: 'session' closes ON the session's last bar", () => {
  it('THE CASE: told on the 15:55 bar itself, so exitBar === bar.index there and nowhere else', () => {
    const r = run(S5, flat(C5), [0], FLAT)
    expect(r.seen).toEqual([0, 1, 0, 0, 0, 0, 0])
    expect(r.told).toEqual([0, 1, 0, 0, 0, 0, 0])
    expect([r.xb[1], r.px[1], r.why[1]]).toEqual([1, 101, REASON.session])
    expect(r.open).toEqual([1, 0, 0, 0, 0, 0, 0])
  })
  it('CONTROL: without flat the trade is held after hours and overnight, and no close is told', () => {
    const r = run(S5, flat(C5), [0], '{}')
    expect(r.told).toEqual([0, 0, 0, 0, 0, 0, 0])
    expect(r.open).toEqual([1, 1, 1, 1, 1, 1, 1])
  })
  it('a regular-hours-only chart: the same bar', () => {
    const r = run([ET(0, 5, 15, 50), ET(0, 5, 15, 55), ET(0, 6, 9, 30), ET(0, 6, 9, 35)], flat([100, 101, 95, 96]), [0], FLAT)
    expect(r.seen).toEqual([0, 1, 0, 0])
    expect(r.why[1]).toBe(REASON.session)
  })
  it.each([
    ['15-minute', [ET(0, 5, 15, 30), ET(0, 5, 15, 45), ET(0, 5, 16, 0)]],
    ['hourly on the clock hour (extended hours)', [ET(0, 5, 14, 0), ET(0, 5, 15, 0), ET(0, 5, 16, 0)]],
    ['hourly from the open (regular hours)', [ET(0, 5, 14, 30), ET(0, 5, 15, 30), ET(0, 6, 9, 30)]],
  ])('%s: the bar whose span reaches 16:00', (_name, stamps) => {
    const r = run(stamps, flat([100, 101, 90]), [0], FLAT)
    expect(r.seen).toEqual([0, 1, 0])
    expect([r.xb[1], r.px[1], r.why[1]]).toEqual([1, 101, REASON.session])
  })
  it('the NEWEST bar may be forming: a 15:55 bar that is the last one closes nothing', () => {
    const r = run(S5.slice(0, 2), flat(C5.slice(0, 2)), [0], FLAT)
    expect(r.told).toEqual([0, 0])
    expect(r.open).toEqual([1, 1])
  })
  // ⭐ (2026-12-22) a half day with its extended-hours bars: the 13:00 to 16:00 bars are still bar.session.regular (the
  // clock's read), but the exchange closed at 13:00. The trade was held through them to Monday, and an entry on them taken
  const HALF = [ET(10, 27, 12, 50), ET(10, 27, 12, 55), ET(10, 27, 13, 0), ET(10, 27, 13, 5), ET(10, 30, 9, 30)]
  const HALF_C = [100, 101, 90, 80, 95]
  it("THE HALF DAY (Fri 27 Nov, 13:00 close): told ON the 12:55 bar, at its close, never at an after-13:00 print", () => {
    const r = run(HALF, flat(HALF_C), [0], FLAT)
    expect(r.told).toEqual([0, 1, 0, 0, 0])
    expect([r.xb[1], r.px[1], r.why[1]]).toEqual([1, 101, REASON.session])
    expect(r.seen).toEqual([0, 1, 0, 0, 0])
    expect(r.open).toEqual([1, 0, 0, 0, 0])
  })
  it('THE HALF DAY: an entry on its 13:00 bar is skipped (after the close), as on a full day after 16:00', () => {
    const r = run(HALF, flat(HALF_C), [2], FLAT)
    expect(r.open).toEqual([0, 0, 0, 0, 0])
    expect(r.sk).toEqual([0, 0, 1, 1, 1])
  })
  it('THE HALF DAY: nor an entry after 13:00 at a price other than the close (the session test, not the last-bar one)', () => {
    const ohlc = flat(HALF_C); ohlc[3] = [82, 82.5, 79.5, 80]
    const r = run(HALF, ohlc, [3], "{ flat: 'session', price: 82 }")
    expect(r.open).toEqual([0, 0, 0, 0, 0])
    expect(r.sk).toEqual([0, 0, 0, 1, 1])
  })
  it("THE HALF DAY, its 12:55 bar missing: told on the 13:00 bar, recorded on 12:50 at its close (the fallback)", () => {
    const stamps = [ET(10, 27, 12, 45), ET(10, 27, 12, 50), ET(10, 27, 13, 0), ET(10, 27, 13, 5), ET(10, 30, 9, 30)]
    const r = run(stamps, flat(HALF_C), [0], FLAT)
    expect(r.told).toEqual([0, 0, 1, 0, 0])
    expect([r.xb[2], r.px[2], r.why[2]]).toEqual([1, 101, REASON.session])
  })
  it('CONTROL: the same clock on a full day (Fri 20 Nov) is regular to 16:00: no close at 12:55, the 13:00 entry taken', () => {
    const FULL = [ET(10, 20, 12, 50), ET(10, 20, 12, 55), ET(10, 20, 13, 0), ET(10, 20, 13, 5), ET(10, 23, 9, 30)]
    expect(run(FULL, flat(HALF_C), [0], FLAT).told).toEqual([0, 0, 0, 0, 1])
    expect(run(FULL, flat(HALF_C), [2], FLAT).open).toEqual([0, 0, 1, 1, 0])
  })
  it('a half day on a regular-hours-only chart: the 12:55 bar, the same', () => {
    const r = run([ET(10, 27, 12, 50), ET(10, 27, 12, 55), ET(10, 30, 9, 30), ET(10, 30, 9, 35)], flat([100, 101, 95, 96]), [0], FLAT)
    expect(r.told).toEqual([0, 1, 0, 0])
    expect([r.xb[1], r.px[1], r.why[1]]).toEqual([1, 101, REASON.session])
  })
  it("FALLBACK: a session whose last bars are missing (Mon 5 Jan ends at 15:45) is told on the bar after, recorded on its last bar", () => {
    const stamps = [ET(0, 5, 15, 40), ET(0, 5, 15, 45), ET(0, 6, 9, 30), ET(0, 6, 9, 35)]
    const r = run(stamps, flat([100, 101, 95, 96]), [0], FLAT)
    expect(r.told).toEqual([0, 0, 1, 0])
    expect([r.xb[2], r.px[2], r.why[2]]).toEqual([1, 101, REASON.session])   // the 15:45 close, never the Tuesday open
    expect(r.seen).toEqual([0, 0, 0, 0])                                       // why the contract says: read bar.trade.last
  })
  it('a stop the last bar reaches is taken first, at the stop', () => {
    const ohlc = flat(C5); ohlc[0] = [100, 100.2, 99.8, 100]; ohlc[1] = [100, 100.5, 98.5, 101]
    const r = run(S5, ohlc, [0], "{ flat: 'session', stop: 99 }")
    expect([r.xb[1], r.px[1], r.why[1]]).toEqual([1, 99, REASON.stop])
  })
  it("an exit at the last bar's open is taken ahead of the session close", () => {
    const ohlc = flat(C5); ohlc[0] = [100, 100.2, 99.8, 100]; ohlc[1] = [100.5, 101.2, 100.3, 101]
    const r = run(S5, ohlc, [0], FLAT, 'if (bar.index === 1) bar.trade.exit({ price: bar.open })')
    expect([r.xb[1], r.px[1], r.why[1]]).toEqual([1, 100.5, REASON.exit])
  })
  it("no flat entry fills at the last bar's close (counted as skipped); CONTROL: without flat it is taken", () => {
    const r = run(S5, flat(C5), [1], FLAT)
    expect(r.sk[1]).toBe(1)
    expect(r.open).toEqual([0, 0, 0, 0, 0, 0, 0])
    const c = run(S5, flat(C5), [1], '{}')
    expect(c.sk[1]).toBe(0)
    expect(c.open[1]).toBe(1)
  })
})
