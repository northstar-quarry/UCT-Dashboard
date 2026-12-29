// One widget's own colours and layout, the Journal's copy of a Charts widget's settings page: its card (a colour or a
// gradient), its text, its up and down colours, a UCT theme for it alone, and the board look settings it can override
// (header, second row, search, column headers, footers, row height, text size, numbers, logos, row lines, stripes;
// charts/density/boardDensity WIDGET_OVERRIDE_SETTINGS, "Follow the board" when not set).
//
// A board widget's opts are a FLAT bag (boardModel.cleanBag), so where a Charts widget keeps `opts.settings` and
// `opts.density` objects, the Journal keeps one key per setting: `c.bg`, `c.bg2`, `c.ink`, `c.up`, `c.down`,
// `c.theme` and `dn.<setting>`. Nothing is stored for a default, so Reset and a fresh widget are the same thing.
import { WIDGET_OVERRIDE_SETTINGS, widgetDensityAttrs } from '../../charts/density/boardDensity'
import { CHART_THEME_BY_ID } from '../../../components/chart/chartThemes'
import { contrastRatio, withAlpha } from '../../../lib/theme'

export const COLOUR_KEYS = Object.freeze(['c.bg', 'c.bg2', 'c.ink', 'c.up', 'c.down', 'c.theme'])
// Only the Charts overrides that change something on a Journal widget (a switch that does nothing is worse than no
// switch): the height of its header, and its rows and text. The icon in a header, search boxes, column headers, footers
// and logos are Charts widgets' own parts; a Journal widget has none.
export const JOURNAL_LAYOUT = Object.freeze(['header', 'rows', 'text', 'numbers', 'dividers', 'stripes'])
export const LAYOUT_SETTINGS = WIDGET_OVERRIDE_SETTINGS.filter(s => JOURNAL_LAYOUT.includes(s.id))
export const LAYOUT_KEYS = Object.freeze(LAYOUT_SETTINGS.map(s => `dn.${s.id}`))
// Row height, the lines between rows and shaded rows change something only where a widget has rows. A figure, a chart or a
// calendar is not offered them.
const OF_ROWS = ['rows', 'dividers', 'stripes']
const ROW_PARTS = ['open-book', 'trade-log', 'market-context']
/** What one widget may change, by what it is drawn as (widgetLook.js kindOf) or the piece of the Journal it holds. */
export const layoutSettingsFor = ({ kind = 'number', part = null } = {}) => (kind === 'table' || kind === 'list' || ROW_PARTS.includes(part)
  ? LAYOUT_SETTINGS : LAYOUT_SETTINGS.filter(s => !OF_ROWS.includes(s.id)))
/** The patch that puts every colour and layout setting back (Reset). */
export const RESET_COLOURS = Object.freeze(Object.fromEntries([...COLOUR_KEYS, ...LAYOUT_KEYS].map(k => [k, undefined])))

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i
export const hexOk = v => typeof v === 'string' && HEX.test(v)
const hexOf = (opts, k) => (hexOk(opts?.[k]) ? opts[k] : null)

