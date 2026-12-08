// @vitest-environment node
// app/src/components/chart/engine/__tests__/renderRail/renderCompare.test.js
//
// ⭐⭐ RENDER-AND-COMPARE (visual plan step 2, 2026-12-07). Each scene is drawn on a real canvas by the product's own
// painter (`objectCanvas.paintObjects`) or by the LWC-equivalent series painter (renderRail.js), and compared with a
// committed golden PNG, in both themes. ⛔ Three controls keep it from being a rail that cannot fail:
//   1. the canvas really draws (a stroke changes pixels; a blank canvas does not match a drawn one);
//   2. the comparator really sees a style: the same line dashed and dotted differ by far more than ALLOWED_DIFF_PX;
//   3. a scene with a deliberately broken style (the dash table flipped: dashed drawn dotted) FAILS its golden.
// The source-level break (DASH flipped in objectCanvas.js) is mutant RR-1 in ci/mutants/render-rail.json.
import { describe, it, expect } from 'vitest'
import { paintObjects } from '../../objectCanvas'
import { paintGlyphMarkers, GLYPH_OF } from '../../markerPrimitive'
import {
  THEMES, newCanvas, fixtureBars, mappingFor, compareGolden, diffCount, pixelsOf, ALLOWED_DIFF_PX,
  paintLineSeries, paintCandles, sma, canvasLib,
} from './renderRail'

const bars = fixtureBars()
const m = mappingFor(bars)
const GLYPHS = ['circle', 'square', 'diamond', 'triangleup', 'triangledown', 'arrowup', 'arrowdown', 'xcross', 'cross', 'flag']

const line = (id, y, style, color, width = 2) => ({ id, x1: 20, y1: y, x2: 260, y2: y + 6, style, color, width })

/** Every scene: (ctx, theme, tweak) => void. `tweak` lets the controls draw a deliberately broken variant. */
export const SCENES = {
  'objects.lines': (ctx, theme, tweak = {}) => {
    paintCandles(ctx, bars, m, theme)
    const c = THEMES[theme].line
    paintObjects(ctx, { lines: [
      line(1, 92, 'solid', c),
      line(2, 98, tweak.dashedAs || 'dashed', c),
      line(3, 104, tweak.dottedAs || 'dotted', c),
      line(4, 110, 'arrow_right', c),
    ] }, m)
  },
  'objects.box': (ctx, theme) => {
    paintCandles(ctx, bars, m, theme)
    paintObjects(ctx, { boxes: [{ id: 1, left: 40, right: 140, top: 104, bottom: 98, bgcolor: 'rgba(41,98,255,0.25)',
      border_color: '#2962ff', border_width: 1, border_style: 'dashed' }] }, m)
  },
  'objects.glyphs': (ctx, theme) => {
    paintCandles(ctx, bars, m, theme)
    paintObjects(ctx, { labels: GLYPHS.map((style, i) => ({ id: i + 1, x: 20 + i * 24, y: bars[20 + i * 24].high + 1,
      yloc: 'price', text: '', style, color: i % 2 ? THEMES[theme].down : THEMES[theme].up, size: 'normal' })) }, m)
  },
  'series.line': (ctx, theme, tweak = {}) => {
    paintCandles(ctx, bars, m, theme)
    paintLineSeries(ctx, sma(bars, 20), m, { color: THEMES[theme].line, lineWidth: 2, lineStyle: tweak.lineStyle ?? 0 })
  },
  'series.dashed': (ctx, theme, tweak = {}) => {
    paintCandles(ctx, bars, m, theme)
    paintLineSeries(ctx, sma(bars, 20), m, { color: THEMES[theme].line, lineWidth: 2, lineStyle: tweak.lineStyle ?? 2 })
  },
  // ⭐ step 3c: the eight shapes LWC's markers cannot draw, through the glyph primitive's own painter, above and below
  'markers.glyphs': (ctx, theme) => {
    paintCandles(ctx, bars, m, theme)
    const byTime = new Map(bars.map((b) => [b.time, b]))
    const t = THEMES[theme]
    const markers = Object.keys(GLYPH_OF).map((shape, i) => ({ time: 20 + i * 30, shape,
      position: i % 2 ? 'belowBar' : 'aboveBar', color: i % 2 ? t.down : t.up, size: 1.5 }))
    markers.push({ time: 270, shape: 'labelDown', position: 'aboveBar', color: t.line, text: 'SELL' })
    paintGlyphMarkers(ctx, markers, { ...m, barAt: (tm) => byTime.get(tm) || null })
  },
  'series.dotted': (ctx, theme) => {
    paintCandles(ctx, bars, m, theme)
    paintLineSeries(ctx, sma(bars, 20), m, { color: THEMES[theme].line, lineWidth: 2, lineStyle: 1 })
  },
}

const draw = (scene, theme, tweak) => {
  const { canvas, ctx } = newCanvas(theme)
  SCENES[scene](ctx, theme, tweak)
  return canvas
}

describe('render rail: the controls', () => {
  it('CONTROL 1: the canvas package loads on this machine and really draws', () => {
    expect(typeof canvasLib().createCanvas).toBe('function')
    const blank = newCanvas('dark').canvas
    const drawn = draw('series.line', 'dark')
    expect(diffCount(pixelsOf(blank), pixelsOf(drawn))).toBeGreaterThan(1000)
  })

  it('CONTROL 2: the comparator sees a dash style (dashed vs dotted differ far beyond the allowance)', () => {
    for (const theme of Object.keys(THEMES)) {
      const a = draw('objects.lines', theme)
      const b = draw('objects.lines', theme, { dashedAs: 'dotted' })
      expect(diffCount(pixelsOf(a), pixelsOf(b))).toBeGreaterThan(ALLOWED_DIFF_PX * 4)
      const s = draw('series.line', theme)
      const d = draw('series.line', theme, { lineStyle: 2 })
      expect(diffCount(pixelsOf(s), pixelsOf(d))).toBeGreaterThan(ALLOWED_DIFF_PX * 4)
    }
  })

  it('CONTROL 3: a deliberately broken style (dash table flipped) fails its golden', async () => {
    const flipped = draw('objects.lines', 'dark', { dashedAs: 'dotted', dottedAs: 'dashed' })
    const r = await compareGolden('objects.lines.dark', flipped, { record: false })
    expect(r.missing, 'the golden must exist for the control to mean anything').toBe(false)
    expect(r.ok).toBe(false)
    const solidAsDashed = draw('series.dashed', 'light', { lineStyle: 0 })
    expect((await compareGolden('series.dashed.light', solidAsDashed, { record: false })).ok).toBe(false)
  })
})

describe('render rail: every scene matches its golden, in both themes', () => {
  for (const scene of Object.keys(SCENES)) {
    for (const theme of Object.keys(THEMES)) {
      it(`${scene} (${theme})`, async () => {
        const r = await compareGolden(`${scene}.${theme}`, draw(scene, theme))
        expect(r.missing, `no golden for ${scene}.${theme}: the actual PNG is under remote-out/render-rail/`).toBe(false)
        expect(r.diff, `${scene}.${theme} differs from its golden by ${r.diff} px`).toBeLessThanOrEqual(ALLOWED_DIFF_PX)
      })
    }
  }
})
