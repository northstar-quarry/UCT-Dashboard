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

export const COLOUR_KEYS = Object.freeze(['c.bg', 'c.bg2', 'c.ink', 'c.up', 'c.down', 'c.theme'])
// Only the Charts overrides that change something on a Journal widget (a switch that does nothing is worse than no
// switch): its header and icon, and its rows and text. Search boxes, column headers, footers and logos are Charts
// widgets' own parts; a Journal widget has none.
export const JOURNAL_LAYOUT = Object.freeze(['header', 'headerIcon', 'rows', 'text', 'numbers', 'dividers', 'stripes'])
export const LAYOUT_SETTINGS = WIDGET_OVERRIDE_SETTINGS.filter(s => JOURNAL_LAYOUT.includes(s.id))
export const LAYOUT_KEYS = Object.freeze(LAYOUT_SETTINGS.map(s => `dn.${s.id}`))
/** The patch that puts every colour and layout setting back (Reset). */
export const RESET_COLOURS = Object.freeze(Object.fromEntries([...COLOUR_KEYS, ...LAYOUT_KEYS].map(k => [k, undefined])))

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i
export const hexOk = v => typeof v === 'string' && HEX.test(v)
const hexOf = (opts, k) => (hexOk(opts?.[k]) ? opts[k] : null)

// Ink that reads on a card: light on a dark card, dark on a light one (the themes' own rule).
export function inkFor(hex) {
  let h = String(hex || '').replace('#', '')
  if (h.length === 3) h = h.split('').map(c => c + c).join('')
  if (h.length !== 6) return '#ededed'
  const [r, g, b] = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.55 ? '#16171a' : '#ededed'
}

/** The CSS custom properties a set of colours puts on a card: its background, its ink (title, figures, muted text)
 *  and the up and down colours every signed number and chart reads. Empty: the card follows the board. */
export function colourVars({ bg = null, bg2 = null, ink = null, up = null, down = null } = {}) {
  const vars = {}
  if (bg) vars['--jb-card'] = bg2 ? `linear-gradient(180deg, ${bg}, ${bg2})` : bg
  const text = ink || (bg ? inkFor(bg) : null)
  // Every shade of text on the card follows its ink (the board stylesheet reads --jb-soft / --jb-muted / --jb-line,
  // falling back to the Signature greys), so a light card never keeps light grey tables.
  if (text) Object.assign(vars, { '--jb-ink': text, '--jb-soft': `color-mix(in srgb, ${text} 82%, transparent)`,
    '--jb-muted': `color-mix(in srgb, ${text} 62%, transparent)`, '--jb-line': `color-mix(in srgb, ${text} 14%, transparent)`,
    '--text': text, '--text-bright': text, '--text-muted': `color-mix(in srgb, ${text} 66%, transparent)` })
  if (up) Object.assign(vars, { '--info': up, '--success-ink': up, '--gain': up })
  if (down) Object.assign(vars, { '--ind-warn': down, '--danger-ink': down, '--loss': down })
  return vars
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

/** Everything the frame wears: its style (colours) and its data-dn-* (layout), plus whether it is customised. */
export function frameLook(opts) {
  const c = coloursOf(opts)
  const style = colourVars(c)
  const own = layoutOf(opts)
  return { style: Object.keys(style).length ? style : undefined, attrs: widgetDensityAttrs(own),
    custom: Boolean(c.bg || c.ink || c.up || c.down || Object.keys(own).length) }
}
