import { describe, it, expect } from 'vitest'
import { PANEL_BY_ID, sessionOpenEpoch } from './intradayPanels'
import { dailyValueOf, typicalMove, meterScale, panelReading, meterRow, TICK_AT, CAP } from './todayMeters'

const day = (i, over) => ({ date: `2026-0${1 + Math.floor(i / 28)}-${String(1 + (i % 28)).padStart(2, '0')}`, ...over })

describe('typical daily move — the bar\'s unit', () => {
  it('is the median |day-over-day change| over stored sessions, skipping a live row', () => {
    // alternating +2 / −2 moves, a live row on top that must not count
    const rows = [{ _live: true, pct_above_50sma: 99 }]
    for (let i = 0; i < 30; i++) rows.push(day(i, { pct_above_50sma: i % 2 ? 40 : 42 }))
    expect(typicalMove(PANEL_BY_ID.pct_above_50sma, rows)).toBe(2)
  })

  it('a pair\'s unit is its net\'s (good side − other side)', () => {
    const def = PANEL_BY_ID.up_down_4pct
    expect(dailyValueOf(def, { up_4pct_today: 30, down_4pct_today: 70 })).toBe(-40)
    const rows = Array.from({ length: 20 }, (_, i) => day(i, { up_4pct_today: 50 + (i % 2) * 10, down_4pct_today: 50 }))
    expect(typicalMove(def, rows)).toBe(10)
  })

  it('too little history → null (the day-range fallback takes over)', () => {
    expect(typicalMove(PANEL_BY_ID.pct_above_50sma, [day(0, { pct_above_50sma: 1 }), day(1, { pct_above_50sma: 2 })])).toBeNull()
    expect(typicalMove(PANEL_BY_ID.on_volume, Array.from({ length: 30 }, (_, i) => day(i, {})))).toBeNull()
  })
})

describe('meterScale', () => {
  it('measures the change in typical days, capped at ±3, with the ±1 tick at a third of the half track', () => {
    expect(meterScale(3, 2)).toMatchObject({ days: 1.5, clamped: 1.5, width: 50, capped: false })
    expect(meterScale(-20, 2)).toMatchObject({ clamped: -CAP, width: 100, capped: true })
    expect(meterScale(1, 0)).toBeNull()
    expect(meterScale(NaN, 1)).toBeNull()
    expect(TICK_AT).toBeCloseTo(100 / 3)
  })
})

describe('panelReading / meterRow', () => {
  const o = sessionOpenEpoch('2026-08-26')
  const pts = vals => vals.map((v, i) => [o + i * 60, v])

  it('a single metric: now, prior close, change; scaled by its typical move', () => {
    const def = PANEL_BY_ID.pct_above_50sma
    const r = panelReading(def, { pct_above_50sma: pts([40, 43, 42]) }, { pct_above_50sma: 39 }, o)
    expect(r).toMatchObject({ now: 42, base: 39, change: 3, baseIsPrior: true, range: 3 })
    const rows = Array.from({ length: 30 }, (_, i) => day(i, { pct_above_50sma: i % 2 ? 40 : 41 }))
    const m = meterRow({ id: 'pct_above_50sma' }, r, rows)
    expect(m).toMatchObject({ typical: 1, basis: 'typical', tone: 'gain' })
    expect(m.scale.clamped).toBe(3)
  })

  it('a pair reads its net and the net\'s change; no history → today\'s range', () => {
    const def = PANEL_BY_ID.up_down_4pct
    const r = panelReading(def, { up_4pct_today: pts([20, 25, 18]), down_4pct_today: pts([50, 55, 61]) },
      { up_4pct_today: 22, down_4pct_today: 48 }, o)
    expect(r).toMatchObject({ now: -43, base: -26, change: -17, up: 18, down: 61 })
    expect(r.range).toBe(13)   // net −30 … −43
    const m = meterRow({ id: 'up_down_4pct' }, r, [])
    expect(m).toMatchObject({ basis: 'range', unit: 13, tone: 'loss' })
  })

  it('no samples → no reading', () => {
    expect(panelReading(PANEL_BY_ID.adv_dec, {}, {}, o)).toBeNull()
    expect(meterRow({ id: 'adv_dec' }, null, [])).toBeNull()
  })
})
