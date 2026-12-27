// app/src/components/chart/engine/objectTheme.js
//
// ─── ⭐⭐ C37 — `chart.fg_color` / `chart.bg_color`: THE CHART'S OWN COLOURS ────
//
// Pine's two theme built-ins are not colours a script chooses; they are the
// colours of the chart the script is running on (its background, and the
// foreground that reads against it). On TradingView that is TradingView's
// theme; on our chart it is the member's own chart settings. So neither can be
// folded to a hex when a script is translated — the translation is one document
// and the chart it lands on is not known until it is drawn.
//
// THE RULE, stated once:
//   · the translator carries a theme colour as a REFERENCE — the Pine name
//     itself (`chart.fg_color`), optionally with the transparency a `color.new`
//     set on it (`chart.fg_color@80`);
//   · the reference rides every colour channel as an ordinary colour string
//     (an object's `{c:'lit'}` literal, a plot's `color` / `colorUp` /
//     `colorDown` / palette entry), so no channel grows a new shape;
//   · it is RESOLVED WHERE IT IS DRAWN, against the chart's own settings
//     (`chartThemeOf`): foreground = the chart's text colour where it reads on
//     the background (`foregroundOn`), background = its solid background;
//   · ⛔ NEVER TradingView's theme colours in place of ones that read here (an
//     unreadable foreground is the manual's: `foregroundOn`). A vendor capture records what
//     TradingView drew on ITS theme (`#0f0f0f` text on white, measured on
//     trend-duration-forecast 2026-09-28); our chart is a different chart, and
//     the same script is CORRECT here when it wears our chart's colours. The
//     colour column therefore grades a theme reference as THEME-RELATIVE —
//     neither agreeing nor mismatching.
//
// ⛔ WHAT IS NOT SERVED, by name:
//   · a GRADIENT chart background. Pine's reference says `chart.bg_color` is
//     then "the middle point of the gradient"; no capture shows it, so the
//     reference resolves to nothing there and the slot keeps the renderer's
//     default (`unresolvedReason`: `theme:gradient-background`). Settles it:
//     capture Q-T1 (`vw-chart-theme.pine` under a solid light, a solid dark and
//     a gradient background).
//   · a channel READ of a theme colour (`color.r(chart.bg_color)`) or a
//     comparison against one (`chart.bg_color == color.white`) where the values
//     are not computed FOR a chart (a scan, an alert). On a chart the run is
//     handed the chart's two colours (`withChartColours`, engine 153).
//
// One authority: the translator (`pine.js`), the object runtime
// (`objectProgram.js::withObjectTransparency`), the render state and the plot
// pool all ask THIS file what a reference is and what it resolves to.

import { contrastRatio } from './oklab.js'

/** The two Pine names, which are also the reference strings. */
export const THEME_FG = 'chart.fg_color'
export const THEME_BG = 'chart.bg_color'
export const THEME_NAMES = Object.freeze([THEME_FG, THEME_BG])

const TOKEN = /^chart\.(fg|bg)_color(?:@(\d{1,3}))?$/

// ─── ⭐⭐ ENGINE 153 — A SCRIPT THAT COMPUTES WITH THE CHART'S COLOURS ────────────────────────────
//
// `dark = color.r(chart.bg_color) < 128`, `chart.bg_color == color.white`, a gradient that ends in the background: the answer is this
// chart's, so the run is computed for it. The binder joins the chart's two colours to such an instance's settings under their own Pine
// names (after validation, as `numberSettings.withNumbers` joins a changed length): every memo, worker and prepared switch already keys
// on the settings, so a member who changes theme gets the script computed again. ⛔ A gradient background has no one colour (Q-T1): none
// is handed, and the read stops by name as it did.

