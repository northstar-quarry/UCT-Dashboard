// ⭐⭐ (2026-12-20, set N N189 / N496 / N574; reworked 2026-12-21) `bar.ta.marketCycle()`: the follow-through-day cycle as ONE
// tested machine in which every state has an exit. The first cut was driven six times on three ideas: 16 of 18 builds wrote
// their own machine, and the two that called it sat in 'rally' for five years (an attempt past `maxDay` had no way out).
// Every path below is worked out by hand in the comment beside it: each transition, each exit, and a control for each.
import { beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'

let Q
beforeAll(async () => { Q = await loadSandbox() })

const day = (i) => new Date(Date.UTC(2026, 0, 5) + i * 86400000).toISOString().slice(0, 10)
/** bars from closes: high = close + up, low = close - 0.5, volume 100 unless `vols[i]` says otherwise */
const make = (closes, vols = {}, { up = 0.5, dates = null } = {}) => closes.map((c, i) => ({
  t: dates ? dates[i] : day(i), o: c, h: c + up, l: c - 0.5, c, v: vols[i] ?? 100 }))
const CODE = { correction: 1, rally: 2, uptrend: 3, pressure: 4 }
const EV = ['correction', 'day1', 'ftd', 'ftdWaived', 'failed', 'lapsed', 'recovered', 'pressure', 'distDay']
const src = (opts, head = '', pre = '') => `indicator({ name: 'mc', pane: 'own', ${head}
  outputs: { st: { type: 'value' }, ev: { type: 'value' }, day: { type: 'value' }, d1: { type: 'value' }, low: { type: 'value' },
    lowBar: { type: 'value' }, ftdBar: { type: 'value' }, high: { type: 'value' }, dc: { type: 'value' }, ch: { type: 'value' } },
  compute(bar) { ${pre}
    const m = bar.ta.marketCycle(${opts})
    if (m.distributionBars.length !== m.distributionCount) throw new Error('the list and the count disagree')
    bar.state.lists = bar.state.lists ?? []; bar.state.lists.push(m.distributionBars.join('.'))
    if (bar.isLast) bar.label('lists', bar.index, bar.close, bar.state.lists.join('|').slice(-190))
    let ev = 0; ${JSON.stringify(EV)}.forEach((k, i) => { if (m[k] === true) ev += 1 << i; else if (m[k] !== false) throw new Error(k + ' is not a boolean') })
    return { st: ${JSON.stringify(CODE)}[m.state], ev, day: m.daysInRally, d1: m.day1Bar, low: m.rallyLow, lowBar: m.rallyLowBar,
      ftdBar: m.ftdBar, high: m.high, dc: m.distributionCount, ch: m.lastChange } } })`
const run = (bars, opts = '', extra = {}, head = '', pre = '') => {
  const r = runScript(Q, src(opts, head, pre), { bars, inputs: {}, ...extra })
  if (r.error) throw new Error(JSON.stringify(r.error))
  const c = (k) => Array.from(r.columns[k], (v) => (Number.isFinite(v) ? v : null))
  const ev = c('ev')
  const out = { st: c('st'), day: c('day'), d1: c('d1'), low: c('low'), lowBar: c('lowBar'), ftdBar: c('ftdBar'), high: c('high'), dc: c('dc'), ch: c('ch'),
    on: (name) => ev.map((e, i) => ((e >> EV.indexOf(name)) & 1 ? i : -1)).filter((i) => i >= 0), drawings: r.drawings }
  return out
}
const { correction: COR, rally: RAL, uptrend: UP, pressure: PRS } = CODE

// PATH A. Highs are close + 0.5, lows close - 0.5.
//  0-9   100..109: the high is 109.5, so a correction needs a low of 109.5 * 0.92 = 100.74 or less
//  10    104 (low 103.5): not yet           11   100 (low 99.5): CORRECTION, a down close so no day 1
//  12    96 on volume 120 (-4%): a distribution day        13  93        14  91 (low 90.5: the low of the decline)
//  15    92: the first up close, DAY 1, rally low 90.5 set on bar 14
//  16    92.5 day 2      17  94 (+1.62% on volume 130) day 3: too early      18  95.5 (+1.60% on volume 150) day 4: FOLLOW-THROUGH
//  19    95.7: the high since the low is 96.2, 8% under it is 88.5, so NO new correction (109.5 is behind the low)
//  20    95.3 on volume 160 (-0.42%): a distribution day, the first of this uptrend
//  21    90 (low 89.5 < 90.5): the rally low is UNDERCUT, back to correction      22  90.5: a new day 1, rally low 89.5
const A = [100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 104, 100, 96, 93, 91, 92, 92.5, 94, 95.5, 95.7, 95.3, 90, 90.5]
const A_VOL = { 12: 120, 17: 130, 18: 150, 20: 160 }

describe('bar.ta.marketCycle: the cycle on one hand-worked path', () => {
  it('opens in an uptrend, corrects at 8% under the high, and day 1 is the first up close with the low of the decline', () => {
    const m = run(make(A, A_VOL))
    expect(m.st.slice(0, 11)).toEqual(Array(11).fill(UP))
    expect(m.ftdBar[10]).toBe(null)                        // an uptrend no follow-through day began
    expect(m.on('correction')).toEqual([11, 21])
    expect(m.st.slice(11, 15)).toEqual([COR, COR, COR, COR])
    expect([m.low[14], m.day[14], m.d1[14]]).toEqual([null, null, null])   // no rally yet: nothing of a rally is answered
    expect(m.on('day1')).toEqual([15, 22])
    expect([m.st[15], m.day[15], m.d1[15], m.low[15], m.lowBar[15]]).toEqual([RAL, 1, 15, 90.5, 14])
    expect(m.high[15]).toBe(109.5)                         // the high this correction is measured from
  })
  it('a strong day on more volume is a follow-through day on day 4, and not on day 3', () => {
    const m = run(make(A, A_VOL))
    expect([m.st[17], m.day[17]]).toEqual([RAL, 3])
    expect(m.on('ftd')).toEqual([18])
    expect([m.st[18], m.ftdBar[18], m.day[18], m.ch[18]]).toEqual([UP, 18, 4, 18])
    expect(m.on('ftdWaived')).toEqual([])
  })
  it('⛔ still more than 8% under the OLD high the bar after: one decline is one correction, and the day count runs on', () => {
    const m = run(make(A, A_VOL))
    expect([m.st[19], m.st[20]]).toEqual([UP, UP])
    expect([m.day[19], m.day[20]]).toEqual([5, 6])
    expect(m.high[19]).toBe(96.2)                          // the high since the low, not 109.5
    expect(m.ftdBar[20]).toBe(18)
  })
  it('the distribution list starts empty at the follow-through day', () => {
    const m = run(make(A, A_VOL))
    expect(m.on('distDay')).toEqual([12, 20])
    expect([m.dc[12], m.dc[17], m.dc[18], m.dc[19], m.dc[20]]).toEqual([1, 1, 0, 0, 1])
  })
  it('undercutting the rally low ends the uptrend, and the next up close is a new day 1 with the new low', () => {
    const m = run(make(A, A_VOL))
    expect(m.on('failed')).toEqual([21])
    expect([m.st[21], m.ftdBar[21], m.low[21]]).toEqual([COR, null, null])
    expect([m.st[22], m.day[22], m.low[22], m.lowBar[22], m.ch[22]]).toEqual([RAL, 1, 89.5, 21, 22])
  })
  it('options: minDay 3 confirms on day 3; a higher gain refuses both; volume false waives the volume test', () => {
    expect(run(make(A, A_VOL), '{ minDay: 3 }').on('ftd')).toEqual([17])
    expect(run(make(A, A_VOL), '{ gain: 1.7 }').on('ftd')).toEqual([])
    expect(run(make(A, { ...A_VOL, 18: 90 })).on('ftd')).toEqual([])          // CONTROL: day 4, +1.6%, on LESS volume
    expect(run(make(A, { ...A_VOL, 18: 90 }), '{ volume: false }').on('ftd')).toEqual([18])
  })
})

describe('bar.ta.marketCycle: every state has an exit', () => {
  // PATH B (a new correction from the uptrend's own high, the rally low never touched). Path A to its follow-through day on 18,
  // then 98, 101, 104, 107, 110 (high 110.5; 8% under is 101.66), 105 (low 104.5: no), 101 (low 100.5: CORRECTION, and 100.5
  // is far above the rally low 90.5, so nothing 'failed'), 102: day 1 of a new attempt whose low is 100.5.
  const B = [...A.slice(0, 19), 98, 101, 104, 107, 110, 105, 101, 102]
  it('uptrend -> correction on a new 8% decline from the uptrend\'s high, with the old rally low intact', () => {
    const m = run(make(B, A_VOL))
    expect(m.st.slice(18, 25)).toEqual(Array(7).fill(UP))
    expect(m.high[24]).toBe(110.5)
    expect([m.st[25], m.on('correction'), m.on('failed')]).toEqual([COR, [11, 25], []])
    expect([m.st[26], m.day[26], m.low[26], m.lowBar[26]]).toEqual([RAL, 1, 100.5, 25])
  })
  // PATH C (a rally attempt that fails). Path A to day 2 on bar 16 (92.5), then bar 17 = 91.5 with a low of 90.0 forced under
  // the rally low 90.5 but closing DOWN: back to correction, no day 1. Bar 18 = 92: day 1 again, low 90.0 from bar 17.
  // CONTROL: the same bar 17 with a low of 90.6 (above 90.5) is day 3 of the same attempt.
  it('rally -> correction when the rally low is undercut, and the count starts again at 1', () => {
    const bars = make([...A.slice(0, 17), 91.5, 92])
    bars[17].l = 90.0
    const m = run(bars)
    expect([m.st[17], m.on('failed'), m.on('correction')]).toEqual([COR, [17], [11]])   // an attempt failing is no NEW correction
    expect([m.st[18], m.day[18], m.d1[18], m.low[18], m.lowBar[18]]).toEqual([RAL, 1, 18, 90.0, 17])
    bars[17].l = 90.6
    const c = run(bars)
    expect([c.st[17], c.day[17], c.on('failed')]).toEqual([RAL, 3, []])
  })
  it('a bar that undercuts the rally low and closes up is itself the new day 1', () => {
    const bars = make([...A.slice(0, 17), 93])
    bars[17].l = 90.0
    const m = run(bars)
    expect([m.st[17], m.day[17], m.low[17], m.on('failed'), m.on('day1')]).toEqual([RAL, 1, 90.0, [17], [15, 17]])
  })
  // PATH D (the latest day). Path A to day 1 on bar 15 (92), then 92.2, 92.4, 92.6, 92.8 (days 2-5, none strong), 93, 92.9, 93.1.
  // With maxDay 5 the attempt LAPSES on bar 19 (day 5, unconfirmed): back to correction. Bar 20 is an up close but no down
  // close has come since the lapse: no day 1. Bar 21 closes down. Bar 22 closes up: day 1, the low still 90.5.
  // CONTROL: with no maxDay the same bars are days 2..8 of the one attempt.
  const D = [...A.slice(0, 16), 92.2, 92.4, 92.6, 92.8, 93, 92.9, 93.1]
  it('rally -> correction when maxDay passes with no follow-through day, and day 1 then needs a down close first', () => {
    const m = run(make(D), '{ maxDay: 5 }')
    expect([m.st[18], m.day[18]]).toEqual([RAL, 4])
    expect([m.st[19], m.on('lapsed'), m.low[19]]).toEqual([COR, [19], null])
    expect([m.st[20], m.st[21]]).toEqual([COR, COR])
    expect([m.st[22], m.day[22], m.low[22], m.on('day1')]).toEqual([RAL, 1, 90.5, [15, 22]])
    const c = run(make(D))
    expect([c.st[22], c.day[22], c.on('lapsed')]).toEqual([RAL, 8, []])
  })
  it('a follow-through day after maxDay is not one', () => {
    // bar 20 = 94.3 (+1.62% on more volume) is day 6: a follow-through day with no maxDay, nothing with maxDay 5
    const closes = [...D.slice(0, 20), 94.3], vols = { 20: 150 }
    expect(run(make(closes, vols)).on('ftd')).toEqual([20])
    expect(run(make(closes, vols), '{ maxDay: 5 }').on('ftd')).toEqual([])
  })
  // PATH E (recovered). highLen 10, highs = close + 0.2. Bars 0-2 = 100 (high 100.2; 8% under is 92.18). Bar 3 = 90 (low 89.5):
  // correction. Bar 4 = 90.5: day 1. Then +0.5 a day (about 0.55%, never a follow-through day): bar k closes 90 + 0.5 (k - 3).
  // Bar 12 closes 94.5: the ten bars before it (2..11) still hold bar 2's high 100.2. Bar 13 closes 95: the ten bars before
  // it are 3..12, whose highest high is bar 12's 94.7 < 95: RECOVERED, an uptrend no follow-through day began.
  // CONTROL: with highLen 252 bar 13 is day 10 of the attempt.
  const E = [100, 100, 100, ...Array.from({ length: 13 }, (_, k) => 90 + 0.5 * k)]
  it('rally -> uptrend with no follow-through day once the close is above every high of the highLen bars before it', () => {
    const m = run(make(E, {}, { up: 0.2 }), '{ highLen: 10 }')
    expect([m.st[3], m.st[4], m.st[12], m.day[12]]).toEqual([COR, RAL, RAL, 9])
    expect(m.on('recovered')).toEqual([13])
    expect([m.st[13], m.ftdBar[13], m.on('ftd'), m.low[13]]).toEqual([UP, null, [], 89.5])
    expect([m.st[14], m.st[15], m.on('correction')]).toEqual([UP, UP, [3]])
    const c = run(make(E, {}, { up: 0.2 }))
    expect([c.st[13], c.day[13], c.on('recovered')]).toEqual([RAL, 10, []])
  })
  it('correction -> uptrend the same way when no attempt is running (after a lapse, with no down close)', () => {
    // maxDay 4: the attempt of bar 4 lapses on bar 7 (day 4); every later close is up, so no day 1; bar 13 recovers
    const m = run(make(E, {}, { up: 0.2 }), '{ highLen: 10, maxDay: 4 }')
    expect([m.on('lapsed'), m.st.slice(7, 13)]).toEqual([[7], Array(6).fill(COR)])
    expect([m.st[13], m.on('recovered'), m.day[13], m.d1[13]]).toEqual([UP, [13], null, null])
  })
})

// ⭐⭐ (2026-12-22, rig N496: six builds of six) THE MEMBER'S OWN END OF THE UPTREND. "Keep it on until the rally low is
// undercut" was built from the state, which also ends on a new decline from the uptrend's high: the helper had no way to say
// the one exit the member named. exit: 'rallyLow' is that way, for an uptrend a follow-through day began and no other.
describe("bar.ta.marketCycle: exit 'rallyLow', the member's own end of a confirmed uptrend", () => {
  // PATH B2. Path B to bar 25 (101, low 100.5: 8% under the uptrend's high 110.5, the rally low 90.5 untouched), then 102, 95,
  // 90 (bar 28, low 89.5 < 90.5: the rally low is UNDERCUT). By default bar 25 is a correction and bar 26 a new day 1 with the
  // low 100.5; with exit 'rallyLow' the uptrend of bar 18 runs on to bar 27 on its own low and ends on bar 28, 'failed'.
  const B2 = [...A.slice(0, 19), 98, 101, 104, 107, 110, 105, 101, 102, 95, 90]
  it('the uptrend a follow-through day began outlasts a new 8% decline and ends where its rally low is undercut', () => {
    const m = run(make(B2, A_VOL), "{ exit: 'rallyLow' }")
    expect(m.st.slice(18, 28)).toEqual(Array(10).fill(UP))
    expect([m.low[25], m.lowBar[25], m.ftdBar[25], m.low[27], m.ftdBar[27]]).toEqual([90.5, 14, 18, 90.5, 18])
    expect([m.st[28], m.on('correction'), m.on('failed'), m.on('ftd')]).toEqual([COR, [11, 28], [28], [18]])
  })
  it("CONTROL: with no exit option, and with exit 'any', the same bars correct on the decline as before", () => {
    for (const opts of ['', "{ exit: 'any' }", '{ exit: null }']) {
      const m = run(make(B2, A_VOL), opts)
      expect([m.st[25], m.on('correction'), m.on('failed')]).toEqual([COR, [11, 25], [27]])   // 27: the NEW attempt's low 100.5 undercut
      expect([m.st[26], m.low[26], m.lowBar[26]]).toEqual([RAL, 100.5, 25])
    }
  })
  it('an uptrend no follow-through day began still corrects on the decline: the opening one, and a recovered one', () => {
    // the opening uptrend of path A (no rally low at all) corrects on bar 11 as ever
    expect(run(make(B2, A_VOL), "{ exit: 'rallyLow' }").on('correction')[0]).toBe(11)
    // path E recovers on bar 13 with no follow-through day; then 100, 104 (high 104.2, 8% under is 95.86), 95 (low 94.5, far
    // above the old low 89.5): a new correction on bar 18, with the option and without
    const E2 = [100, 100, 100, ...Array.from({ length: 13 }, (_, k) => 90 + 0.5 * k), 100, 104, 95]
    for (const opts of ["{ highLen: 10, exit: 'rallyLow' }", '{ highLen: 10 }']) {
      const m = run(make(E2, {}, { up: 0.2 }), opts)
      expect([m.on('recovered'), m.ftdBar[17], m.st[17], m.st[18], m.on('correction'), m.on('failed')]).toEqual([[13], null, UP, COR, [3, 18], []])
    }
  })
  it('any other word for the exit is refused by name', () => {
    expect(() => runScript(Q, src("{ exit: 'low' }"), { bars: make(A), inputs: {} })).toThrow(/marketCycle: exit is 'any' or 'rallyLow', got "low"/)
  })
})

// ⭐⭐ (2026-12-22, the drive of exit 'rallyLow') THE COUNT GOES ON UNDER A SIGNAL. With the option the cycle kept no count while
// the signal was on, so no later decline could start one and, in a rising market, the first signal stayed on for years. The
// signal now has two ends (its own low undercut, or the next follow-through day taking over), and its low has a name of its own.
describe("bar.ta.marketCycle: the signal's low, and the new count under a signal that is still on", () => {
  const FULL = ['state', 'daysInRally', 'day1Bar', 'rallyLow', 'rallyLowBar', 'ftdBar', 'lastChange', 'signalLow', 'signalLowBar', 'newCount', 'distributionCount', ...EV]
  const answers = (bars, opts = '') => { const r = runScript(Q, `indicator({ outputs: { x: { type: 'value' } }, compute(bar) { const m = bar.ta.marketCycle(${opts}); bar.alert(JSON.stringify([${FULL.map((k) => `m.${k}`).join(', ')}])); return { x: 1 } } })`, { bars, inputs: {} })
    return bars.map((_, i) => Object.fromEntries(JSON.parse(r.alerts[i].join('')).map((v, k) => [FULL[k], v]))) }
  const LOW = "{ exit: 'rallyLow' }", on = (m, k) => m.flatMap((x, i) => (x[k] ? [i] : []))
  // PATH B3. Path B to bar 25 (101, low 100.5: 8% under the high 110.5), then a whole new count: 102 (bar 26, day 1), 103, 104,
  // 106 on volume (bar 29, day 4, +1.92%: a follow-through day), 108, and 100 (bar 31, low 99.5 under the NEW low 100.5; the
  // first signal's low, 90.5, was never touched).
  const B3 = [...A.slice(0, 19), 98, 101, 104, 107, 110, 105, 101, 102, 103, 104, 106, 108, 100], VOL3 = { ...A_VOL, 29: 200 }

  it('⭐ a later decline of the stated depth starts a new count, and its follow-through day takes the signal over', () => {
    const m = answers(make(B3, VOL3), LOW)
    expect(m.slice(18, 31).map((x) => x.state)).toEqual(Array(13).fill('uptrend'))          // never off in between
    expect(m[24].newCount).toBe(null)
    expect(m[25].newCount).toEqual({ state: 'correction', daysInRally: null, day1Bar: null, rallyLow: 100.5, rallyLowBar: 25, correction: true, day1: false, failed: false, lapsed: false })
    expect(m[26].newCount).toEqual({ state: 'rally', daysInRally: 1, day1Bar: 26, rallyLow: 100.5, rallyLowBar: 25, correction: false, day1: true, failed: false, lapsed: false })
    expect([m[28].newCount.daysInRally, m[29].newCount]).toEqual([3, null])
    expect([on(m, 'day1'), on(m, 'ftd')]).toEqual([[15, 26], [18, 29]])
    // to bar 28 the answer is the first signal's; from bar 29 the new one's
    expect([m[28].rallyLow, m[28].ftdBar, m[28].day1Bar, m[28].daysInRally]).toEqual([90.5, 18, 15, 14])
    expect([m[29].rallyLow, m[29].rallyLowBar, m[29].ftdBar, m[29].day1Bar, m[29].daysInRally]).toEqual([100.5, 25, 29, 26, 4])
  })
  it('⭐ and it ends where the NEW low is undercut, with the first low never touched: no signal outlives the one after it', () => {
    const m = answers(make(B3, VOL3), LOW)
    expect([m[30].state, m[31].state, on(m, 'failed'), on(m, 'correction')]).toEqual(['uptrend', 'correction', [31], [11, 31]])
    expect(Math.min(...make(B3).slice(18).map((b) => b.l))).toBeGreaterThan(90.5)
  })
  it('CONTROL: a new count with no follow-through day leaves the first signal on: its attempt fails, it recovers, or it runs on', () => {
    const quiet = answers(make(B3, A_VOL), LOW)                                             // bar 29 on no more volume: no follow-through day
    expect([on(quiet, 'ftd'), quiet[31].state, quiet[31].rallyLow, on(quiet, 'failed')]).toEqual([[18], 'uptrend', 90.5, []])
    expect(quiet[31].newCount).toMatchObject({ state: 'correction', rallyLow: 99.5, rallyLowBar: 31, failed: true, correction: false })
    // a close above every high of the last 10 bars ends the count (bar 29): the signal, its low and its first day are as before
    const up = answers(make([...B3.slice(0, 27), 107, 110, 112], A_VOL), "{ exit: 'rallyLow', highLen: 10 }")
    expect([up[28].newCount.state, up[29].newCount, up[29].state, up[29].rallyLow, up[29].ftdBar, up[29].recovered]).toEqual(['rally', null, 'uptrend', 90.5, 18, false])
  })
  it("the count is the default's own: with exit 'any' the same bars have the same day 1, the same follow-through days and the same lows", () => {
    const any = answers(make(B3, VOL3)), held = answers(make(B3, VOL3), LOW)
    for (const k of ['day1', 'ftd', 'distDay']) expect(on(held, k), k).toEqual(on(any, k))
    for (let i = 25; i < 29; i++) expect([held[i].newCount.state, held[i].newCount.daysInRally], `bar ${i}`).toEqual([any[i].state, any[i].daysInRally])
    expect(any.every((x) => x.newCount === null)).toBe(true)
  })
  it('a distribution day of the signal is not forgotten when a count under it ends', () => {
    // two distribution days (bars 20, 22) after the follow-through day; the count of bar 25 recovers on bar 27 (highLen 5)
    const C = [...A.slice(0, 19), 99, 98, 110, 109, 110, 105, 101, 102, 112], V = { ...A_VOL, 20: 200, 22: 200 }
    const m = answers(make(C, V), "{ exit: 'rallyLow', highLen: 5, distGain: 50 }")
    expect([m[26].newCount.state, m[27].newCount, m[23].distributionCount, m[27].distributionCount]).toEqual(['rally', null, 2, 2])
  })
  it('⭐ signalLow is given exactly while a signal is on, on either exit: not in the attempt, not in an uptrend no follow-through day began', () => {
    const lows = (m) => m.map((x) => x.signalLow)
    const any = answers(make(B3, VOL3)), held = answers(make(B3, VOL3), LOW)
    expect(lows(any)).toEqual([...Array(18).fill(null), ...Array(7).fill(90.5), ...Array(4).fill(null), 100.5, 100.5, null])
    expect(lows(held)).toEqual([...Array(18).fill(null), ...Array(11).fill(90.5), 100.5, 100.5, null])
    expect([held[17].rallyLow, held[18].signalLowBar, held[29].signalLowBar]).toEqual([90.5, 14, 25])
    // path E recovers on bar 13 with no follow-through day: rallyLow is still the attempt's, signalLow is nobody's
    const e = answers(make([100, 100, 100, ...Array.from({ length: 13 }, (_, k) => 90 + 0.5 * k)], {}, { up: 0.2 }), '{ highLen: 10 }')
    expect([e[13].state, e[13].rallyLow !== null, e[13].signalLow]).toEqual(['uptrend', true, null])
  })
  it('no later bar changes an earlier answer', () => {
    const whole = answers(make(B3, VOL3), LOW)
    for (let n = 24; n < B3.length; n++) expect(answers(make(B3.slice(0, n), VOL3), LOW)).toEqual(whole.slice(0, n))
  })
})

// ⭐⭐ (2026-12-22) `on` and `off`: nine of nine written programs misread the fields above. Each path is asked with both exits, and
// both must answer the same.
describe('bar.ta.marketCycle: on and off, the same whatever the exit is', () => {
  const said = (bars, extra = {}, more = '', head = '') => {
    const [any, held] = ["'any'", "'rallyLow'"].map((e) => {
      const r = runScript(Q, `indicator({ ${head} outputs: { x: { type: 'value' } }, compute(bar) { const m = bar.ta.marketCycle({ exit: ${e}${more} }); bar.alert(JSON.stringify([m.on, m.off, m.failed, m.ftd])); return { x: 1 } } })`, { bars, inputs: {}, ...extra })
      const m = bars.map((_, i) => JSON.parse(r.alerts[i].join('')))
      expect(m.every((x) => x.every((v) => typeof v === 'boolean'))).toBe(true)
      return Object.fromEntries(['on', 'off', 'failed', 'ftd'].map((k, j) => [k, m.flatMap((x, i) => (x[j] ? [i] : []))]))
    })
    expect([any.on, any.off]).toEqual([held.on, held.off])
    return { ...any, heldFailed: held.failed }
  }
  const from = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i)
  // path A to bar 21 (follow-through day 18, rally low 90.5 undercut on bar 21), day 1 again on bar 22 with the low 89.5, then 91,
  // 91.5 and 93 (bar 25, day 4, +1.64% on volume 200: a follow-through day), 92, and 89 (bar 27, low 88.5: undercut again)
  const AGAIN = [...A, 91, 91.5, 93, 92, 89], AGAIN_VOL = { ...A_VOL, 25: 200 }
  const LATER = [...A.slice(0, 19), 98, 101, 104, 107, 110, 105, 101, 102]   // a new 8% decline on bar 25 (low 100.5), day 1 on bar 26

  it('⭐ on from the follow-through day until its rally low is undercut, off on that bar only, and on again at the next one', () => {
    const m = said(make(AGAIN, AGAIN_VOL))
    expect([m.ftd, m.on, m.off]).toEqual([[18, 25], [...from(18, 20), 25, 26], [21, 27]])
  })
  it('a low AT the rally low is not under it', () => {
    const m = said(make([...A.slice(0, 19), 91, 90.9], A_VOL))                              // lows 90.5 (at it) and 90.4 (under it)
    expect([m.on, m.off]).toEqual([[18, 19], [20]])
  })
  it('⭐ a later correction that has not undercut it leaves it on, and the undercut after it is the off', () => {
    const m = said(make([...LATER, 95, 90], A_VOL))                                         // bar 27 low 94.5: the new attempt fails; bar 28 low 89.5
    expect([m.on, m.off]).toEqual([from(18, 27), [28]])
    expect([m.failed, m.heldFailed]).toEqual([[27], [28]])                                  // `failed` is about the count, and moves with `exit`
  })
  it("⭐ the later correction's own follow-through day takes it over: the new low ends it, the old one untouched", () => {
    const m = said(make([...LATER, 103, 104, 106, 108, 100], { ...A_VOL, 29: 200 }))        // follow-through day 29; bar 31 low 99.5 under 100.5
    expect([m.ftd, m.on, m.off]).toEqual([[18, 29], from(18, 30), [31]])
    // CONTROL: bar 29 on no more volume is no follow-through day, so the first low (90.5) still holds it on
    const same = said(make([...LATER, 103, 104, 106, 108, 100], A_VOL))
    expect([same.ftd, same.on, same.off]).toEqual([[18], from(18, 31), []])
  })
  it('CONTROL: a rally attempt that fails, or a recovery with no follow-through day, is neither', () => {
    const fails = said(make([...A.slice(0, 17), 90], A_VOL))                                // bar 17 low 89.5 under the attempt's low 90.5
    expect([fails.failed, fails.on, fails.off]).toEqual([[17], [], []])
    const recovers = said(make([100, 100, 100, ...Array.from({ length: 13 }, (_, k) => 90 + 0.5 * k)], {}, { up: 0.2 }), {}, ', highLen: 10')
    expect([recovers.on, recovers.off]).toEqual([[], []])
  })
  it('a bar the named symbol has no bar for changes neither, and never repeats an off', () => {
    const bars = make(AGAIN, AGAIN_VOL), gap = [20, 22]                                     // the undercut of bar 21 stands between them
    const FIELD = { o: 'o', h: 'h', l: 'l', c: 'c', v: 'v' }
    const reads = { symbols: ['SPY'], timeframes: [], read: (key) => { const [t, , f] = String(key).split('|'); return { v: t === 'SPY' ? bars.map((b, i) => (gap.includes(i) ? null : b[FIELD[f[0]]])) : [] } } }
    const m = said(make(AGAIN.map(() => 50)), { reads }, ", symbol: 'SPY'", "symbols: ['SPY'],")
    expect([m.on.slice(0, 3), m.off[0], m.on.includes(20), m.off.includes(22)]).toEqual([[18, 19, 20], 21, true, false])
  })
})

