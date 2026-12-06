// Coverage item 9 against TradingView: the Visible Range Volume Profile on AMEX:SPY 1D (read 2026-12-06,
// tests/fixtures/vendor/volume-profile/vrvp-spy-1d-2026-12-06.json), against `volumeProfileCompute.js` on the
// vendor's own 63 bars of that range.
//
// ⭐ MATCH: row edges, POC, VAH and VAL are TradingView's to the cent. The value-area RULE is also graded on
// TradingView's OWN row volumes, so the rule is proved apart from how volume is placed in a row.
// ⚠️ LEGITIMATE DIFFERENCE, bounded not hidden: TradingView fills each row from lower-timeframe bars, this chart
// spreads a daily bar evenly over its range (`VOLUME_PROFILE_DISCLOSURE`). On this capture no row's share of the
// volume differs by more than 1.8 percentage points.
//
// MUTANTS (each proved red when written): the earlier two-row rule (`valueAreaRows` adding the larger of the
// next TWO rows until 70% is reached) draws rows 12..22, VAL 734.27 and VAH 777.83; rows sized without the
// tick (3.9529 instead of 3.96) move POC to 767.78 and VAH to 777.67.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { volumeProfile, valueAreaRows } from './volumeProfileCompute'

const FIX = path.resolve(__dirname, '../../../../tests/fixtures/vendor/volume-profile/vrvp-spy-1d-2026-12-06.json')
const cap = JSON.parse(fs.readFileSync(FIX, 'utf8'))
const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const vendorRows = cap.vendor.rows
const vendorTotals = vendorRows.map((r) => r.up + r.down)
const ours = volumeProfile(bars, { bins: cap.inputs.rows, valueAreaPct: cap.inputs.vaVolume, tick: cap.tick })
const CENT = 1e-6

describe('volume profile vs TradingView VRVP (AMEX:SPY 1D, 2026-12-06)', () => {
  it('the capture is the one described: 24 rows, 63 bars, the vendor value area flagged', () => {
    expect(vendorRows).toHaveLength(24)
    expect(bars).toHaveLength(63)
    expect(vendorRows.filter((r) => r.inValueArea)).toHaveLength(10)
  })

  it('MATCH: every row edge is TradingView\'s (whole ticks, from the low)', () => {
    expect(ours.step).toBeCloseTo(3.96, 9)
    vendorRows.forEach((r, i) => {
      expect(Math.abs(ours.minP + i * ours.step - r.priceLow)).toBeLessThan(0.005 + CENT)
      expect(Math.abs(ours.minP + (i + 1) * ours.step - r.priceHigh)).toBeLessThan(0.005 + CENT)
    })
  })

  it('MATCH: the value-area rule on TradingView\'s own rows picks TradingView\'s rows', () => {
    let poc = 0
    vendorTotals.forEach((v, i) => { if (v > vendorTotals[poc]) poc = i })
    const [lo, hi] = valueAreaRows(vendorTotals, poc, cap.inputs.vaVolume)
    vendorRows.forEach((r, i) => expect(i >= lo && i <= hi, `row ${i}`).toBe(r.inValueArea))
  })

  it('MATCH: POC, VAH and VAL on the vendor\'s bars are TradingView\'s levels', () => {
    expect(Math.abs(ours.pocPrice - cap.vendor.poc)).toBeLessThan(CENT)
    expect(Math.abs(ours.vah - cap.vendor.vah)).toBeLessThan(CENT)
    expect(Math.abs(ours.val - cap.vendor.val)).toBeLessThan(CENT)
  })

  it('the row shares differ only by the stated placement approximation (<= 1.8 points per row)', () => {
    const sum = (a) => a.reduce((x, y) => x + y, 0)
    const vt = sum(vendorTotals), ot = sum(ours.rows)
    const worst = Math.max(...vendorTotals.map((v, i) => Math.abs(v / vt - ours.rows[i] / ot)))
    expect(worst).toBeLessThan(0.018)
  })
})
