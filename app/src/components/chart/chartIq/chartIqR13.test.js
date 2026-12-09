// Chart IQ r13 on the client: Focus's top trendline and second support (compose.focus_marks agrees), the cycle state
// on the now chip, the short-flag frame, and one filled band near price. SYNTHETIC payloads only (the repo is public).
import { describe, it, expect } from 'vitest'
import FIX from './__fixtures__/syntheticV6.json'
import {
  focusMarks, nowChip, defaultViewBars, buildMarks, defaultAreas, wilderAtr,
  FOCUS_TREND_MAX, FOCUS_SUPPORT2_ATR, FOCUS_SUPPORT2_DEPTH, SHORT_VIEW_BARS, SHORT_PATTERN_BARS, DEFAULT_VIEW_BARS,
  BAND_FILL_ATR,
} from './chartIqPlan'

const clone = (x) => JSON.parse(JSON.stringify(x))
const ALL = { ...defaultAreas(), sr: true, pattern: true, gap: true, trend: true, candle: true, cycle: true }

describe('r13 Focus (compose.focus_marks is the reference)', () => {
  it('constants agree with compose', () => {
    expect([FOCUS_TREND_MAX, FOCUS_SUPPORT2_ATR, FOCUS_SUPPORT2_DEPTH]).toEqual([1, 1.5, 0.4])
  })
  it('carries the highest-priority trendline only, and none when trend is off', () => {
    const p = clone(FIX)
    const second = { ...p.areas.trend[0], id: 'trend:2026-09-10:resistance', role: 'resistance', priority: 90 }
    p.areas.trend.push(second)
    expect(focusMarks(p, ALL).filter((m) => m.area === 'trend').map((m) => m.id)).toEqual(['trend:2026-09-10:resistance'])
    expect(focusMarks(p, { ...ALL, trend: false }).filter((m) => m.area === 'trend')).toEqual([])
  })
  it('the second support prefers a structural level and never one within 1.5 ATR of a drawn one', () => {
    const p = clone(FIX)
    const close = p.bars[p.bars.length - 1].c
    const atr = wilderAtr(p.bars)
    const tmpl = p.areas.sr.find((m) => m.id === 'sr:98.00')
    const lvl = (price, structural) => ({ ...tmpl, id: `sr:${price.toFixed(2)}`,
      price, sens: 3, status: 'active', detail: structural ? { structural } : {} })
    p.areas.sr = p.areas.sr.filter((m) => m.id !== 'sr:98.00')
    const near = lvl(104 - 1.0 * atr)                               // within 1.5 ATR of the drawn 104.00: never
    const plain = lvl(104 - 2.5 * atr)
    const floor = lvl(104 - 3.5 * atr, 'base-floor')
    p.areas.sr.push(near, plain, floor)
    const sup = focusMarks(p, ALL).filter((m) => m.role === 'support').map((m) => m.id)
    expect(sup).toContain(floor.id)
    expect(sup).not.toContain(near.id)
    expect(sup).not.toContain(plain.id)
    expect((close - floor.price) / close).toBeLessThanOrEqual(FOCUS_SUPPORT2_DEPTH)
  })
})

describe('r13 the now chip reads the cycle as a state', () => {
  it('prefers cycle_now.state, falls back to the phase word', () => {
    const p = clone(FIX)
    expect(nowChip(p)).toContain('Testing the EMAs')
    p.cycle_now.state = 'Wedge pop 10/20 → EMA crossback, day 4; testing the EMAs'
    expect(nowChip(p)).toContain('Wedge pop 10/20 → EMA crossback, day 4')
  })
})

describe('r13 the default frame', () => {
  const withShape = (name, nBars) => {
    const p = clone(FIX)
    const n = p.bars.length
    p.areas.pattern = [{ id: 'pattern:x:box', area: 'pattern', type: 'box', label: `${name} ${nBars}d`, sens: 1,
      detail: { name, start: p.bars[n - 1 - nBars].t, current: true } }]
    return p
  }
  it('frames a short flag / wedge at SHORT_VIEW_BARS and leaves a base alone', () => {
    expect(SHORT_VIEW_BARS).toBe(70)
    // the fixture has 60 bars: the frame is min(n, want)
    const n = FIX.bars.length
    expect(defaultViewBars(withShape('Flag', 10))).toBe(Math.min(n, SHORT_VIEW_BARS))
    expect(defaultViewBars(withShape('Flat base', 10))).toBe(Math.min(n, DEFAULT_VIEW_BARS))
    expect(SHORT_PATTERN_BARS).toBe(20)
  })
})

describe('r13 one filled band near price', () => {
  it('keeps the fill on one band within BAND_FILL_ATR of the close and draws the others as edges', () => {
    const p = clone(FIX)
    const close = p.bars[p.bars.length - 1].c
    const atr = wilderAtr(p.bars)
    const band = (id, lo, hi) => ({ id, area: 'sr', type: 'band', role: 'support', label: `S ${lo}`, lo, hi, price: (lo + hi) / 2,
      d0: p.bars[10].t, status: 'active', priority: 85, tag: true, detail: {} })
    p.areas.sr = [band('sr:a', close - 0.6 * atr, close - 0.3 * atr), band('sr:b', close - 1.6 * atr, close - 1.2 * atr)]
    p.areas.pattern = []
    p.areas.gap = []
    const plan = buildMarks(p, p.bars.map((b) => b.t), { ...ALL, view: 'full' })
    const near = plan.bands.filter((b) => b.kind === 'zone')
    expect(near).toHaveLength(2)
    expect(near.filter((b) => b.fill > 0).map((b) => b.id)).toEqual(['sr:a'])   // the nearest keeps its fill
    expect(BAND_FILL_ATR).toBe(2)
  })
})
