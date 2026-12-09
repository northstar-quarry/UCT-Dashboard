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
import { gradientFillStyle } from '../../fillPrimitive'
import { HOUSE_SLOTS, houseColourOn } from '../../housePalette'
import { presetOps } from '../../../builder/authoring/stylePresets'
import { gradientPointColour } from '../../pool'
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
  // ⭐ step 12: AUTO-CONTRAST label text — yellow, white and blue bodies that name no text colour (dark ink on the
  // two light ones, white on the blue); `tweak.white` forces TradingView's plain white (the control)
  'labels.contrast': (ctx, theme, tweak = {}) => {
    paintCandles(ctx, bars, m, theme)
    const bodies = ['#ffeb3b', '#ffffff', '#2962ff']
    paintObjects(ctx, { labels: bodies.map((color, i) => ({ id: i + 1, x: 60 + i * 80, y: bars[60 + i * 80].high + 2,
      yloc: 'price', text: 'BREAKOUT', style: 'label_down', color, size: 'large',
      ...(tweak.white ? { textcolor: '#FFFFFF' } : {}) })) }, m)
  },
  // ⭐ step 4: Pine's gradient fill between two averages (the product's own canvas gradient), top colour at their high
  'fill.gradient': (ctx, theme) => {
    paintCandles(ctx, bars, m, theme)
    const fast = sma(bars, 10)
    const slow = sma(bars, 40)
    const byT = new Map(slow.map((p) => [p.time, p.value]))
    const pairs = fast.filter((p) => byT.has(p.time)).map((p) => ({ t: p.time, u: p.value, l: byT.get(p.time) }))
    ctx.save()
    const vs = pairs.flatMap((q) => [q.u, q.l])
    ctx.fillStyle = gradientFillStyle(ctx, { topValue: Math.max(...vs), bottomValue: Math.min(...vs),
      topColor: '#00C853CC', bottomColor: '#D5000033' }, m.priceToY)
    ctx.beginPath()
    pairs.forEach((q, i) => (i ? ctx.lineTo(m.timeToX(q.t), m.priceToY(q.u)) : ctx.moveTo(m.timeToX(q.t), m.priceToY(q.u))))
    for (let i = pairs.length - 1; i >= 0; i -= 1) ctx.lineTo(m.timeToX(pairs[i].t), m.priceToY(pairs[i].l))
    ctx.closePath()
    ctx.fill()
    ctx.restore()
  },
  // ⭐ step 4: a colour ramp (OKLab) on a line by its own value, each segment in its bar's colour
  'series.ramp': (ctx, theme, tweak = {}) => {
    paintCandles(ctx, bars, m, theme)
    const line = sma(bars, 20)
    const lo = Math.min(...line.map((p) => p.value))
    const hi = Math.max(...line.map((p) => p.value))
    const g = { a: 0, b: 0, transparency: null, space: tweak.space ?? 'oklab', fromHex: '#2962FF', toHex: '#FF6D00' }
    ctx.save()
    ctx.lineWidth = 3
    for (let i = 1; i < line.length; i += 1) {
      const w = (line[i].value - lo) / (hi - lo)
      ctx.strokeStyle = g.space === 'oklab' ? gradientPointColour(g, w) : (w > 0.5 ? g.toHex : g.fromHex)
      ctx.beginPath()
      ctx.moveTo(m.timeToX(line[i - 1].time), m.priceToY(line[i - 1].value))
      ctx.lineTo(m.timeToX(line[i].time), m.priceToY(line[i].value))
      ctx.stroke()
    }
    ctx.restore()
  },
  // ⭐ step 5: five house lines, each in its slot's variant for this canvas (the light goldens are the point)
  'house.palette': (ctx, theme, tweak = {}) => {
    paintCandles(ctx, bars, m, theme)
    HOUSE_SLOTS.forEach((slot, i) => {
      const color = tweak.raw ? slot : houseColourOn(slot, THEMES[theme].bg)
      paintLineSeries(ctx, sma(bars, [10, 20, 40, 80, 120][i]), m, { color, lineWidth: 2 })
    })
  },
  // ⭐ step 6: a look by name (the same ops `set_style_preset` applies), on three averages
  'preset.print': (ctx, theme) => paintPreset(ctx, theme, 'print'),
  'preset.colourblind': (ctx, theme) => paintPreset(ctx, theme, 'colourblind'),
  'series.dotted': (ctx, theme) => {
    paintCandles(ctx, bars, m, theme)
    paintLineSeries(ctx, sma(bars, 20), m, { color: THEMES[theme].line, lineWidth: 2, lineStyle: 1 })
  },
}

const LWC_STYLE = { solid: 0, dotted: 1, dashed: 2, largeDashed: 3 }
function paintPreset(ctx, theme, preset) {
  paintCandles(ctx, bars, m, theme)
  const periods = [10, 30, 100]
  presetOps(preset, periods.map((n) => ({ key: `ma${n}` }))).forEach((op, i) => {
    paintLineSeries(ctx, sma(bars, periods[i]), m, { color: op.color, lineWidth: op.width, lineStyle: LWC_STYLE[op.lineStyle] })
  })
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

describe('render rail: step 12 control', () => {
  it('CONTROL 6: plain white text on the light bodies fails the auto-contrast golden', async () => {
    expect((await compareGolden('labels.contrast.dark', draw('labels.contrast', 'dark', { white: true }), { record: false })).ok).toBe(false)
  })
})

describe('render rail: step 3c/4 controls', () => {
  it('CONTROL 5: on the light canvas the house variants are not the raw slots (and on the dark one they are)', () => {
    expect(diffCount(pixelsOf(draw('house.palette', 'light')), pixelsOf(draw('house.palette', 'light', { raw: true }))))
      .toBeGreaterThan(ALLOWED_DIFF_PX * 4)
    expect(diffCount(pixelsOf(draw('house.palette', 'dark')), pixelsOf(draw('house.palette', 'dark', { raw: true })))).toBe(0)
  })

  it('CONTROL 4: an OKLab ramp is not a two-colour switch (the comparator sees the blend)', () => {
    const a = draw('series.ramp', 'dark')
    const b = draw('series.ramp', 'dark', { space: 'none' })
    expect(diffCount(pixelsOf(a), pixelsOf(b))).toBeGreaterThan(ALLOWED_DIFF_PX * 4)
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
