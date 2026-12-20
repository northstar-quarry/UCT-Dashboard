// ⭐ (2026-12-20, set N N109) bar.earnings() on a chart where its listed read is not supplied (a fund such as SPY, an index,
// a chart the read does not reach) answers "no report" on every bar; the indicator still draws. A read it never listed is
// still refused by name. ⚰️ It threw "list it in the indicator's data" at a script that had, and drew nothing on SPY 5m.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'

let Q
beforeAll(async () => { Q = await loadSandbox() })
const bars = Array.from({ length: 40 }, (_, i) => ({ t: 1765900000000 + i * 300000, o: 10, h: 11, l: 9, c: 10 + (i % 3), v: 100 }))
const src = (data) => `indicator({ name: 'x', pane: 'price', data: ${data}, outputs: { c: {}, r: {} }, compute(bar) {
  const e = bar.earnings(); return { c: bar.close, r: e.reported ? 1 : 0 } } })`

describe('bar.earnings() where its read is not supplied', () => {
  it('a listed read with no column: no report on any bar, and the indicator draws', () => {
    const r = runScript(Q, src("['EV-FRD-D0']"), { bars, data: {} })
    expect(r.error).toBeFalsy()
    expect(Array.from(r.columns.c).slice(-3)).toEqual([bars[37].c, bars[38].c, bars[39].c])
    expect(Array.from(r.columns.r).every((v) => v === 0)).toBe(true)
  })
  it('CONTROL: a read the script never listed is still refused by name', () => {
    let err = null
    try { const r = runScript(Q, src('[]'), { bars, data: {} }); err = r.error || null } catch (e) { err = e }
    expect(String(err && (err.message || err))).toMatch(/list it in the indicator's data/)
  })
  it('a supplied read still reports on the day the count falls', () => {
    const col = bars.map((_, i) => (i < 20 ? 30 + i : i - 20))
    const r = runScript(Q, src("['EV-FRD-D0']"), { bars, data: { 'EV-FRD-D0': col } })
    expect(r.columns.r[20]).toBe(1)
    expect(r.columns.r[21]).toBe(0)
  })
})
