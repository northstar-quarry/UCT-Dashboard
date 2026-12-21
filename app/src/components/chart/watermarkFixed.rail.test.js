/* watermarkFixed (12-20): a Model Book lesson's watermark x/y is a FIXED placement, not a hand-dragged mark. Before,
 * any `watermarkX` prop made the mark "custom" (free, no edge clamp), so a member's large watermark, which the Model Book
 * now draws, hung off the pane's left edge. A fixed placement takes the clamped path; only a real drag (the Charts
 * workspace) stays free.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { computeWatermarkRect } from './watermarkPrimitive'

const src = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')

describe('watermarkFixed', () => {
  it('a fixed placement at x=0 sits inside the pane at its gutter; a custom one hangs off (control)', () => {
    const media = { width: 900, height: 500 }, block = { w: 420, h: 160 }
    const fixed = computeWatermarkRect({ x: 0, y: 0 }, media, block, 24, 24, null, false, null)
    expect(fixed.x).toBe(24)
    expect(fixed.y).toBe(24)
    const custom = computeWatermarkRect({ x: 0, y: 0 }, media, block, 24, 24, null, true, null)
    expect(custom.x).toBeLessThan(0)
  })

  it('StockChart derives the custom flag ONCE, and a fixed placement is never custom or hard-centred', () => {
    const s = src('../StockChart.jsx')
    expect(s).toContain('const wmCustom = watermarkAdjusting || wmPending != null || (watermarkX != null && !watermarkFixed)')
    expect(s).toContain('    const custom = wmCustom\n')
    expect(s).toContain('hardCenterXPx: (wmCustomRef.current || watermarkFixed) ? null : _wmCenterX')
    expect(s).toContain('if (!custom && !watermarkFixed && centerWatermarkOnPlot)')
    expect(s.match(/watermarkX != null(?! && !watermarkFixed)\s*$/gm) || []).toEqual([])
  })

  it.each([
    ['../../pages/modelbook/SetupsView.jsx', /watermarkX=\{0\}[\s\S]{0,80}watermarkFixed\n/],
    ['../../pages/modelbook/shared/ChartExampleKit.jsx', /watermarkX: 0,[\s\S]{0,80}watermarkFixed: true,/],
  ])('%s marks its lesson placement fixed', (rel, re) => {
    expect(src(rel)).toMatch(re)
  })

  it('the Model Book stock chart places its watermark as the main chart does (no placement of its own)', () => {
    const s = src('../../pages/ModelBook.jsx')
    expect(s).not.toMatch(/watermarkX=|watermarkY=|centerWatermarkOnPlot=\{false\}/)
  })
})
