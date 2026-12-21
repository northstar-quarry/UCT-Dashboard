// Lane Y5 (plan P0, continuity analysis X3): the phone chart's watermark is the symbol and timeframe only, at most 6%
// opacity, pinned top-left in the price scale's top margin, never the centred company/sector block that covered the
// middle third of a 390 px chart.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { COMPACT_WATERMARK, compactWatermarkOpacity, composeWatermarkLines, computeWatermarkRect, reservedBlock } from './watermarkPrimitive'

const src = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')

describe('compact (phone) watermark', () => {
  it('writes only the ticker line with its timeframe, never company / sector / industry / theme', () => {
    const meta = { name: 'NVIDIA Corporation', sector: 'Technology', industry: 'Semiconductors', theme: 'AI' }
    const lines = composeWatermarkLines('NVDA', meta, COMPACT_WATERMARK.fields, '1D')
    expect(lines.map((l) => l.text)).toEqual(['NVDA, 1D'])
  })
  it('opacity is at most 6%, and a member\'s fainter mark stays fainter', () => {
    expect(compactWatermarkOpacity(0.35)).toBe(0.06)
    expect(compactWatermarkOpacity(0.07)).toBe(0.06)
    expect(compactWatermarkOpacity(0.03)).toBe(0.03)
    expect(compactWatermarkOpacity(undefined)).toBe(0.06)
    expect(compactWatermarkOpacity('x')).toBe(0.06)
    expect(COMPACT_WATERMARK.opacityMax).toBeLessThanOrEqual(0.08)   // the X3 acceptance bound
  })
  it('sits in the top-left corner, inside a 10% top margin of a phone pane, not over the candles', () => {
    const pane = { width: 340, height: 560 }
    const h = reservedBlock(COMPACT_WATERMARK.fields, COMPACT_WATERMARK.sizeScale)
    const r = computeWatermarkRect({ x: 0, y: 0 }, pane, { w: 120, h }, COMPACT_WATERMARK.padX, COMPACT_WATERMARK.padTop, null, false, null)
    expect(r.x).toBe(COMPACT_WATERMARK.padX)
    expect(r.y).toBe(COMPACT_WATERMARK.padTop)
    expect(r.y + r.h).toBeLessThanOrEqual(pane.height * 0.1)
  })
  it('the phone chart shell asks StockChart for it, and StockChart applies it after the member look', () => {
    expect(src('../../pages/charts/mobile/MobileChartsApp.jsx')).toMatch(/watermarkCompact: true/)
    const sc = src('../StockChart.jsx')
    expect(sc).toMatch(/opacity: compactWatermarkOpacity\(watermarkOpacity \?\? cs\.watermark\.opacity\)/)
    expect(sc).toMatch(/locked: watermarkCompact \|\|/)
    expect(sc).toMatch(/!watermarkCompact && cs\.watermark\.lines\?\.logo === true/)
  })
})
