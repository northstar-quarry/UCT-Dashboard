// Fix 3 (2026-11-30): bar volume can be fractional (the vendor's fractional-share volume, 6 decimals). Every place
// that prints a bar's volume under 1,000 prints it WHOLE, never "512.436" (the audit's three raw printers).
import { describe, it, expect } from 'vitest'
import { fmtVol } from '../pages/Watchlists'
import { fmtScreenshotVolume } from '../components/chart/chartScreenshot'
import { formatVolume } from '../components/StockChart'

describe('a fractional bar volume never prints its decimals', () => {
  it.each([
    ['chart legend / crosshair / vol-MA (StockChart formatVolume)', formatVolume],
    ['watchlist Vol cell (Watchlists fmtVol)', fmtVol],
    ['chart screenshot (chartScreenshot _fmtVol)', fmtScreenshotVolume],
  ])('%s', (_label, f) => {
    expect(f(512.436787)).toBe('512')
    expect(String(f(999.6))).not.toMatch(/\./)
    expect(String(f(0.5))).not.toMatch(/\./)
    expect(f(512)).toBe('512')
    expect(String(f(519587.436787))).not.toMatch(/\.\d{3,}/)   // the compact tiers were already safe
  })
})

import { fmtShares } from '../pages/ChartRender'

describe('the render card prints volume in whole shares', () => {
  it('never a decimal below 1,000, the compact tiers above it', () => {
    expect(fmtShares(512.436787)).toBe('512')
    expect(fmtShares(512)).toBe('512')
    expect(String(fmtShares(999.6))).not.toMatch(/\./)
    expect(fmtShares(null)).toBe('—')
  })
})
