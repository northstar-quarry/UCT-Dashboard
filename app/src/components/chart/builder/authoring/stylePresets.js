// app/src/components/chart/builder/authoring/stylePresets.js
//
// ⭐⭐ VISUAL STEP 6 (2026-12-08) — STYLE PRESETS BY PLAIN WORDS. "Make it neon", "print friendly", "colour-blind safe":
// five named looks, each a PURE map from a preset and the indicator's lines to `set_style` operations (the one op that
// already restyles a line), so a preset is undoable, reviewable and drawn by the renderer that draws everything else.
// No second styling engine: `applyPatch.set_style_preset` expands to exactly these ops.
//
// ⛔ ONLY VISIBLE NUMBER LINES ARE RESTYLED. A hidden helper, a yes/no output and a marker output keep their look: a
// preset is about how lines read against each other, and a marker's colour is its signal.

/** The five looks. `palette` is taken in line order (round again past its end); `lineStyles` likewise, when present,
 *  so a print preset tells lines apart without colour. Okabe–Ito (2008) is the colour-blind palette. */
export const STYLE_PRESETS = Object.freeze({
  minimal: Object.freeze({ palette: ['#c9a84c', '#9598a1', '#787b86', '#b2b5be', '#5d606b'], width: 1 }),
  neon: Object.freeze({ palette: ['#00f5ff', '#ff2bd6', '#39ff14', '#ffea00', '#ff5f1f'], width: 2, glow: true }),
  terminal: Object.freeze({ palette: ['#00ff41', '#7dff9a', '#00b32c', '#c8ffd1', '#008f11'], width: 1 }),
  print: Object.freeze({ palette: ['#000000', '#444444', '#000000', '#777777', '#222222'], width: 2,
    lineStyles: ['solid', 'dashed', 'dotted', 'largeDashed', 'solid'] }),
  colourblind: Object.freeze({ palette: ['#E69F00', '#56B4E9', '#009E73', '#F0E442', '#0072B2', '#D55E00', '#CC79A7'], width: 2 }),
})
export const STYLE_PRESET_NAMES = Object.freeze(Object.keys(STYLE_PRESETS))

/** The plain words each preset answers to (lower case; matched on word boundaries). */
export const PRESET_WORDS = Object.freeze({
  minimal: ['minimal', 'minimalist', 'clean', 'simple', 'subtle', 'understated', 'muted'],
  neon: ['neon', 'glow', 'glowing', 'vibrant', 'electric', 'cyberpunk'],
  terminal: ['terminal', 'matrix', 'hacker', 'green screen', 'phosphor', 'retro terminal'],
  print: ['print', 'printer', 'printing', 'paper', 'black and white', 'monochrome', 'grayscale', 'greyscale'],
  colourblind: ['colourblind', 'colorblind', 'colour blind', 'color blind', 'colour-blind', 'color-blind',
    'deuteranopia', 'protanopia', 'tritanopia', 'cvd safe'],
})

const escape = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The preset a sentence names, or null when it names none or more than one (never a guess between two). */
export function presetFromWords(text) {
  if (typeof text !== 'string' || !text.trim()) return null
  const t = text.toLowerCase()
  const hits = STYLE_PRESET_NAMES.filter((name) => PRESET_WORDS[name]
    .some((w) => new RegExp(`(^|[^a-z])${escape(w)}([^a-z]|$)`).test(t)))
  return hits.length === 1 ? hits[0] : null
}

/** The `set_style` ops a preset makes for `lines` (`[{key}]`, the visible number lines in order). */
export function presetOps(name, lines) {
  const p = STYLE_PRESETS[name]
  if (!p || !Array.isArray(lines)) return []
  // a histogram has no line to dash: it takes the colour and width only
  return lines.map((line, n) => ({
    op: 'set_style', output: line.key, color: p.palette[n % p.palette.length], width: p.width,
    ...(line.histogram ? {} : { lineStyle: p.lineStyles ? p.lineStyles[n % p.lineStyles.length] : 'solid' }),
    // ⭐ visual step 20 — the neon look glows, as the Look picker's does (a histogram has no line to glow);
    // every other look clears a glow an earlier neon left
    glow: p.glow === true && !line.histogram,
  }))
}

/** A sentence that ASKS FOR A LOOK: a look word plus a restyling frame, and nothing that builds or changes maths.
 *  ⛔ "simple moving average", "clean up the formula", "print the RSI above 70" name a look word and ask for no look:
 *  the frame and the maths words keep them on the ordinary path (the model), never a restyle. */
const LOOK_FRAME = /(^|[^a-z])(make|turn|give|use|keep|go|switch|style|restyle|theme|look|looks|colou?rs?|palette|friendly|safe|mode|scheme|preset)([^a-z]|$)/
const MATHS_WORDS = /(^|[^a-z])(average|ma|ema|sma|wma|rsi|macd|atr|vwap|bollinger|band|bands|cross|crosses|above|below|when|if|period|length|add|plot|signal|alert|formula|code|script|volume|price|close|open|high|low|marker|markers|condition)([^a-z]|$)/
export function presetAskOf(text) {
  const preset = presetFromWords(text)
  if (!preset) return null
  const t = text.toLowerCase()
  if (/[0-9]/.test(t) || MATHS_WORDS.test(t) || !LOOK_FRAME.test(t)) return null
  return preset
}

/** Plain-words restyling: the preset a sentence names and its ops for `lines`, or null. */
export function restyleFromWords(text, lines) {
  const preset = presetFromWords(text)
  return preset ? { preset, ops: presetOps(preset, lines) } : null
}