const VALUE_READ = /\bcolor\.(?:[rgbt]|from_gradient)\s*\(|\bna\s*\(\s*chart\.(?:bg|fg)_color|\bchart\.(?:bg|fg)_color\s*[=!]=|[=!]=\s*chart\.(?:bg|fg)_color|=\s*chart\.(?:bg|fg)_color\s*(?:\/\/.*)?$/m
/** Does this Pine compute with one of the two (rather than only paint with them)? Never too narrow; too wide costs a run on a theme change. */
export const readsThemeValue = (source) => typeof source === 'string' && /\bchart\.(?:bg|fg)_color\b/.test(source) && VALUE_READ.test(source)

/** The chart's colours among `inputs`: `{[Pine name]: '#RRGGBB'}`, or null. */
export function chartColoursIn(inputs) {
  const own = inputs && typeof inputs === 'object' ? THEME_NAMES.filter((n) => typeof inputs[n] === 'string' && HEX6.test(inputs[n])) : []
  return own.length ? Object.fromEntries(own.map((n) => [n, inputs[n]])) : null
}

const _computesWithTheme = new WeakMap()
const _joined = new WeakMap()
/** The instance as the engine reads it on a chart of these colours: the SAME object unless its script computes with them. */
export function withChartColours(inst, def, theme) {
  if (!inst || !def || typeof def !== 'object' || !theme) return inst
  let reads = _computesWithTheme.get(def)
  if (reads === undefined) {
    const c = def.compute || {}
    reads = readsThemeValue(c.source) || readsThemeValue(c.runtimeObjects && c.runtimeObjects.source)
    _computesWithTheme.set(def, reads)
  }
  if (!reads) return inst
  const own = chartColoursIn({ [THEME_FG]: theme.fg, [THEME_BG]: theme.bg })
  if (!own) return inst
  const sig = JSON.stringify(own)
  const hit = _joined.get(inst)
  if (hit && hit.sig === sig) return hit.out
  const out = { ...inst, inputs: { ...(inst.inputs || {}), ...own } }
  _joined.set(inst, { sig, out })
  return out
}

/** Is this colour string a theme reference (with or without a transparency)? */
export function isThemeColour(c) {
  return typeof c === 'string' && TOKEN.test(c)
}

/** `{which: 'fg'|'bg', transparency: 0..100}` of a reference, else null. */
export function parseThemeColour(c) {
  const m = typeof c === 'string' ? TOKEN.exec(c) : null
  if (!m) return null
  const t = m[2] === undefined ? 0 : Number(m[2])
  if (!Number.isInteger(t) || t < 0 || t > 100) return null
  return { which: m[1], transparency: t }
}

/** A reference with its transparency SET to the whole number `t` (Pine's
 *  `color.new` replaces a base's transparency, never stacks). Null for anything
 *  that is not a reference or a transparency outside 0..100. */
export function themeColourWithTransparency(c, t) {
  const p = parseThemeColour(c)
  if (!p || !Number.isInteger(t) || t < 0 || t > 100) return null
  const name = p.which === 'fg' ? THEME_FG : THEME_BG
  return t === 0 ? name : `${name}@${t}`
}

const HEX6 = /^#([0-9a-f]{6})$/i
const HEX3 = /^#([0-9a-f]{3})$/i

/** `#RRGGBB` of a settings colour, or null when it is not a plain opaque hex
 *  (the chart's two colours are stored as hex by the settings panel; anything
 *  else is not a colour this file can put a transparency on). */
function plainHex(c) {
  if (typeof c !== 'string') return null
  const s = c.trim()
  if (HEX6.test(s)) return s.toUpperCase()
  const m = HEX3.exec(s)
  return m ? `#${m[1].split('').map((x) => x + x).join('')}`.toUpperCase() : null
}

/**
 * The chart's own two colours, from its merged settings.
 *
 * @param {object} settings  `mergeChartSettings(...)` output (or any object
 *        carrying `textColor`, `background`, `bgMode`)
 * @returns {{fg: string|null, bg: string|null, reason: string|null}}
 */
/** ⭐⭐ (2026-12-12, lane V) `chart.fg_color` READS AGAINST THE BACKGROUND. TradingView's manual (concepts/chart-information):
 *  "Stores a grayscale color that provides high contrast with most chart background colors. For dark backgrounds, the color
 *  is `#dbdbdb`. For light backgrounds, the color is `#0f0f0f`"; the light half is witnessed (capture
 *  `vw-theme-colours-spy-1d-2026-10-01`, 15/15/15 on white), a dark capture is still owed. ⚰️ Ours was the axis's text colour
 *  as it stands: a quiet grey at 3.3:1 on the default dark chart, worn by every script's text. The member's colour is kept
 *  wherever it reads (4.5:1, WCAG AA); else whichever of the manual's two reads better. */
const READS = 4.5
const PINE_FG = Object.freeze(['#DBDBDB', '#0F0F0F'])
function foregroundOn(fg, bg) {
  if (!fg || !bg || contrastRatio(fg, bg) >= READS) return fg
  return contrastRatio(PINE_FG[0], bg) >= contrastRatio(PINE_FG[1], bg) ? PINE_FG[0] : PINE_FG[1]
}

export function chartThemeOf(settings) {
  const s = settings && typeof settings === 'object' ? settings : {}
  const fg = plainHex(s.textColor)
  // ⛔ A gradient background has no one colour, and the value Pine returns for it
  // is documented, not witnessed (Q-T1) — unresolved, by name.
  if (s.bgMode === 'gradient') return { fg, bg: null, reason: 'theme:gradient-background' }
  const bg = plainHex(s.background)
  return { fg: foregroundOn(fg, bg), bg, reason: null }
}

/**
 * A colour string as it is DRAWN on a chart whose theme is `theme`: a theme
 * reference becomes that chart's colour (`#RRGGBB`, or `#RRGGBBAA` with the
 * reference's transparency, alpha `round((1 − t/100) × 255)` — the object
 * lane's one formula); any other string is returned untouched.
 *
 * ⛔ A reference the theme cannot answer (no theme handed in, a gradient
 * background) resolves to `undefined` — "this slot has no colour of its own",
 * which every renderer already answers with its default — never to a guess.
 */
export function resolveThemeColour(c, theme) {
  const p = parseThemeColour(c)
  if (!p) return c
  const base = theme && (p.which === 'fg' ? theme.fg : theme.bg)
  if (typeof base !== 'string' || !HEX6.test(base)) return undefined
  if (p.transparency === 0) return base
  const alpha = Math.round((1 - p.transparency / 100) * 255)
  return base + alpha.toString(16).padStart(2, '0').toUpperCase()
}

// ─── ⭐⭐ ENGINE 84 (CO-2) — THE SAME REFERENCE, CARRIED AS A NUMBER ON THE RUNTIME LANE ─────
//
// The runtime lane holds a colour as a NUMBER, the packed `0xTTBBGGRR` integer (`runtime/colours.js`), so a
// reference string cannot ride its stack. It rides as a number OUTSIDE every packed colour instead: a 32-bit
// colour is at most 0xFFFFFFFF, and a reference is `THEME_PACKED_BASE` (2^32) + 256·which + transparency, exact
// in a float64. It is turned back into the SAME reference string (`themeColourOfPacked`) wherever the run's
// colour leaves the run for a drawing — an object's colour slot (`colours.js::packedToObjectHex`) or a per-bar
// colour column (`pool.js::packedPointColour`) — and resolved there, as every other reference is, by
// `resolveThemeColour` against the chart it is drawn on. One rule, one resolver, two carriers of one name.
// ⛔ A number in this range is never a colour's components: what reads components (a gradient's endpoints, a
// comparison) stops by name where a reference reaches it (`colours.js`), because the chart's colour is not in
// the computation.

/** The first number above every packed colour: a theme reference on the runtime lane. */
export const THEME_PACKED_BASE = 2 ** 32
const PACKED_BG = 256

/** A reference string (`chart.fg_color`, `chart.bg_color@40`) as the runtime lane's number, or null. */
export function packedThemeColour(c) {
  const p = parseThemeColour(c)
  if (!p) return null
  return THEME_PACKED_BASE + (p.which === 'bg' ? PACKED_BG : 0) + p.transparency
}

/** The runtime lane's number back as its reference string, or null for anything that is not one. */
export function themeColourOfPacked(v) {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < THEME_PACKED_BASE) return null
  const k = v - THEME_PACKED_BASE
  const which = k >= PACKED_BG ? 'bg' : 'fg'
  const t = which === 'bg' ? k - PACKED_BG : k
  if (t < 0 || t > 100) return null
  return themeColourWithTransparency(which === 'fg' ? THEME_FG : THEME_BG, t)
}