describe('bar.ta.marketCycle: distribution days and an uptrend under pressure', () => {
  // PATH F. Bar 0 = 100. Odd bars 1, 3, .. 11 close 0.5% down on volume 200 (the bar before: 100): six distribution days.
  // Even bars close flat on volume 100. The sixth (bar 11) puts the uptrend UNDER PRESSURE; flat on volume 100 from there.
  // Bar 1's day is 25 bars old on bar 26: five live, back to 'uptrend'. The whole slide is 3%, no correction.
  const F = [100]
  for (let i = 1; i <= 30; i++) F.push(i <= 11 && i % 2 === 1 ? +(F[i - 1] * 0.995).toFixed(4) : F[i - 1])
  const F_VOL = { 1: 200, 3: 200, 5: 200, 7: 200, 9: 200, 11: 200 }
  it('six live distribution days put the uptrend under pressure, and it is over when one expires by age', () => {
    const m = run(make(F, F_VOL))
    expect(m.on('distDay')).toEqual([1, 3, 5, 7, 9, 11])
    expect(m.dc.slice(9, 12)).toEqual([5, 5, 6])
    expect([m.st[10], m.st[11], m.on('pressure'), m.ch[11]]).toEqual([UP, PRS, [11], 11])
    expect([m.st[25], m.dc[25], m.st[26], m.dc[26], m.ch[26]]).toEqual([PRS, 6, UP, 5, 26])
    expect(m.drawings.find((d) => d.id === 'lists').props.text.split('|').slice(-5)[0]).toBe('3.5.7.9.11')   // the live bars
    expect(m.on('correction')).toEqual([])
  })
  it('options: distMax 5 is under pressure one distribution day sooner; distLen 10 lets them go sooner', () => {
    expect(run(make(F, F_VOL), '{ distMax: 5 }').on('pressure')).toEqual([9])
    // with distLen 10 at most five of them are ever within ten bars (bars 3..11 on bar 11, bar 1 gone on bar 11)
    const m = run(make(F, F_VOL), '{ distLen: 10 }')
    expect([m.dc[10], m.dc[11], m.on('pressure')]).toEqual([5, 5, []])
  })
  it('CONTROL: a small loss on more volume, or a real loss on less volume, is no distribution day', () => {
    const closes = [100, 99.85, 99.85, 99.35, 99.35]      // bar 1: -0.15% on volume 200; bar 3: -0.5% on volume 90
    expect(run(make(closes, { 1: 200, 3: 90 })).on('distDay')).toEqual([])
    expect(run(make(closes, { 1: 200, 3: 90 }), '{ distPct: 0.1 }').on('distDay')).toEqual([1])
  })
  it('a distribution day is dropped once the close is 5% above its own close', () => {
    // bar 1 closes 99.5 on volume 200; 5% above is 104.475: bar 4 (104.4) keeps it, bar 5 (104.5) drops it
    const closes = [100, 99.5, 101, 103, 104.4, 104.5]
    const m = run(make(closes, { 1: 200 }))
    expect(m.dc).toEqual([0, 1, 1, 1, 1, 0])
    expect(run(make(closes, { 1: 200 }), '{ distGain: 3 }').dc).toEqual([0, 1, 1, 0, 0, 0])   // 99.5 * 1.03 = 102.485
    expect(run(make(closes, { 1: 200 }), '{ distGain: null }').dc).toEqual([0, 1, 1, 1, 1, 1])
  })
  it('under pressure -> correction: the 8% decline exits it like any uptrend', () => {
    const closes = [...F.slice(0, 13), 91]                // bar 13: low 90.5, 8% under the high 100.5 is 92.46
    const m = run(make(closes, F_VOL))
    expect([m.st[12], m.st[13], m.on('correction')]).toEqual([PRS, COR, [13]])
  })
})

