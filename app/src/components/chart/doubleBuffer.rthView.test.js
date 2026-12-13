// ⭐ (2026-12-13, 8 linked charts, typed Enter) A HIDDEN LAYER THAT DREW THE REGULAR-HOURS VIEW THE SWITCH WOULD DRAW FLIPS,
// though the store's array grew since by rows that view does not draw. Measured (instrumented production build): the layers
// drew the device's copy, 1,000 5m rows ending 15:55 ET; by Enter the store held 1,330-2,139 rows ending 19:55 ET (the
// answer's post-market rows, on some keys older rows too). Every such pane was refused 'stale' and switched the normal way.
import { describe, it, expect } from 'vitest'
import { flipDecision, barsCurrentInRthView } from './doubleBuffer'

const DAY = 86400
// Fri 2026-12-11 and the sessions before it (EST, UTC-5): 9:30 ET = 14:30 UTC
const etSec = (y, m, d, hh, mm) => Date.UTC(y, m - 1, d, hh + 5, mm) / 1000
const DAYS = [[2026, 12, 9], [2026, 12, 10], [2026, 12, 11]]
const bar = (t, k = 0) => ({ t, o: 10 + k, h: 11 + k, l: 9 + k, c: 10.5 + k, v: 1000 + k })
function session(days, { rth = true, post = false, pre = false } = {}) {
  const out = []
  for (const [y, m, d] of days) {
    if (pre) for (let t = etSec(y, m, d, 4, 0); t < etSec(y, m, d, 9, 30); t += 300) out.push(bar(t, 1))
    if (rth) for (let t = etSec(y, m, d, 9, 30); t < etSec(y, m, d, 16, 0); t += 300) out.push(bar(t))
    if (post) for (let t = etSec(y, m, d, 16, 0); t < etSec(y, m, d, 20, 0); t += 300) out.push(bar(t, 2))
  }
  return out.sort((a, b) => a.t - b.t)
}
const merged = (...parts) => {
  const m = new Map()
  for (const p of parts) for (const b of p) m.set(b.t, b)
  return [...m.values()].sort((a, b) => a.t - b.t)
}
const want = (o = {}) => ({ sym: 'GE', tf: '5', ext: false, settings: 's', cutoff: null, anchor: null, need: 150, ...o })
const report = (bars, o = {}) => ({ sym: 'GE', tf: '5', ext: false, settings: 's', cutoff: null, anchor: null, bars, ...o })
const decide = (w, r, now) => flipDecision(w, r, () => now, () => 'ok')

describe('the same regular-hours view', () => {
  const drawn = session(DAYS)                                            // the device's copy: regular hours, 3 x 78 rows
  const now = merged(session(DAYS), session(DAYS, { rth: false, post: true }))   // ...and the answer's post-market rows

  it('R1 post-market rows joined since the layer drew: it flips (its catch-up after the paint); master refused it stale', () => {
    expect(drawn.length).toBe(234)
    expect(now.length).toBeGreaterThan(drawn.length)
    expect(barsCurrentInRthView(now, drawn, 150)).toBe(true)
    const d = decide(want(), report(drawn), now)
    expect(d).toMatchObject({ flip: true, rthView: true, tail: true })
  })

  it('R2 ...and older rows joined in front as well (pre-market, earlier sessions): it flips', () => {
    const older = merged(session([[2026, 12, 8]], { pre: true, post: true }), now)
    expect(decide(want(), report(drawn), older)).toMatchObject({ flip: true, rthView: true })
  })

  it('R3 a regular-session bar that differs (the closing auction re-stated) is still stale', () => {
    const moved = now.map((b) => (b.t === etSec(2026, 12, 11, 15, 55) ? { ...b, v: b.v + 1 } : b))
    expect(barsCurrentInRthView(moved, drawn, 150)).toBe(false)
    expect(decide(want(), report(drawn), moved)).toEqual({ flip: false, why: 'stale' })
  })

  it('R4 a NEWER regular-session bar than the drawn ones is still stale', () => {
    const newer = merged(now, [bar(etSec(2026, 12, 14, 9, 30))])
    expect(decide(want(), report(drawn), newer)).toEqual({ flip: false, why: 'stale' })
  })

  it('R5 an extended-hours view draws the post-market rows: still stale', () => {
    expect(decide(want({ ext: true }), report(drawn, { ext: true }), now)).toEqual({ flip: false, why: 'stale' })
  })

  it('R6 drawn regular-session rows short of the view: still stale; and no view need (a custom timeframe): stale', () => {
    expect(decide(want({ need: 300 }), report(drawn), now)).toEqual({ flip: false, why: 'stale' })
    expect(decide(want({ need: 0 }), report(drawn), now)).toEqual({ flip: false, why: 'stale' })
  })

  it('R7 a D/W/M view has no session: the rule is never asked there', () => {
    const daily = (n) => Array.from({ length: n }, (_, i) => ({ t: `2026-0${1 + Math.floor(i / 28)}-${String(1 + (i % 28)).padStart(2, '0')}`, o: 1, h: 1, l: 1, c: 1, v: i }))
    const d0 = daily(200)
    const d1 = d0.map((b, i) => (i === 150 ? { ...b, v: -1 } : b))   // a bar inside the view re-stated
    expect(decide(want({ tf: 'D', need: 150 }), report(d0, { tf: 'D' }), d1)).toEqual({ flip: false, why: 'stale' })
  })

  it('R8 the same arrays still flip as before (no rthView mark)', () => {
    expect(decide(want(), report(drawn), drawn)).toEqual({ flip: true, why: 'flip' })
  })
})

describe('the same regular-hours view: a volume the two stores count a few shares apart', () => {
  const drawn = session(DAYS)
  const big = (bs) => bs.map((b) => ({ ...b, v: 12_824_490 }))
  const now = merged(big(session(DAYS)), session(DAYS, { rth: false, post: true }))
  it('R9 10 shares in 12.8 million on the newest bar (measured: SHOP 60m, 12,824,490 drawn, 12,824,500 answered): it flips', () => {
    const d0 = big(drawn)
    const last = etSec(2026, 12, 11, 15, 55)
    const n9 = now.map((b) => (b.t === last ? { ...b, v: 12_824_500 } : b))
    expect(barsCurrentInRthView(n9, d0, 150)).toBe(true)
    expect(decide(want(), report(d0), n9)).toMatchObject({ flip: true, rthView: true })
  })
  it('R10 ...but 0.02% of it, or any price moved by a cent: still stale', () => {
    const d0 = big(drawn)
    const last = etSec(2026, 12, 11, 15, 55)
    const vol = now.map((b) => (b.t === last ? { ...b, v: Math.round(12_824_490 * 1.0002) } : b))
    expect(decide(want(), report(d0), vol)).toEqual({ flip: false, why: 'stale' })
    const px = now.map((b) => (b.t === last ? { ...b, c: b.c + 0.01 } : b))
    expect(decide(want(), report(d0), px)).toEqual({ flip: false, why: 'stale' })
  })
})
