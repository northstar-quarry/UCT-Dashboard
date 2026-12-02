// The canvas color a chart's own chrome samples (extracted unchanged from StockChart's `canvasSample` memo, 2026-12-02,
// plus the BOTTOM end the margin arrows need: a gradient canvas has no single color).
import { describe, it, expect } from 'vitest'
import { canvasSampleFor, LIGHT_THEME_BG } from './canvasSample'

const FB = '#0e0f0d'
const at = (o) => canvasSampleFor({ fallback: FB, canvasTheme: null, userCanvas: true, boldCandles: false, ...o })

describe('canvasSampleFor', () => {
  it('a solid canvas is one color at every height', () => {
    expect(at({ cs: { background: '#fdf6e3' } })).toEqual({ top: '#fdf6e3', low: '#fdf6e3', bottom: '#fdf6e3' })
  })
  it('a gradient: top and bottom are its ends; low is 80% down', () => {
    const s = at({ cs: { bgMode: 'gradient', bgGradient: { top: '#bfe9e6', bottom: '#fdf6e3' } } })
    expect(s.top).toBe('#bfe9e6')
    expect(s.bottom).toBe('#fdf6e3')
    expect(s.low).toBe('rgb(241, 243, 228)')   // 191 + 62 * 0.8, 233 + 13 * 0.8, 230 - 3 * 0.8
  })
  it('sunrise is its own light canvas, gradient or not', () => {
    const s = at({ canvasTheme: 'sunrise', cs: { bgMode: 'gradient', bgGradient: { top: '#000000', bottom: '#000000' } } })
    expect(s).toEqual({ top: '#eaf1fa', low: '#eaf1fa', bottom: '#eaf1fa' })
  })
  it('a Model Book chart (no member canvas, bold candles) keeps the fallback; missing colors fall back too', () => {
    expect(at({ userCanvas: false, boldCandles: true, cs: { background: '#ffffff' } })).toEqual({ top: FB, low: FB, bottom: FB })
    expect(at({ cs: {} })).toEqual({ top: FB, low: FB, bottom: FB })
    expect(at({ cs: { bgMode: 'gradient' } }).bottom).toBe(FB)
  })
  it('a gradient only counts on a member canvas', () => {
    const s = at({ userCanvas: false, cs: { bgMode: 'gradient', background: '#123456', bgGradient: { top: '#ffffff', bottom: '#000000' } } })
    expect(s).toEqual({ top: '#123456', low: '#123456', bottom: '#123456' })
  })
  it('the light theme (Shift+T) paints solid white over any member canvas, so it samples white; Sunrise still wins', () => {
    expect(LIGHT_THEME_BG).toBe('#ffffff')
    const g = { theme: 'light', bgMode: 'gradient', background: '#17181a', bgGradient: { top: '#000000', bottom: '#111111' } }
    expect(at({ cs: g })).toEqual({ top: '#ffffff', low: '#ffffff', bottom: '#ffffff' })
    expect(at({ cs: { theme: 'light', background: '#17181a' } }).top).toBe('#ffffff')
    expect(at({ canvasTheme: 'sunrise', cs: g }).top).toBe('#eaf1fa')
  })
})