describe('bar.ta.marketCycle: the market, read off another symbol', () => {
  // The chart's own bars are flat at 50 (no cycle of their own). SPY's bars are path A with one chart bar SPY has no bar for
  // put in after bar 16, so SPY's bars 17.. sit on chart bars 18..: the follow-through day lands on chart bar 19, still day 4.
  const own = make(Array(24).fill(50))
  const spy = make(A, A_VOL)
  const at = (f) => { const col = spy.map((b) => b[f]); col.splice(17, 0, null); return col }
  const reads = { symbols: ['SPY'], timeframes: [], read: (key) => { const [t, , f] = String(key).split('|'); return { v: t === 'SPY' ? at(f[0]) : [] } } }
  it('symbol: runs on that symbol\'s bars at the chart\'s bar indexes, and a bar it lacks changes nothing', () => {
    const m = run(own, "{ symbol: 'SPY' }", { reads }, "symbols: ['SPY'],")
    expect(m.on('correction')).toEqual([11, 22])
    expect(m.on('day1')).toEqual([15, 23])
    expect([m.st[16], m.day[16], m.st[17], m.day[17], m.st[18], m.day[18]]).toEqual([RAL, 2, RAL, 2, RAL, 3])
    expect([m.on('ftd'), m.day[19], m.low[19], m.lowBar[19]]).toEqual([[19], 4, 90.5, 14])
    expect(m.on('distDay')).toEqual([12, 21])
  })
  it('CONTROL: without the option the same script reads the chart\'s own flat bars, an uptrend with no events', () => {
    const m = run(own, '', { reads }, "symbols: ['SPY'],")
    expect(m.st).toEqual(Array(24).fill(UP))
    expect(m.on('correction').concat(m.on('day1'), m.on('ftd'))).toEqual([])
  })
  it('a symbol the indicator does not declare is refused by name; a check run (no reads) answers the opening state', () => {
    expect(() => runScript(Q, src("{ symbol: 'QQQ' }", "symbols: ['SPY'],"), { bars: own, inputs: {}, reads })).toThrow(/marketCycle\(\{ symbol: 'QQQ' \}\) is not declared/)
    const m = run(own, "{ symbol: 'SPY' }", {}, "symbols: ['SPY'],")
    expect([m.st[23], m.on('correction')]).toEqual([UP, []])
  })
})

