// app/src/components/chart/engine/objectTextContrast.js
//
// ⭐⭐ (2026-12-12, lane V, dev set A: 22 JavaScript table builds) TEXT THAT NAMED NO COLOUR, READABLE ON WHAT IS UNDER IT.
//
// A JavaScript indicator's cell, label or box text with no colour fell to PINE's default (`objectDefaults.js`:
// `color.black`, #363A45 for a cell), which is near-invisible on the dark panels those scripts paint (#1E222D: 1.4:1).
// Pine's default is TradingView's, witnessed on v4, v5 and v6 captures, and STAYS for every Pine script. A JavaScript
// indicator exists on no other platform, so it has no vendor default to keep: its unset text takes the ink below.
// ⛔ A colour the script NAMED is never changed here.
import { parseHex, contrastRatio } from './oklab.js'

/** WCAG AA for body text: what an ink this module picks should reach. */
export const READABLE = 4.5
const LIGHT_INK = '#D1D4DC'
const DARK_INK = '#131722'
const WHITE = '#FFFFFF'
/** What is under a chart whose background is not one known colour (a gradient): read off its text colour. */
const GUESS_DARK = '#131722'

/** `#RRGGBB` / `#RRGGBBAA` / `rgba(r,g,b,a)` as `{r, g, b, a: 0..1}`, or null (no colour, or not one this reads). */
export function colourOf(c) {
  const h = parseHex(c)
  if (h) return { r: h.r, g: h.g, b: h.b, a: h.a / 255 }
  const m = typeof c === 'string' && /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(c)
  return m ? { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : Math.min(1, +m[4]) } : null
}

const hex = (c) => `#${[c.r, c.g, c.b].map((n) => Math.round(n).toString(16).padStart(2, '0')).join('')}`.toUpperCase()
const over = (top, base) => ({ r: top.r * top.a + base.r * (1 - top.a), g: top.g * top.a + base.g * (1 - top.a),
  b: top.b * top.a + base.b * (1 - top.a), a: 1 })

/** The opaque colour a reader sees behind the text: `layers` (bottom first) laid over the chart's background. */
export function backdrop(layers, theme) {
  const t = theme || {}
  let base = colourOf(t.bg)
  if (!base) {
    const fgOnDark = t.fg ? contrastRatio(t.fg, GUESS_DARK) : null
    const fgOnLight = t.fg ? contrastRatio(t.fg, WHITE) : null
    base = colourOf(fgOnDark !== null && fgOnLight > fgOnDark ? WHITE : GUESS_DARK)
  }
  for (const layer of layers) { const c = colourOf(layer); if (c) base = over(c, base) }
  return hex(base)
}

/** The ink for text that named no colour: the chart's own text colour when it reads there, else the first house ink
 *  that does, else whichever reads best. */
export function readableInk(layers, theme) {
  const bg = backdrop(layers, theme)
  const inks = [...(theme && parseHex(theme.fg) ? [theme.fg] : []), LIGHT_INK, DARK_INK, WHITE]
  const good = inks.find((c) => contrastRatio(c, bg) >= READABLE)
  return good || inks.reduce((a, b) => (contrastRatio(b, bg) > contrastRatio(a, bg) ? b : a))
}

const BARE_LABELS = new Set(['none', 'text_outline'])
const GLYPH_LABELS = new Set(['arrowup', 'arrowdown', 'triangleup', 'triangledown', 'xcross', 'cross', 'flag', 'circle',
  'square', 'diamond'])
/** What is behind a label's text: its body, or the chart for a label with none (its glyph stands beside the text). */
export const labelLayers = (style, color) => (BARE_LABELS.has(style) || GLYPH_LABELS.has(style) ? [] : [color])

/** Every text a render state draws, `{kind, text, color, bg}` with `bg` the opaque colour behind it, one row per
 *  (kind, colour, background): what the door's contrast check reads (`door_self_verify.check_text_contrast`). */
export function drawnTexts(state, theme, max = 40) {
  const out = new Map()
  const add = (kind, text, color, layers) => {
    if (!text || !String(text).trim() || typeof color !== 'string') return
    const bg = backdrop(layers, theme)
    const k = `${kind}|${color}|${bg}`
    if (!out.has(k) && out.size < max) out.set(k, { kind, text: String(text).slice(0, 40), color, bg })
  }
  for (const t of state.tables || []) for (const c of t.cells) add('cell', c.text, c.text_color, [t.bgcolor, c.bgcolor])
  for (const l of state.labels || []) add('label', l.text, l.textcolor, labelLayers(l.style, l.color))
  for (const b of state.boxes || []) add('box', b.text, b.text_color, [b.bgcolor])
  return [...out.values()]
}
