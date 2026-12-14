/* ── UCT App Themes ──────────────────────────────────────────────────────────
   A catalog of app-wide visual "skins" (the app-theme sibling of the /charts UCT
   Chart Themes). Each theme restyles the page chrome only — background/surface/
   border tones, text tone, and a single per-theme accent that replaces the brand
   gold. It does NOT touch charts (StockChart ignores the app theme) and it does
   NOT change gain=green / loss=red (those stay constant across every theme).

   HOW IT'S APPLIED (see components/Layout.jsx): the stored `theme` pref holds a
   value like `uct:slate`. We set data-theme to the theme's BASE ('oled' for dark
   themes, 'light' for light themes) so every token the theme doesn't override
   falls back to a sensible, already-legible value (gain/loss, glass, shadows,
   menus…), THEN write the theme's specific tokens as inline custom properties on
   <html>. Switching away clears those inline properties.

   OLED Black and Light remain the two always-present base themes and are NOT in
   this catalog — they're plain data-theme values with no inline overrides. */

// "#rrggbb" -> "r, g, b"
function triplet(hex) {
  const h = hex.replace('#', '')
  const n = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h, 16)
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`
}

// Expand an accent hex into the three gold-slot tokens the UI reads for accents.
// --accent is defined as var(--ut-gold) in tokens.css, so overriding --ut-gold
// cascades to every var(--accent) use for free. dim = subtle fill, glow = border.
function accentVars(hex, dim, glow) {
  const t = triplet(hex)
  return {
    '--ut-gold': hex,
    '--ut-gold-dim': `rgba(${t}, ${dim})`,
    '--ut-gold-glow': `rgba(${t}, ${glow})`,
  }
}

// Dark-family theme. `p` = { bg, surface, elevated, hover, border, borderAccent,
// text, muted, bright, heading, accent }.
function dark(id, name, p) {
  return {
    id, name, family: 'dark', accent: p.accent,
    tokens: {
      '--bg': p.bg, '--bg-surface': p.surface, '--bg-elevated': p.elevated,
      '--bg-hover': p.hover, '--border': p.border, '--border-accent': p.borderAccent,
      // OWNER DECISION (2026-08-27): dark themes INHERIT the base bright text tokens
      // (tokens.css :root — --text #f0efea / --text-bright #f8f7f3 / --text-heading
      // #fff / --text-muted #cfcac0) instead of each setting its own muted grey, so
      // body/nav text stands out just as bright as on Graphite/OLED across EVERY
      // theme. Themes now vary bg/surface/border/accent only. Restore per-theme text
      // by re-adding '--text': p.text etc. here (p.text/muted/bright/heading are still
      // supplied in each theme's palette).
      // OWNER DECISION (2026-08-24): the app accent is PINNED to the warm brand
      // gold on every theme. Restore per-theme accents by swapping '#dcbb5e' → p.accent.
      ...accentVars('#dcbb5e', 0.12, 0.30),
    },
  }
}

// Light-family theme. Base = the [data-theme="light"] block, which already inverts
// text to near-black and darkens gain/loss, so a light theme mainly retints the
// background ramp + border and supplies a darkened accent legible on white.
function light(id, name, p) {
  return {
    id, name, family: 'light', accent: p.accent,
    tokens: {
      '--bg': p.bg, '--bg-surface': p.surface, '--bg-elevated': p.elevated,
      '--bg-hover': p.hover, '--border': p.border, '--border-accent': p.borderAccent,
      ...(p.text ? { '--text': p.text, '--text-muted': p.muted, '--text-bright': p.bright, '--text-heading': p.heading } : {}),
      // Pinned gold (darkened for legibility on light bg) — see the dark() note.
      ...accentVars('#7a5c16', 0.10, 0.24),
    },
  }
}

// The picker's filter pills — the same groups as the UCT Chart Themes gallery (chartThemes THEME_FAMILIES).
// A theme's `group` matches one of these ids.
export const APP_THEME_FAMILIES = [
  { id: 'dark', label: 'Dark' },
  { id: 'light', label: 'Light' },
  { id: 'gradient', label: 'Gradient' },
  { id: 'vibrant', label: 'Vibrant' },
  { id: 'muted', label: 'Muted' },
  { id: 'mono', label: 'Mono' },
  { id: 'contrast', label: 'High Contrast' },
]

export const APP_THEMES = [
  // ── Dark (12) — muted, smooth, one accent each ──
  dark('slate', 'Slate', {
    bg: '#0f1216', surface: '#161a20', elevated: '#1c222a', hover: '#232a34',
    border: '#262d38', borderAccent: '#333d4a',
    text: '#b0b3b9', muted: '#7c8698', bright: '#dfe6ef', heading: '#f0f4f9', accent: '#6ea8fe' }),
  dark('graphite', 'Graphite', {
    bg: '#101012', surface: '#17181b', elevated: '#1d1f23', hover: '#24262b',
    border: '#2a2c31', borderAccent: '#383b41',
    text: '#b0b2b8', muted: '#7f8288', bright: '#e4e6ea', heading: '#f2f3f5', accent: '#9aa7b4' }),
  dark('carbon', 'Carbon', {
    bg: '#0a0b0c', surface: '#121315', elevated: '#191a1d', hover: '#202225',
    border: '#26282c', borderAccent: '#34373c',
    text: '#b0b2b7', muted: '#7c7f85', bright: '#e2e4e8', heading: '#f0f1f3', accent: '#4fd1c5' }),
  dark('navy', 'Midnight Navy', {
    bg: '#0b1020', surface: '#121a2e', elevated: '#182238', hover: '#1f2b44',
    border: '#26324c', borderAccent: '#33415f',
    text: '#b0b3ba', muted: '#74809a', bright: '#dbe3f2', heading: '#eef2fb', accent: '#5b9bff' }),
  dark('forest', 'Deep Forest', {
    bg: '#0a0f0c', surface: '#111813', elevated: '#16201a', hover: '#1d2921',
    border: '#24322a', borderAccent: '#324237',
    text: '#b0b4b0', muted: '#75847b', bright: '#dde8e1', heading: '#eef4f0', accent: '#46c37d' }),
  dark('espresso', 'Espresso', {
    bg: '#0f0b08', surface: '#17120d', elevated: '#1e1811', hover: '#262016',
    border: '#2e2519', borderAccent: '#3d3220',
    text: '#b8b2a6', muted: '#897e6c', bright: '#ece2d2', heading: '#f5ecdc', accent: '#e0a35e' }),
  dark('plum', 'Plum', {
    bg: '#0f0a12', surface: '#17111c', elevated: '#1e1724', hover: '#261e2e',
    border: '#2e2438', borderAccent: '#3d3149',
    text: '#b3afba', muted: '#837a8f', bright: '#e5dded', heading: '#f1ebf6', accent: '#b48bf0' }),
  dark('nord', 'Nord', {
    bg: '#12161c', surface: '#1a1f27', elevated: '#212731', hover: '#2a313c',
    border: '#313947', borderAccent: '#3f4a5b',
    text: '#b1b5bc', muted: '#7e8797', bright: '#e0e6ee', heading: '#eff3f8', accent: '#88c0d0' }),
  dark('gunmetal', 'Gunmetal', {
    bg: '#0d1013', surface: '#14181c', elevated: '#1a1f24', hover: '#21272d',
    border: '#282f36', borderAccent: '#363f48',
    text: '#b0b3b8', muted: '#78818b', bright: '#dfe5ea', heading: '#eef2f5', accent: '#5ec8c2' }),
  dark('bordeaux', 'Bordeaux', {
    bg: '#120a0c', surface: '#1a1013', elevated: '#221518', hover: '#2b1c20',
    border: '#342227', borderAccent: '#452e34',
    text: '#b9b2b4', muted: '#8c777c', bright: '#eddde1', heading: '#f6ebee', accent: '#e07a90' }),
  dark('storm', 'Storm', {
    bg: '#0e1013', surface: '#15181d', elevated: '#1b1f26', hover: '#22272f',
    border: '#2a303a', borderAccent: '#38404d',
    text: '#b0b3ba', muted: '#78808e', bright: '#dfe4ec', heading: '#eef1f7', accent: '#7c8cf8' }),
  dark('umber', 'Umber', {
    bg: '#0f0d0b', surface: '#17140f', elevated: '#1e1a14', hover: '#26211a',
    border: '#2e2820', borderAccent: '#3d352a',
    text: '#b6b1a6', muted: '#877d6f', bright: '#e9e0d3', heading: '#f3ebdf', accent: '#d98c5f' }),

  // ── Light (6) — soft, clean, darkened accent legible on white ──
  light('paper', 'Paper', {
    bg: '#ffffff', surface: '#f6f7f9', elevated: '#ffffff', hover: '#eef0f3',
    border: '#e4e7ec', borderAccent: '#cfd4db', accent: '#4f56d6' }),
  light('cream', 'Cream', {
    bg: '#faf7f0', surface: '#f3efe4', elevated: '#fffdf8', hover: '#ece7d9',
    border: '#e3ddcd', borderAccent: '#d3cbb5', accent: '#a9781f' }),
  light('coolgray', 'Cool Gray', {
    bg: '#f7f8fa', surface: '#eef1f4', elevated: '#ffffff', hover: '#e6eaef',
    border: '#dde2e8', borderAccent: '#c9d0d9', accent: '#275fd0' }),
  light('softblue', 'Soft Blue', {
    bg: '#f4f8fd', surface: '#e9f1fb', elevated: '#ffffff', hover: '#dfeaf7',
    border: '#d3e2f2', borderAccent: '#bcd2ea', accent: '#2f6fed' }),
  light('sand', 'Sand', {
    bg: '#faf6f1', surface: '#f2ebe1', elevated: '#fffdf9', hover: '#ece2d5',
    border: '#e2d8c8', borderAccent: '#d0c3ad', accent: '#b5622f' }),
  light('mint', 'Mint', {
    bg: '#f4faf6', surface: '#e8f3ec', elevated: '#ffffff', hover: '#ddeee3',
    border: '#d0e6d8', borderAccent: '#b8d9c4', accent: '#1f8a4c' }),
]

// Hand-tuned themes carry `group` = their family (the picker's filter pills).
for (const t of APP_THEMES) t.group = t.family

// ── Every UCT Chart Theme is also an app theme (owner 2026-12-14) ──
// A chart theme the hand-tuned list above doesn't already cover becomes an app theme
// built from its own canvas color: the page background is the chart canvas, and the
// surface/border ramp steps from it toward the theme's axis-text color, so a tinted
// theme (Electric's blue, Ember's red…) keeps its tint in the sidebar, cards and borders.
// `group` = the chart family (Gradient, Vibrant…); `family` = dark|light (the base
// data-theme every token the theme doesn't set falls back to). The accent is still the
// pinned brand gold (owner 2026-08-24); `accent` only colors the picker preview.
// `fromChart: true` keeps chartThemeToAppTheme from repainting those charts' canvas with
// this derived surface — the chart theme keeps its own designed background.

// Chart ids already covered: the basics (Graphite = Classic Dark, Obsidian = OLED Black,
// Light) and the hand-tuned themes whose chart id differs from the app id.
export const CHART_IDS_COVERED = new Set(['graphite', 'obsidian', 'light', 'deep-forest', 'midnight-navy', 'soft-blue', 'cool-gray'])

function rgbOf(hex) { return triplet(hex).split(', ').map(Number) }
function hexOf(rgb) { return '#' + rgb.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('') }
// a → b by t (0..1), both #rrggbb
function mixHex(a, b, t) { const x = rgbOf(a), y = rgbOf(b); return hexOf(x.map((v, i) => v + (y[i] - v) * t)) }
function luminance(hex) { const [r, g, b] = rgbOf(hex); return (0.299 * r + 0.587 * g + 0.114 * b) / 255 }
const isHex6 = (c) => /^#[0-9a-f]{6}$/i.test(c || '')

// WCAG relative luminance (0..1)
function relLum(hex) {
  const [r, g, b] = rgbOf(hex).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
// Contrast guard: green/red/muted text was tuned on the hand-made themes above, so a
// derived background may be no brighter (dark) / no dimmer (light) than they are.
// Dark: the hover tone (the brightest surface text sits on) stays at or under the
// hand-tuned maximum (Midnight Navy's #1f2b44 ≈ 0.024). Light: the page stays at least
// as bright as Cream (#faf7f0 ≈ 0.93). A chart canvas that is already inside keeps its color.
const DARK_HOVER_MAX = 0.021
const LIGHT_BG_MIN = 0.93

// The chart themes this list builds from: [id, name, chart family, canvas (a #hex, or
// [top, bottom] for a gradient), axis-text color, preview accent (the first MA color)].
// A compact copy of chart/chartThemes.js CHART_THEMES so the always-loaded app bundle does not
// carry the whole chart catalog (bytes budget); appThemes.chartParity.test.js fails if the two
// ever drift, and lists any chart theme that has no app theme yet.
export const CHART_THEME_SWATCHES = [
  ['midnight', 'Midnight', 'dark', '#0b1220', '#7f8bb0', '#5b8def'],
  ['warm-charcoal', 'Warm Charcoal', 'dark', '#14110e', '#a1968a', '#e0a34c'],
  ['warm-sand', 'Warm Sand', 'light', '#f7f1e7', '#7b6a55', '#c07a2f'],
  ['mint-light', 'Mint Light', 'light', '#f2faf6', '#5a7a70', '#2f9fd0'],
  ['ember', 'Ember', 'gradient', ['#3a0e13', '#0d0507'], '#c39090', '#f0b45a'],
  ['emerald', 'Emerald', 'gradient', ['#0e3a24', '#05130c'], '#8bb59c', '#a3e635'],
  ['teal-night', 'Teal Night', 'gradient', ['#0a3330', '#04110f'], '#7fb8b0', '#37c2ff'],
  ['forest-fire', 'Forest Fire', 'gradient', ['#123a1e', '#320f10'], '#b0a888', '#ffd166'],
  ['aurora', 'Aurora', 'gradient', ['#0c3a30', '#0a1838'], '#8fb5bc', '#818cf8'],
  ['ocean', 'Ocean', 'gradient', ['#0c2340', '#06302a'], '#8098a0', '#5b8def'],
  ['twilight', 'Twilight', 'gradient', ['#10224e', '#2a0f38'], '#a09ad0', '#818cf8'],
  ['dawn', 'Dawn', 'gradient', ['#2e0f38', '#3a1e0a'], '#c0a0a0', '#37c2ff'],
  ['neon', 'Neon', 'vibrant', '#0a0a12', '#9aa0b5', '#00c2ff'],
  ['synthwave', 'Synthwave', 'vibrant', ['#241b3a', '#0e0a1a'], '#b59ad6', '#22d3ee'],
  ['electric', 'Electric', 'vibrant', '#08111a', '#6fb0c8', '#00b4ff'],
  ['citrus-pop', 'Citrus Pop', 'vibrant', '#12100a', '#a99e7a', '#ffd400'],
  ['magenta-dusk', 'Magenta Dusk', 'vibrant', ['#2a1030', '#120814'], '#c58fb8', '#37c2ff'],
  ['aqua-neon', 'Aqua Neon', 'vibrant', '#04121a', '#5fb8c0', '#00e0ff'],
  ['dust', 'Dust', 'muted', '#16161a', '#8a8a92', '#93b7d6'],
  ['sage', 'Sage', 'muted', '#131714', '#8b938a', '#a7c5b0'],
  ['fog', 'Fog', 'muted', '#171a1f', '#8a929c', '#9db4cc'],
  ['clay', 'Clay', 'muted', '#1a1613', '#9a8f80', '#c2a86f'],
  ['heather', 'Heather', 'muted', '#17161c', '#918d9c', '#a6a3cf'],
  ['stonewash', 'Stonewash', 'muted', '#15181a', '#879199', '#9bb6c4'],
  ['grayscale', 'Grayscale', 'mono', '#121212', '#8a8a8a', '#bdbdbd'],
  ['paper-mono', 'Paper Mono', 'mono', '#f7f7f5', '#6a6a6a', '#555555'],
  ['blue-mono', 'Blue Mono', 'mono', '#0d1119', '#7f8bab', '#9db8ff'],
  ['green-mono', 'Green Mono', 'mono', '#0b120d', '#7fa08c', '#9be0b8'],
  ['amber-mono', 'Amber Mono', 'mono', '#14100a', '#a8947a', '#f0d2a3'],
  ['slate-mono', 'Slate Mono', 'mono', '#101418', '#808a95', '#c4ccd6'],
  ['bold', 'Bold', 'contrast', '#000000', '#cfcfcf', '#2196f3'],
  ['ink-on-white', 'Ink on White', 'contrast', '#ffffff', '#1a1a1a', '#0645ad'],
  ['blue-orange', 'Blue / Orange', 'contrast', '#0b0e13', '#c2c8d2', '#ffd23f'],
  ['teal-magenta', 'Teal / Magenta', 'contrast', '#07100f', '#bfd0cc', '#ffd23f'],
  ['hi-vis', 'Hi-Vis', 'contrast', '#101010', '#e0e0e0', '#00bfff'],
  ['sunlight', 'Sunlight', 'contrast', '#fbfbf7', '#2a2a2a', '#1552d6'],
]

export function appThemeFromChartTheme([id, name, group, canvas, text, accent]) {
  let bg = Array.isArray(canvas) ? mixHex(canvas[0], canvas[1], 0.5) : canvas
  const lightFam = luminance(bg) > 0.5
  const ink = isHex6(text) ? text : (lightFam ? '#000000' : '#ffffff')
  const base = bg
  for (let k = 1; k <= 20; k++) {
    if (lightFam ? relLum(bg) >= LIGHT_BG_MIN : relLum(mixHex(bg, ink, 0.15)) <= DARK_HOVER_MAX) break
    bg = mixHex(base, lightFam ? '#ffffff' : '#000000', k * 0.05)
  }
  const step = (t) => mixHex(bg, ink, t)
  if (lightFam) {
    return { ...light(id, name, {
      bg, surface: step(0.05), elevated: mixHex(bg, '#ffffff', 0.6), hover: step(0.09),
      border: step(0.14), borderAccent: step(0.24), accent }), group, fromChart: true }
  }
  return { ...dark(id, name, {
    bg, surface: step(0.06), elevated: step(0.10), hover: step(0.15),
    border: step(0.17), borderAccent: step(0.26), accent }), group, fromChart: true }
}

for (const row of CHART_THEME_SWATCHES) APP_THEMES.push(appThemeFromChartTheme(row))

export const APP_THEME_BY_ID = Object.fromEntries(APP_THEMES.map(t => [t.id, t]))

// Every CSS custom property any theme may set — cleared before switching so a new
// theme never inherits a stale inline value from the previous one.
export const ALL_APP_THEME_VARS = [
  '--bg', '--bg-surface', '--bg-elevated', '--bg-hover', '--border', '--border-accent',
  '--text', '--text-muted', '--text-bright', '--text-heading',
  '--ut-gold', '--ut-gold-dim', '--ut-gold-glow',
]

// A `theme` pref value like "uct:slate" selects a catalog theme.
export const UCT_PREFIX = 'uct:'
export function isUctTheme(value) { return typeof value === 'string' && value.startsWith(UCT_PREFIX) }
export function uctThemeId(value) { return isUctTheme(value) ? value.slice(UCT_PREFIX.length) : null }
export function uctThemeValue(id) { return UCT_PREFIX + id }

// Remove every inline app-theme custom property from an element (returns to a
// plain base theme driven entirely by data-theme + tokens.css).
export function clearAppThemeVars(el) {
  for (const k of ALL_APP_THEME_VARS) el.style.removeProperty(k)
}

// Apply a catalog theme: base data-theme + inline token overrides. Clears first so
// switching between two UCT themes never leaves a stale property behind.
export function applyAppTheme(el, theme) {
  clearAppThemeVars(el)
  el.dataset.theme = theme.family === 'light' ? 'light' : 'oled'
  for (const [k, v] of Object.entries(theme.tokens)) el.style.setProperty(k, v)
}

// ── First-paint theme (no-flash) ────────────────────────────────────────────
// The saved theme lives server-side and only reaches React after prefs load, so
// the FIRST paint would show the index.html default (OLED black) until Layout's
// effect swaps it — a visible flash for e.g. a Graphite user. We cache the RESOLVED
// theme (data-theme base + the exact inline token bag) in localStorage each time it
// is applied, and an inline <head> script (index.html) replays it before React
// mounts. The script is a dumb applier; all the theme logic stays here.
export const THEME_CACHE_KEY = 'uct.appTheme.v1'
export function writeThemeCache(themeValue) {
  try {
    let dataTheme = 'dark', vars = null
    if (isUctTheme(themeValue)) {
      const th = APP_THEME_BY_ID[uctThemeId(themeValue)]
      if (th) { dataTheme = th.family === 'light' ? 'light' : 'oled'; vars = th.tokens }
      else dataTheme = 'oled'   // retired uct id → OLED, matching Layout's fallback
    } else {
      dataTheme = themeValue === 'light' ? 'light' : themeValue === 'oled' ? 'oled' : 'dark'
    }
    localStorage.setItem(THEME_CACHE_KEY, JSON.stringify({ dataTheme, vars }))
  } catch { /* private mode / quota — first paint just falls back to the html default */ }
}