describe('the worked example handed to the writer (capability-marketcycle)', () => {
  const BANK = JSON.parse(fs.readFileSync(path.resolve(globalThis.process.cwd(), '..', 'api/data/js_capability_examples.json'), 'utf8'))
  const SRC = BANK.programs.find((p) => p.id === 'capability-marketcycle').source
  const own = make(Array(23).fill(50)), spy = make(A, A_VOL)
  // (the setting's default stays declared beside the member's choice, so the host supplies both)
  const reads = (ticker) => ({ symbols: [...new Set(['SPY', ticker])], timeframes: [], read: (key) => { const [t, , f] = String(key).split('|'); return { v: t === ticker ? spy.map((b) => b[f[0]]) : [] } } })
  const col = (r, k) => Array.from(r.columns[k], (v, i) => (v ? i : -1)).filter((i) => i >= 0)
  it('reads the index the setting names: every asked part is there (markers, background, legend state, table, alerts)', () => {
    const r = runScript(Q, SRC, { bars: own, inputs: {}, reads: reads('SPY') })
    expect(r.error).toBeFalsy()
    expect([col(r, 'd1'), col(r, 'ftd'), col(r, 'dist')]).toEqual([[15, 22], [18], [12, 20]])   // path A, off SPY's bars
    expect(Array.from(r.columns.state)).toEqual([...Array(11).fill(3), 1, 1, 1, 1, 2, 2, 2, 3, 3, 3, 1, 2])
    expect(col(r, 'press')).toEqual([])
    expect(r.alerts[18]).toEqual(['SPY: follow-through day on day 4 of the rally attempt'])
    expect([r.alerts[11], r.alerts[21]]).toEqual([['SPY: in a correction'], ['SPY: in a correction']])
    const cells = r.drawings.find((d) => d.cells).cells.map((c) => c.props.text)
    expect(cells).toEqual(['Market (SPY)', 'Rally attempt', 'In this state', '0 bars', 'Rally attempt day', '1', 'Rally low', '89.50',
      'Distribution days', '1 live, 6 is pressure'])
  })
  it('the member picks another index in the setting, and the member\'s numbers are the options', () => {
    const r = runScript(Q, SRC, { bars: own, inputs: { index: 'QQQ', minDay: 3 }, reads: reads('QQQ') })
    expect(col(r, 'ftd')).toEqual([17])
    expect(r.alerts[17]).toEqual(['QQQ: follow-through day on day 3 of the rally attempt'])
  })
})

