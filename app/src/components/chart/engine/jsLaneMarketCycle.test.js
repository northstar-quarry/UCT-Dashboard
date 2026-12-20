// ⭐⭐ (2026-12-20, set N N189 / N496 / N574) `bar.ta.marketCycle()`: the follow-through-day cycle as ONE tested machine. Three
// hand-written builds were wrong three ways: never re-armed on a new correction, re-armed on every bar while still 8% under the
// old high, and carried the distribution count across the follow-through day. Worked out by hand on one path below.
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'

let Q
beforeAll(async () => { Q = await loadSandbox() })
const closes = [100, 101, 102, 103, 104, 105, 106, 107, 108, 109, //  0-9  rise: high 109.5
  100, 100, 96, 93, 91, //                                            10-14 t10 flat-ish, t11 low 99.5 <= 100.74: correction
  92, 92.5, 94, 95.5, 95.7, //                                         15 day 1, 16 day 2, 17 day 3 (+1.6% on volume: too early), 18 day 4 FTD
  95.3, 90, 90.5] //                                                   20 distribution, 21 undercuts the rally low 90.5, 22 new day 1
const vols = closes.map(() => 100)
vols[12] = 120 // a distribution day BEFORE the follow-through day (-4% on more volume)
vols[17] = 130; vols[18] = 150; vols[20] = 160
const bars = closes.map((c, i) => ({ t: `2026-03-${String(i + 1).padStart(2, '0')}`, o: c, h: c + 0.5, l: c - 0.5, c, v: vols[i] }))
bars[10] = { ...bars[10], c: 104, o: 104, h: 104.5, l: 103.5 }
const STAGE = { none: 0, correction: 1, rally: 2, uptrend: 3 }
const SRC = (opts) => `indicator({ name: 'mc', pane: 'own', outputs: { st: { type: 'value' }, day: { type: 'value' }, ev: { type: 'value' }, dc: { type: 'value' }, low: { type: 'value' } },
  compute(bar) { const m = bar.ta.marketCycle(${opts})
    const ev = (m.correction ? 1 : 0) + (m.day1 ? 2 : 0) + (m.ftd ? 4 : 0) + (m.failed ? 8 : 0) + (m.distDay ? 16 : 0)
    return { st: { none: 0, correction: 1, rally: 2, uptrend: 3 }[m.stage], day: m.day, ev, dc: m.distCount, low: m.rallyLow } } })`
const cols = (opts = '') => {
  const r = runScript(Q, SRC(opts), { bars, inputs: {} })
  if (r.error) throw new Error(JSON.stringify(r.error))
  const c = (k) => Array.from(r.columns[k], (v) => (Number.isFinite(v) ? v : null))
  return { st: c('st'), day: c('day'), ev: c('ev'), dc: c('dc'), low: c('low') }
}

describe('bar.ta.marketCycle on one hand-worked path', () => {
  it('a correction, day 1, a follow-through day on day 4 (not day 3), then an uptrend that holds while still under the old high', () => {
    const m = cols()
    expect(m.st.slice(0, 11)).toEqual(Array(11).fill(STAGE.none))
    expect(m.st[11]).toBe(STAGE.correction)
    expect(m.ev[11] & 1).toBe(1)
    expect([m.st[15], m.day[15], m.ev[15] & 2]).toEqual([STAGE.rally, 1, 2])
    expect(m.low[15]).toBe(90.5)                          // the attempt's low: t14's
    expect([m.st[17], m.day[17], m.ev[17] & 4]).toEqual([STAGE.rally, 3, 0])   // +1.6% on more volume, but day 3
    expect([m.st[18], m.ev[18] & 4]).toEqual([STAGE.uptrend, 4])
    // ⛔ still more than 8% under the old 109.5 high: one decline is ONE correction (N574)
    expect(m.st[19]).toBe(STAGE.uptrend)
    expect(m.ev[19] & 1).toBe(0)
  })
  it('the distribution count starts again at the follow-through day', () => {
    const m = cols()
    expect(m.ev[12] & 16).toBe(16)                       // t12 is a distribution day...
    expect(m.dc[18]).toBe(0)                             // ...not counted after the follow-through day
    expect([m.ev[20] & 16, m.dc[20]]).toEqual([16, 1])
  })
  it('undercutting the rally low fails the uptrend, and the next up close is a new day 1 (N496)', () => {
    const m = cols()
    expect([m.st[21], m.ev[21] & 8, m.ev[21] & 1]).toEqual([STAGE.correction, 8, 1])
    expect([m.st[22], m.day[22], m.ev[22] & 2]).toEqual([STAGE.rally, 1, 2])
  })
  it('options: minDay 3 confirms on day 3; volume false waives the volume test', () => {
    expect(cols('{ minDay: 3 }').ev[17] & 4).toBe(4)
    const noVol = cols('{ volume: false, gain: 1 }')
    expect(noVol.ev[17] & 4).toBe(0)                     // still day 3
    expect(noVol.ev[18] & 4).toBe(4)
  })
  it('a bad option is refused by name', () => {
    expect(() => runScript(Q, SRC('{ pct: -1 }'), { bars, inputs: {} })).toThrow(/marketCycle: pct, gain and distPct/)
  })
})
