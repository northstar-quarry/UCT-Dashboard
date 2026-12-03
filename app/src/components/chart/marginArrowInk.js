// ── MARGIN-ARROW INK (owner 2026-12-02) ─────────────────────────────────────────────────────────────────────────
// The margin arrows were the dark theme's muted gray at 55% opacity: on a light canvas (the owner's TC2000 board, teal
// to cream) they nearly vanished. Owner, verbatim: "we should have it be standard easier to see and fit whatever color
// the user has as their canvas settings". So the default ink is DERIVED from the canvas at the arrow's own height: the
// canvas's own color pushed toward black or white until it clears WCAG 7:1 (4.5:1 where 7 is out of reach). A member's custom
// color is used as is. The halo is always the local canvas, so an arrow stays separate from candles and grid lines.
// Pure: no DOM. Railed: marginArrowInk.test.js.
import { parseColor, sampleGradient } from '../../utils/dividerColor'

/** The right-click picker's presets: strong colors that read on most canvases; Auto stays the one that always fits. */
export const MARGIN_ARROW_PRESETS = Object.freeze(['#c9a227', '#ffffff', '#000000', '#2f6bff', '#ff7a00', '#e3008c', '#16a34a', '#dc2626'])

const rgbStr = ([r, g, b]) => `rgb(${r}, ${g}, ${b})`
const FALLBACK = Object.freeze({ ink: 'rgb(216, 210, 194)', halo: 'rgb(14, 15, 13)' })
// The aim is WCAG AAA 7:1 (a thin 10 px arrow needs more than body text's minimum to stand out); the floor, 4.5:1, is
// always reached at full black or white, which is where a canvas that cannot reach 7 (a mid-gray) ends up.
const AIM_CONTRAST = 7
const STEPS = [0.55, 0.65, 0.75, 0.85, 0.95, 1]

const lin = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
const wcagLum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)

/** WCAG 2 contrast ratio of two [r,g,b] colors, 1..21. */
export function contrastRatio(a, b) {
  const la = wcagLum(a), lb = wcagLum(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/** The canvas color at height `t` (0 = top, 1 = bottom) of a top→bottom canvas; a solid canvas passes the same color
 *  twice. An unreadable end falls back to `top`. */
export function canvasAt(top, bottom, t) {
  return sampleGradient(top, bottom, t) || top
}

/** { ink, halo } for an arrow drawn on `canvas`. `custom` (a member's color) wins as the ink. Always returns. */
export function marginInkFor(canvas, custom = null) {
  const bg = parseColor(canvas)
  if (!bg) return FALLBACK
  const halo = rgbStr(bg)
  const own = custom ? parseColor(custom) : null
  if (own) return { ink: rgbStr(own), halo }
  // the side with more room: black or white, whichever the canvas contrasts better against
  const target = contrastRatio([0, 0, 0], bg) >= contrastRatio([255, 255, 255], bg) ? [0, 0, 0] : [255, 255, 255]
  // the least push that reaches the aim; a canvas that cannot reach it (a mid-gray) gets the full push, >= the floor
  let ink = target
  for (const k of STEPS) {
    const c = bg.map((v, i) => Math.round(v + (target[i] - v) * k))
    if (contrastRatio(c, bg) >= AIM_CONTRAST) { ink = c; break }
  }
  return { ink: rgbStr(ink), halo }
}

/** A picker's color (`#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()`/`rgba()`) as the `#rrggbb` the saved field holds; alpha is
 *  dropped (an arrow is drawn opaque). null when unreadable. */
export function hex6Of(color) {
  const rgb = parseColor(color)
  if (!rgb) return null
  return '#' + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')
}
