// app/src/components/chart/engine/__tests__/renderRail/renderRail.js
//
// ⭐ THE RENDER-AND-COMPARE RAIL'S RIG (visual plan step 2, 2026-12-07). A recording stub can say WHICH calls the painter
// made; only pixels say what a member SEES. This draws a scene on a real 2D canvas (@napi-rs/canvas, already in the
// lockfile through pdfjs-dist and installed on the linux runners) and compares it with a committed golden PNG.
//
// Fixed on purpose: 800x400, DPR 1, a seeded 300-bar fixture, ONE pinned font (`RAIL_FONT_PATH`). A golden is refreshed
// only by deleting it: the rail then FAILS and writes the actual PNG under remote-out/render-rail/ for a reviewer's eye
// (`python tools/remote_tests.py --vitest <this folder> --download <dir>`), and that file is what gets committed.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

export const W = 800
export const H = 400
export const THEMES = Object.freeze({
  dark: { bg: '#131722', fg: '#d1d4dc', up: '#26a69a', down: '#ef5350', line: '#2962ff' },
  light: { bg: '#ffffff', fg: '#131722', up: '#089981', down: '#f23645', line: '#2962ff' },
})

/** The ONE font the rail draws text in: the repo's own DejaVu Sans, registered as `sans-serif` (the family the
painters ask for). (2026-12-10) Text drawn in the runner's DEFAULT font made `markers.glyphs` differ by ~105 px on
runner image ubuntu-26.04 20261207 (pass on 20261129) and by 83 px on Windows: the golden measured the machine, not the painter. */
export const RAIL_FONT_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..', '..', '..',
  'api', 'services', 'desk_assets', 'DejaVuSans.ttf')
let _lib = null

/** The canvas package with the rail's font registered, or a thrown error: a rail that cannot draw (or cannot pin its
 * font) must fail, never pass by skipping. */
export function canvasLib() {
  if (_lib) return _lib
  const require = createRequire(import.meta.url)
  const lib = require('@napi-rs/canvas')
  if (!lib.GlobalFonts.registerFromPath(RAIL_FONT_PATH, 'sans-serif')) throw new Error(`render rail: cannot register ${RAIL_FONT_PATH}`)
  _lib = lib
  return lib
}

/** A seeded 300-bar fixture (mulberry32): the same bars on every run and every machine. */
export function fixtureBars(n = 300, seed = 20261207) {
  let a = seed >>> 0
  const rnd = () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const bars = []
  let c = 100
  for (let i = 0; i < n; i += 1) {
    const o = c
    c = Math.max(5, o + (rnd() - 0.5) * 4)
    const h = Math.max(o, c) + rnd() * 1.5
    const l = Math.min(o, c) - rnd() * 1.5
    bars.push({ time: i, open: o, high: h, low: l, close: c })
  }
  return bars
}

/** Time and price to pixels over the fixture (time = bar index), with a 60px price-scale inset on the right. */
export function mappingFor(bars, { rightInset = 60 } = {}) {
  let lo = Infinity
  let hi = -Infinity
  for (const b of bars) { if (b.low < lo) lo = b.low; if (b.high > hi) hi = b.high }
  const plotW = W - rightInset
  const dx = plotW / bars.length
  return {
    width: W, height: H, rightInset,
    timeToX: (t) => (t >= 0 && t < bars.length ? Math.round((t + 0.5) * dx) + 0.5 : null),
    priceToY: (p) => Math.round(H - 10 - ((p - lo) / (hi - lo)) * (H - 20)) + 0.5,
  }
}

/** A blank 800x400 canvas painted with the theme's background. */
export function newCanvas(theme) {
  const { createCanvas } = canvasLib()
  const canvas = createCanvas(W, H)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = THEMES[theme].bg
  ctx.fillRect(0, 0, W, H)
  return { canvas, ctx }
}

/** Pixels that differ by more than `tol` in any channel. */
export function diffCount(a, b, tol = 8) {
  if (a.length !== b.length) return Infinity
  let n = 0
  for (let i = 0; i < a.length; i += 4) {
    if (Math.abs(a[i] - b[i]) > tol || Math.abs(a[i + 1] - b[i + 1]) > tol
      || Math.abs(a[i + 2] - b[i + 2]) > tol || Math.abs(a[i + 3] - b[i + 3]) > tol) n += 1
  }
  return n
}