describe('bar.ta.marketCycle: waiving the volume test, and bad options', () => {
  // path A with bar 18's volume at 90 (less than bar 17's 130): day 4, +1.6%, no follow-through day by volume
  const vols = { ...A_VOL, 18: 90 }
  it('waive: a named series drops the volume test on its bars only', () => {
    const pre = "bar.set('soft', bar.index === 18 ? 1 : 0);"
    const m = run(make(A, vols), "{ waive: 'soft' }", {}, '', pre)
    expect([m.on('ftd'), m.on('ftdWaived')]).toEqual([[18], [18]])
    const c = run(make(A, vols), "{ waive: 'soft' }", {}, '', "bar.set('soft', bar.index === 17 ? 1 : 0);")
    expect(c.on('ftd')).toEqual([])                        // CONTROL: waived on another bar
    const v = run(make(A, A_VOL), "{ waive: 'soft' }", {}, '', pre)
    expect([v.on('ftd'), v.on('ftdWaived')]).toEqual([[18], []])   // volume was higher: nothing was waived
  })
  it("waive 'halfDay': the exchange's 13:00 closes (the day after Thanksgiving)", () => {
    const dates = A.map((_, i) => new Date(Date.UTC(2026, 10, 27) + (i - 18) * 86400000).toISOString().slice(0, 10))
    expect(dates[18]).toBe('2026-11-27')
    const m = run(make(A, vols, { dates }), "{ waive: 'halfDay' }")
    expect([m.on('ftd'), m.on('ftdWaived')]).toEqual([[18], [18]])
    expect(run(make(A, vols, { dates: A.map((_, i) => day(i)) }), "{ waive: 'halfDay' }").on('ftd')).toEqual([])   // CONTROL: full days
  })
  it('a bad option is refused by its own name', () => {
    const bad = (o) => () => runScript(Q, src(o), { bars: make(A), inputs: {} })
    expect(bad('{ pct: -1 }')).toThrow(/marketCycle: pct is a number of 0 or more/)
    expect(bad('{ correction: 8 }')).toThrow(/marketCycle has no option 'correction': it takes symbol, pct, highLen/)
    expect(bad('{ minDay: 4, maxDay: 3 }')).toThrow(/marketCycle needs a whole number of at least 4/)
    expect(bad('{ waive: 7 }')).toThrow(/waive is 'halfDay' or the name of a series/)
  })
})