// ── A card's whole set of colours, from the one colour it is given ──
// A card can be any colour: a UCT theme's, a gradient, or one the member picked. Everything drawn on it (words, rules,
// boxes, fields, gains and losses, the pieces other pages share) reads the app's own colour names, so every one of those
// names is worked out from the card and set on it. Setting only some is how a white card kept grey boxes and pale figures.
// Each ink is measured against every ground it can land on, and moved until it reads (4.5:1).
const six = h => (h.length === 4 ? `#${[1, 2, 3].map(i => h[i] + h[i]).join('')}` : h).toLowerCase()
const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16))
const mix = (a, b, t) => { const x = rgb(a), y = rgb(b); return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')}` }
const least = (ink, grounds) => Math.min(...grounds.map(g => contrastRatio(ink, g)))
// `ink` moved toward `toward` (the strongest ink there is on this card) until it reads on every ground.
const readable = (ink, grounds, toward, min = 4.5) => {
  for (let t = 0; t < 1; t += 0.05) { const c = mix(ink, toward, t); if (least(c, grounds) >= min) return c }
  return toward
}
const chevron = c => `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' fill='none' stroke='%23${c.slice(1)}' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M1 1l4 4 4-4'/%3E%3C/svg%3E")`

// The inks a dark and a light card start from: the app's own (styles/tokens.css, styles/signature.css; widgetColours.test.js
// holds them to those files). `pairs`: up and down for each choice a member has in Settings (lib/displayPrefs.js).
export const INKS = Object.freeze({
  dark: { text: '#ededed', bright: '#f8f7f3', gold: '#dcbb5e', warn: '#e0a84e', error: '#ed766b', good: '#3fbf9a', blue: '#6ea8fe', violet: '#b79cfb', teal: '#2dd4bf', orange: '#fb923c',
    pairs: { 'green-red': ['#3fbf9a', '#ed766b'], 'blue-orange': ['#5aadff', '#ff9d45'], 'red-green': ['#e87878', '#2faf68'] } },
  light: { text: '#1f2328', bright: '#0b0e11', gold: '#7a5c16', warn: '#7a5c16', error: '#b12f2f', good: '#1a703f', blue: '#1c5dbf', violet: '#6b46c1', teal: '#0f6b63', orange: '#9d4808',
    pairs: { 'green-red': ['#1a703f', '#b12f2f'], 'blue-orange': ['#1a56b0', '#9a4c00'], 'red-green': ['#b12f2f', '#1a703f'] } },
})
/** Whether a card reads as light: dark words read better on it than light ones. */
export const isLightCard = hex => { const h = six(hex); return contrastRatio(h, INKS.light.bright) > contrastRatio(h, INKS.dark.bright) }
/** The words' colour on a card of this colour. */
export const inkFor = hex => (hexOk(hex) && isLightCard(hex) ? INKS.light.text : INKS.dark.text)

const money = (up, down) => ({
  ...(up ? { '--set-up': up, '--gain': up, '--success-ink': up, '--color-success': up, '--info': up, '--info-bg': withAlpha(up, 0.08), '--info-border': withAlpha(up, 0.2), '--gain-bg': withAlpha(up, 0.1), '--gain-border': withAlpha(up, 0.28) } : {}),
  ...(down ? { '--set-down': down, '--loss': down, '--danger-ink': down, '--ind-warn': down, '--ind-warn-border': withAlpha(down, 0.24), '--loss-bg': withAlpha(down, 0.1), '--loss-border': withAlpha(down, 0.28) } : {}),
})
const inks = (bright, text, rest, dim, faint) => ({
  '--text-bright': bright, '--text-heading': bright, '--text-primary': bright, '--set-bright': bright,
  '--text': text, '--color-text': text, '--set-text': text, '--set-rest': rest,
  '--text-muted': dim, '--text-secondary': dim, '--set-dim': dim, '--text-dim': faint, '--text-faint': faint, '--ink-faint': faint, '--set-faint': faint,
})

/** The CSS custom properties a set of colours puts on a card. Empty: the card follows the member's theme. `pair`: which
 *  up and down colours the member reads by, used where the card brings none of its own. */
export function colourVars({ bg = null, bg2 = null, ink = null, up = null, down = null, pair = 'green-red' } = {}) {
  if (!bg) {
    const soft = pct => `color-mix(in srgb, ${ink} ${pct}%, transparent)`
    return { ...(ink ? inks(ink, ink, soft(88), soft(78), soft(74)) : {}), ...money(up, down) }
  }
  const top = six(bg), foot = bg2 ? six(bg2) : top
  const card = bg2 ? mix(top, foot, 0.5) : top
  const light = isLightCard(card)
  const base = light ? INKS.light : INKS.dark
  const far = light ? '#000000' : '#ffffff'
  const words = ink ? six(ink) : base.text
  const step = t => mix(card, words, t)
  const inset = light ? mix(card, '#ffffff', 0.6) : mix(card, '#000000', 0.35)
  const raised = light ? inset : step(0.05)
  const chosen = step(light ? 0.09 : 0.11)
  const grounds = [top, foot, inset, raised, step(0.06)]
  // A member's own ink is theirs, whatever it reads at; the greys under it are still made to read.
  const text = ink ? words : readable(words, grounds, far)
  const bright = ink ? words : readable(base.bright, grounds, far)
  const tone = t => readable(mix(text, card, t), grounds, far)
  const [pairUp, pairDown] = base.pairs[pair] || base.pairs['green-red']
  const status = c => readable(c, grounds, far)
  const gold = status(base.gold), warn = status(base.warn), error = status(base.error)
  const gain = status(up ? six(up) : pairUp), loss = status(down ? six(down) : pairDown)
  const onFill = c => (contrastRatio(c, '#000000') >= contrastRatio(c, '#ffffff') ? '#000000' : '#ffffff')
  const dim = tone(0.3)
  return {
    '--jb-card': bg2 ? `linear-gradient(180deg, ${top}, ${foot})` : card, '--jb-ground': card, '--jb-top': top,
    colorScheme: light ? 'light' : 'dark',
    // surfaces
    '--bg-surface': card, '--set-card': card, '--widget-canvas': card,
    '--bg': inset, '--bg-base': inset, '--set-panel': inset, '--set-well': inset,
    '--bg-elevated': raised, '--set-raised': raised, '--bg-hover': chosen, '--set-selected': chosen,
    '--border': step(0.15), '--set-edge': step(0.15), '--border-accent': step(0.26), '--set-outline': step(0.26),
    '--field-edge': readable(step(0.3), grounds, far, 3), '--header-line': withAlpha(words, 0.14),
    '--set-line': withAlpha(words, 0.08), '--set-soft': withAlpha(words, 0.06), '--set-soft-hi': withAlpha(words, 0.11),
    '--set-soft-top': withAlpha(words, 0.09), '--set-soft-top-hi': withAlpha(words, 0.14), '--set-tint': words,
    '--set-ring': withAlpha(words, 0.5), '--set-square-ring': withAlpha(words, 0.3), '--set-square-hover': withAlpha(words, 0.55), '--set-square-on': withAlpha(words, 0.3),
    // words
    ...inks(bright, text, tone(0.15), dim, tone(0.38)),
    // what a colour means
    '--ut-gold': gold, '--accent': gold, '--ut-gold-dim': withAlpha(gold, 0.12), '--ut-gold-glow': withAlpha(gold, 0.3),
    '--warn': warn, '--set-warn': warn, '--color-warning': warn, '--warn-bg': withAlpha(warn, 0.1), '--warn-border': withAlpha(warn, 0.3),
    '--error': error, '--error-ink': error, '--color-danger': error, '--set-bad': error, '--set-bad-soft': withAlpha(error, 0.1), '--set-bad-soft-hi': withAlpha(error, 0.18),
    '--set-good': status(base.good), '--set-blue': status(base.blue), '--set-violet': status(base.violet), '--set-teal': status(base.teal), '--set-orange': status(base.orange), ...money(gain, loss), '--on-gain': onFill(gain), '--on-loss': onFill(loss), '--set-on-fill': light ? '#ffffff' : '#000000',
    '--set-chevron': chevron(dim),
  }
}

/** A UCT theme's colours, as the five settings (what picking it writes). Null for an unknown theme. */
export function themeColours(id) {
  const t = id ? CHART_THEME_BY_ID[id] : null
  if (!t) return null
  const g = t.bgGradient
  return {
    bg: hexOk(g ? g.top : t.bg) ? (g ? g.top : t.bg) : null,
    bg2: g && hexOk(g.bottom) ? g.bottom : null,
    ink: null,
    up: hexOk(t.up) ? t.up : null,
    down: hexOk(t.down) ? t.down : null,
  }
}

/** The patch picking a UCT theme writes: its colours, and its name so the window can say which. */
export function themePatch(theme) {
  const c = themeColours(theme?.id)
  if (!c) return {}
  return { 'c.theme': theme.id, 'c.bg': c.bg || undefined, 'c.bg2': c.bg2 || undefined, 'c.ink': undefined, 'c.up': c.up || undefined, 'c.down': c.down || undefined }
}

/** A widget's own colours, read from its opts (anything not a colour reads as "follow the board"). */
export function coloursOf(opts) {
  return { bg: hexOf(opts, 'c.bg'), bg2: hexOf(opts, 'c.bg2'), ink: hexOf(opts, 'c.ink'), up: hexOf(opts, 'c.up'), down: hexOf(opts, 'c.down'),
    theme: typeof opts?.['c.theme'] === 'string' && CHART_THEME_BY_ID[opts['c.theme']] ? opts['c.theme'] : null }
}
/** What to store for one colour: a colour, or nothing ("follow the board"). Changing one by hand forgets the theme. */
export function colourPatch(key, value) {
  return { [`c.${key}`]: hexOk(value) ? value : undefined, 'c.theme': undefined }
}

/** The widget's own layout settings, resolved: only known settings with a known value. */
export function layoutOf(opts) {
  const own = {}
  for (const s of LAYOUT_SETTINGS) {
    const v = opts?.[`dn.${s.id}`]
    if (typeof v === 'string' && s.options.some(([o]) => o === v)) own[s.id] = v
  }
  return own
}
export const layoutPatch = (id, value) => ({ [`dn.${id}`]: value || undefined })

// The same few sets are asked for by every card on every render.
const made = new Map()
function varsFor(c) {
  const key = [c.bg, c.bg2, c.ink, c.up, c.down, c.pair].join()
  if (!made.has(key)) { if (made.size > 200) made.clear(); made.set(key, colourVars(c)) }
  return made.get(key)
}

/** Everything the frame wears: its style (colours) and its data-dn-* (layout), plus whether it is customised.
 *  `board`: the board theme's colours, for a card that has none of its own (`filled` false: a card with no fill sits on
 *  the page, so it keeps the page's colours). `pair`: the member's up and down colours. A theme's own up and down give
 *  way to a pair the member chose to be able to tell them apart; two colours picked by hand do not. */
export function frameLook(opts, { board = null, filled = true, pair = 'green-red' } = {}) {
  const c = coloursOf(opts)
  const own = layoutOf(opts)
  const picked = pair !== 'green-red'
  const from = !c.bg && board && filled ? { ...board, ink: c.ink || board.ink, up: c.up || (picked ? null : board.up), down: c.down || (picked ? null : board.down) }
    : { ...c, up: c.theme && picked ? null : c.up, down: c.theme && picked ? null : c.down }
  const style = varsFor({ bg: from.bg, bg2: from.bg2, ink: from.ink, up: from.up, down: from.down, pair })
  return { style: Object.keys(style).length ? style : undefined, attrs: widgetDensityAttrs(own),
    custom: Boolean(c.bg || c.ink || c.up || c.down || Object.keys(own).length) }
}
