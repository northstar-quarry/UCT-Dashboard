// app/src/components/chart/engine/housePalette.js
//
// ⭐⭐ VISUAL STEP 5 (2026-12-08) — THE HOUSE PALETTE, THEME-AWARE. A line the conversation adds takes the next house
// slot (`applyPatch.LINE_COLORS`: the builder's gold, then the chart's own moving-average colours). Those were picked
// on the dark canvas, and on the light one three of them are pastel smudges (#4ade80 on white is 1.6:1). So a house
// colour is DRAWN in the variant of itself that reads on the canvas it is drawn on: the same hue, its OKLab lightness
// moved until it clears HOUSE_MIN_CONTRAST against that surface. Stored documents keep the house colour; only the
// drawing adapts, so a document moved between themes reads in both.
//
// ⛔ ONLY THE HOUSE'S OWN SLOTS, ONLY ON THE HOUSE'S OWN DOCUMENTS. A colour a member picked, or one an imported
// script wrote, is drawn exactly as written (`pool.withThemeColour`'s caller decides which documents are the house's).
import { parseHex, rgbToOklab, oklabToRgb, contrastRatio } from './oklab'

/** The house slots, in order: the builder's gold, then the chart's moving-average colours. Equal to
 *  `applyPatch.LINE_COLORS` (asserted in housePalette.test.js): written out, not imported, so the pool's import tree
 *  stays free of the chart settings module. */
export const HOUSE_SLOTS = Object.freeze(['#c9a84c', '#4ade80', '#f472b6', '#60a5fa', '#fb923c'])
/** WCAG's floor for graphics and large text: a line must clear it against the canvas. */
export const HOUSE_MIN_CONTRAST = 3

const isSlot = (hex) => typeof hex === 'string' && HOUSE_SLOTS.some((s) => s.toLowerCase() === hex.toLowerCase())
const hex2 = (v) => v.toString(16).padStart(2, '0')

/** Is `hex` one of the house slots? */
export const isHouseColour = isSlot

/**
 * `hex` as drawn on `surfaceHex`: a house slot that already reads (≥ HOUSE_MIN_CONTRAST) is unchanged; one that does
 * not has its OKLab lightness stepped away from the surface (darker on a light canvas, lighter on a dark one), hue and
 * chroma kept, until it does. Any other colour, or an unreadable surface, is returned untouched.
 */
export function houseColourOn(hex, surfaceHex) {
  if (!isSlot(hex) || !parseHex(surfaceHex)) return hex
  const base = String(hex).toLowerCase()
  if (contrastRatio(base, surfaceHex) >= HOUSE_MIN_CONTRAST) return base
  const lab = rgbToOklab(parseHex(base))
  const surfaceL = rgbToOklab(parseHex(surfaceHex)).L
  const dir = surfaceL > 0.6 ? -1 : 1
  for (let k = 1; k <= 60; k += 1) {
    const c = oklabToRgb({ L: Math.max(0, Math.min(1, lab.L + dir * 0.01 * k)), a: lab.a, b: lab.b })
    const out = `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`
    if (contrastRatio(out, surfaceHex) >= HOUSE_MIN_CONTRAST) return out
  }
  return dir < 0 ? '#000000' : '#ffffff'
}

/** The colour of the `n`-th house line (0-based) on `surfaceHex`. */
export const houseSlotOn = (n, surfaceHex) => houseColourOn(HOUSE_SLOTS[n % HOUSE_SLOTS.length], surfaceHex)
