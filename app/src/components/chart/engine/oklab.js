// app/src/components/chart/engine/oklab.js
//
// ⭐⭐ VISUAL STEP 4 (2026-12-08) — OKLAB, THE PERCEPTUAL BLEND. A colour ramp blended channel by channel in sRGB goes
// muddy through its middle (green to red passes through brown); OKLab (Björn Ottosson, 2020) blends so equal steps of
// the value look like equal steps of colour. Used by a conversation colour ramp (`colorGradient.space: 'oklab'`) and
// the house palette's contrast check; Pine's own gradients keep Pine's measured curve (`runtime/colours.fromGradient`).

const toLinear = (c) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
const toSrgb = (v) => {
  const c = v <= 0.0031308 ? 12.92 * v : 1.055 * (v ** (1 / 2.4)) - 0.055
  return Math.max(0, Math.min(255, Math.round(c * 255)))
}

/** `#RRGGBB` / `#RRGGBBAA` → `{r, g, b, a}` (bytes), or null. */
export function parseHex(hex) {
  const m = typeof hex === 'string' && /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(hex)
  if (!m) return null
  const n = parseInt(m[1], 16)
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: m[2] ? parseInt(m[2], 16) : 255 }
}

/** sRGB bytes → OKLab `{L, a, b}`. */
export function rgbToOklab({ r, g, b }) {
  const lr = toLinear(r); const lg = toLinear(g); const lb = toLinear(b)
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)
  return {
    L: 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  }
}

/** OKLab → sRGB bytes. */
export function oklabToRgb({ L, a, b }) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3
  return {
    r: toSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: toSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: toSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s),
  }
}

const hex2 = (v) => v.toString(16).padStart(2, '0').toUpperCase()

/** The colour at position `w` (clamped to 0..1, like `color.from_gradient`) between `fromHex` and `toHex`, blended in
 *  OKLab; alpha blends linearly. `#RRGGBB`, or `#RRGGBBAA` when the blend is not opaque. Null on an unreadable end. */
export function oklabBlendHex(fromHex, toHex, w) {
  const A = parseHex(fromHex)
  const B = parseHex(toHex)
  if (!A || !B || typeof w !== 'number' || Number.isNaN(w)) return null
  const t = Math.min(1, Math.max(0, w))
  const p = rgbToOklab(A)
  const q = rgbToOklab(B)
  const c = oklabToRgb({ L: p.L + (q.L - p.L) * t, a: p.a + (q.a - p.a) * t, b: p.b + (q.b - p.b) * t })
  const alpha = Math.round(A.a + (B.a - A.a) * t)
  return `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}${alpha === 255 ? '' : hex2(alpha)}`
}

/** WCAG relative luminance of `#RRGGBB` (0..1). */
export function luminance(hex) {
  const c = parseHex(hex)
  if (!c) return null
  return 0.2126 * toLinear(c.r) + 0.7152 * toLinear(c.g) + 0.0722 * toLinear(c.b)
}

/** WCAG contrast ratio of two colours (1..21). */
export function contrastRatio(x, y) {
  const a = luminance(x)
  const b = luminance(y)
  if (a === null || b === null) return null
  const [hi, lo] = a > b ? [a, b] : [b, a]
  return (hi + 0.05) / (lo + 0.05)
}
