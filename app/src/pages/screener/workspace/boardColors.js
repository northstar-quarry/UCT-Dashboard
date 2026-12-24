// The colours of a Screener board, the three choices of the Charts board (Widget settings, Board, Colors):
//   chart (the default)  every widget wears the member's chart, and follows it as it changes
//   theme                every widget wears one UCT theme
//   own                  each widget its own
// A widget with colours of its own (`opts.ownLook`) stands apart from the first two.
//
// ⛔ The board's colours are worked out when it is DRAWN and never stored on its widgets. What a widget
// writes back has been drawn over, so `undress` takes the borrowed colours off again; a change the member made to
// them is theirs, and the widget steps out.
// Theme Tracker, Fundamentals, Breadth and AI Search keep one look for every page (a preference), so
// they wear here what they wear on Charts.
import { CHART_THEME_BY_ID, themeWithAppSurface } from '../../../components/chart/chartThemes'
import { applyLookToWidgets, chartLookTheme, editsOwnLook, LOOK_KEYS } from '../../charts/matchChartLook'

/** The board's look as a theme the widget mappers read, or null when each widget has its own. */
export function boardColors(settings, chartSettings) {
  if (settings?.match !== false) return chartLookTheme(chartSettings)
  const theme = CHART_THEME_BY_ID[settings?.theme?.id]
  return theme ? themeWithAppSurface(theme) : null
}

export const dress = (widgets, colors) => (colors ? applyLookToWidgets(widgets, colors) : widgets)

function undressed(type, stored, drawn, next) {
  if (type === 'chart' || !next || next.ownLook) return next
  const now = next.settings
  if (now && editsOwnLook(drawn?.settings, now)) return { ...next, ownLook: true }
  const kept = {}
  for (const [k, v] of Object.entries(now || {})) if (!LOOK_KEYS.includes(k)) kept[k] = v
  if (now) for (const k of LOOK_KEYS) if (stored?.settings && k in stored.settings) kept[k] = stored.settings[k]
  const { settings: _borrowed, ...rest } = next
  return Object.keys(kept).length ? { ...rest, settings: kept } : rest
}

/** `next`, as a widget wrote it, ready to store in place of `stored`. */
export function undress(stored, next, colors) {
  if (!colors || !stored || !next) return next
  const drawn = dress([stored], colors)[0]
  const out = { ...next, opts: undressed(next.type, stored.opts, drawn.opts, next.opts) }
  if (!Array.isArray(next.wtabs)) return out
  const tab = (w, id) => w.wtabs?.find(t => t.id === id)?.opts
  // a tab added just now was never drawn: it is stored as it came
  out.wtabs = next.wtabs.map(t => (tab(drawn, t.id) || tab(stored, t.id) ? { ...t, opts: undressed(t.type, tab(stored, t.id), tab(drawn, t.id), t.opts) } : t))
  return out
}

const joined = opts => {
  if (!opts?.ownLook) return opts
  const { ownLook: _own, settings, ...rest } = opts
  const kept = Object.fromEntries(Object.entries(settings || {}).filter(([k]) => !LOOK_KEYS.includes(k)))
  return Object.keys(kept).length ? { ...rest, settings: kept } : rest
}
/** `w` back in the board's colours, it and its tabs; the same object when none stood apart. */
export function rejoin(w) {
  if (![w, ...(w.wtabs || [])].some(x => x?.opts?.ownLook)) return w
  return { ...w, opts: joined(w.opts), ...(w.wtabs ? { wtabs: w.wtabs.map(t => ({ ...t, opts: joined(t.opts) })) } : {}) }
}

/** The live workspace value with some of it replaced. `groupSyms` and `groupTfs` are getters: copied as
 *  they are, never read here (a spread would freeze them). */
export function withValues(live, values) {
  const out = Object.defineProperties({}, Object.getOwnPropertyDescriptors(live))
  for (const [key, value] of Object.entries(values)) Object.defineProperty(out, key, { value, enumerable: true, configurable: true })
  return out
}
