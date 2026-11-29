// ⭐⭐ (2026-11-29, hidden set H13) `bar.session` is the New York trading session, never the UTC date.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'

let Q
beforeAll(async () => { Q = await loadSandbox() })
const bar = (t) => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 })
const SRC = `indicator({ outputs: { m: {}, n: {}, d: {}, r: {} }, compute(bar) { var s = bar.session;
  return { m: s.minute, n: s.isNew, d: Number(s.day.replace(/-/g, '')), r: s.regular } } })`
const cols = (bars) => { const r = runScript(Q, SRC, { bars }); return k => Array.from(r.columns[k], (v) => (Number.isFinite(v) ? v : null)) }

describe('bar.session', () => {
  it('⭐ winter (EST) and summer (EDT) open at 09:30 New York, and an evening bar stays on its New York day', () => {
    const c = cols([
      bar(Date.UTC(2026, 10, 27, 14, 30)),   // Fri 27 Nov 09:30 EST
      bar(Date.UTC(2026, 10, 27, 20, 55)),   // 15:55 EST
      bar(Date.UTC(2026, 10, 28, 0, 30)),    // 19:30 EST, still Friday in New York (Saturday in UTC)
      bar(Date.UTC(2026, 10, 30, 14, 30)),   // Mon 30 Nov 09:30 EST: a new session
    ])
    expect(c('m')).toEqual([570, 955, 1170, 570])
    expect(c('d')).toEqual([20261127, 20261127, 20261127, 20261130])
    expect(c('n')).toEqual([1, 0, 0, 1])
    expect(c('r')).toEqual([1, 1, 0, 1])
    const summer = cols([bar(Date.UTC(2026, 6, 1, 13, 30)), bar(Date.UTC(2026, 6, 1, 19, 59))])
    expect(summer('m')).toEqual([570, 959])
  })
  it('the switch days: 8 Mar 2026 07:00Z starts EDT, 1 Nov 2026 06:00Z ends it', () => {
    const c = cols([bar(Date.UTC(2026, 2, 8, 6, 59)), bar(Date.UTC(2026, 2, 8, 7, 0)), bar(Date.UTC(2026, 10, 1, 5, 59)), bar(Date.UTC(2026, 10, 1, 6, 0))])
    expect(c('m')).toEqual([119, 180, 119, 60])
  })
  it('⭐ daily bars, stamped at UTC midnight, keep their own date and have no minute', () => {
    const c = cols([bar(Date.UTC(2026, 10, 25)), bar(Date.UTC(2026, 10, 27)), bar(Date.UTC(2026, 10, 30))])
    expect(c('d')).toEqual([20261125, 20261127, 20261130])
    expect(c('m')).toEqual([null, null, null])
    expect(c('n')).toEqual([1, 1, 1])
  })
})