export const pixelsOf = (canvas) => canvas.getContext('2d').getImageData(0, 0, W, H).data

const GOLDEN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'goldens')
const OUT_DIR = path.resolve(process.cwd(), '..', 'remote-out', 'render-rail')

/** Pixels allowed to differ from a golden (anti-aliasing at a stroke's edge); a real change moves hundreds. */
export const ALLOWED_DIFF_PX = 24

/**
 * Compare a drawn canvas with `goldens/<name>.png`. Returns { ok, diff, missing }. On a miss or a mismatch the
 * actual PNG is written under remote-out/render-rail/ so the run's artifact carries it.
 */
export async function compareGolden(name, canvas, { record = true } = {}) {
  const { loadImage, createCanvas } = canvasLib()
  const file = path.join(GOLDEN_DIR, `${name}.png`)
  const write = () => {
    if (!record) return
    fs.mkdirSync(OUT_DIR, { recursive: true })
    fs.writeFileSync(path.join(OUT_DIR, `${name}.png`), canvas.toBuffer('image/png'))
  }
  if (!fs.existsSync(file)) { write(); return { ok: false, missing: true, diff: Infinity } }
  const img = await loadImage(fs.readFileSync(file))
  const g = createCanvas(W, H)
  g.getContext('2d').drawImage(img, 0, 0)
  const diff = diffCount(pixelsOf(canvas), pixelsOf(g))
  const ok = diff <= ALLOWED_DIFF_PX
  if (!ok) write()
  return { ok, missing: false, diff }
}

/**
 * The series painter: what lightweight-charts draws for a line series' `lineStyle` / `lineWidth` / `color`, on a real
 * canvas. LWC's own LineStyle enum: 0 Solid, 1 Dotted, 2 Dashed, 3 LargeDashed, 4 SparseDotted, and its own dash
 * patterns (in units of the line width), so a lane that hands LWC a `lineStyle` is drawn here as LWC draws it.
 */
export const LWC_DASH = Object.freeze({ 0: [], 1: [1, 1], 2: [2, 2], 3: [6, 6], 4: [1, 4] })
export function paintLineSeries(ctx, points, m, { color = '#2962ff', lineWidth = 1, lineStyle = 0 } = {}) {
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = lineWidth
  ctx.setLineDash((LWC_DASH[lineStyle] || []).map((v) => v * lineWidth))
  ctx.beginPath()
  let started = false
  for (const p of points) {
    const x = m.timeToX(p.time)
    const y = m.priceToY(p.value)
    if (x == null || y == null) { started = false; continue }
    if (!started) { ctx.moveTo(x, y); started = true } else ctx.lineTo(x, y)
  }
  ctx.stroke()
  ctx.restore()
}

/** Candles, as the base of every scene (so a style is judged on the chart a member sees, not on a blank pane). */
export function paintCandles(ctx, bars, m, theme) {
  const t = THEMES[theme]
  for (const b of bars) {
    const x = m.timeToX(b.time)
    const up = b.close >= b.open
    ctx.fillStyle = up ? t.up : t.down
    ctx.fillRect(Math.round(x - 0.5), Math.min(m.priceToY(b.high), m.priceToY(b.low)), 1,
      Math.abs(m.priceToY(b.high) - m.priceToY(b.low)) || 1)
    const yo = m.priceToY(b.open)
    const yc = m.priceToY(b.close)
    ctx.fillRect(Math.round(x - 0.5) - 0.5, Math.min(yo, yc), 2, Math.abs(yc - yo) || 1)
  }
}

/** A simple moving average of the closes: the line every series scene draws. */
export function sma(bars, n) {
  const out = []
  let s = 0
  for (let i = 0; i < bars.length; i += 1) {
    s += bars[i].close
    if (i >= n) s -= bars[i - n].close
    if (i >= n - 1) out.push({ time: bars[i].time, value: s / n })
  }
  return out
}