describe('bar.ta.marketCycle: no state lasts for good', () => {
  // 12 seeded walks of 3,000 daily bars (drift 0.03%, daily moves about 1.1%, volume around 1,000,000 +/- 40%), one fixed
  // generator so the numbers are the same on every run. Longest stays measured on them: correction 9 / 13 bars, rally 49 / 19,
  // uptrend 194, pressure 47 (defaults / maxDay 15 with a 60 bar high). The first cut sat in 'rally' for 1,403 of 1,505 real
  // daily bars with a maxDay.
  const walk = (seed, n = 3000) => {
    let x = seed >>> 0
    const rnd = () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 4294967296 }
    const gauss = () => { let s = 0; for (let k = 0; k < 6; k++) s += rnd(); return (s - 3) * Math.SQRT2 }
    const out = []; let c = 100
    for (let i = 0; i < n; i++) {
      const o = c; c = Math.max(1, c * (1 + 0.0003 + 0.011 * gauss()))
      const h = Math.max(o, c) * (1 + 0.004 * rnd()), l = Math.min(o, c) * (1 - 0.004 * rnd())
      out.push({ t: 1500000000 + i * 86400, o, h, l, c, v: Math.round(1e6 * (0.6 + 0.8 * rnd())) })
    }
    return out
  }
  const stays = (st) => { const longest = {}; let a = 0
    for (let i = 1; i <= st.length; i++) if (i === st.length || st[i] !== st[a]) { longest[st[a]] = Math.max(longest[st[a]] || 0, i - a); a = i }
    return longest }
  it.each([['', 60, null], ['{ maxDay: 15, highLen: 60 }', 30, 15]])('with %s: every state is left, and an attempt is over within its bound', (opts, rallyMax, maxDay) => {
    const worst = { [COR]: 0, [RAL]: 0, [UP]: 0, [PRS]: 0 }
    let seen = { ftd: 0, failed: 0, pressure: 0, correction: 0 }
    for (let seed = 1; seed <= 12; seed++) {
      const m = run(walk(seed * 7919), opts)
      expect(m.st.every((v) => v !== null)).toBe(true)
      // ⛔ the first cut's bug: no attempt is ever past its latest day (a stay in 'rally' may hold several attempts back to back)
      if (maxDay) expect(Math.max(...m.day.filter((d, i) => m.st[i] === RAL))).toBeLessThanOrEqual(maxDay)
      const s = stays(m.st)
      for (const k of Object.keys(worst)) worst[k] = Math.max(worst[k], s[k] || 0)
      for (const k of Object.keys(seen)) seen[k] += m.on(k).length
      // the last change is recent: no walk ends in a state it entered more than two years of bars ago
      expect(m.st.length - 1 - m.ch[m.ch.length - 1]).toBeLessThan(504)
    }
    expect(seen.ftd).toBeGreaterThan(300); expect(seen.failed).toBeGreaterThan(300); expect(seen.pressure).toBeGreaterThan(300)
    expect(worst[COR]).toBeLessThanOrEqual(20)
    expect(worst[RAL]).toBeLessThanOrEqual(rallyMax)
    expect(worst[UP]).toBeLessThan(252)
    expect(worst[PRS]).toBeLessThan(100)
  }, 120000)
})
