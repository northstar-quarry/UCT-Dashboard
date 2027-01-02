// The Journal workspace's own widget list. It is NOT the Charts registry (app/src/widgets/registry.js):
// that one is pinned to the chart board's types, and journal widgets do not belong in the chart picker.
//
// catalogue.json is the one list: each entry is a widget the engine runs (its `plan`), and the server
// validates every plan in it with the engine's own validator (tests/test_journal_board_catalogue.py).
import catalogue from './catalogue.json'
// The Journal's own pieces (trade log, open book, calendar): widgets with a component instead of a plan.
import { MARKET_GROUP, PARTS, PARTS_GROUP, RETIRED, SAVED } from './parts'
import { RESULTS, figuresOf, stripKey, stripTypes } from './results'
import { SHELF, kindOfType } from './families'
import { ownDays } from '../lib/rangeDays'
import { todayET } from '../lib/tradingDay'
export { RETIRED }

const OWN = catalogue.widgets.map(w => Object.freeze(w))
// `old`: no longer offered, because another widget shows the same with more beside it. A board that has one keeps it as it is.
const ALL = [...PARTS, RESULTS, ...OWN.filter(w => !w.old)]
export const GROUPS = Object.freeze([PARTS_GROUP, MARKET_GROUP, ...catalogue.groups])
// `saved` (a widget the member built) is a real type the board draws, but not a row of the list: the picker
// lists the member's own widgets by name instead.
export const WIDGETS = Object.freeze(Object.fromEntries([...ALL, ...OWN, SAVED].map(w => [w.id, w])))
export const WIDGET_LIST = Object.freeze(ALL)
// What the board model needs to know about a type: its sizes and nothing else.
export const TYPES = Object.freeze(Object.fromEntries(Object.values(WIDGETS).map(w => [w.id, Object.freeze({ minW: w.minW, minH: w.minH, w: w.w, h: w.h })])))

export const widgetDef = type => WIDGETS[type] || null

/** The rows of one part of the list in Customize: a widget's own entry, or a kind (`of`: the widgets it unfolds into; families.js). */
export const shelfOf = group => (SHELF[group] ? SHELF[group].map(r => (typeof r === 'string' ? WIDGETS[r] : r)) : WIDGET_LIST.filter(w => w.group === group))

// The glyph in a widget's title bar (UIcon names), as every widget on the Charts board carries its catalogue
// icon: a piece's own, else what the widget draws, else its group's. A wrong or missing glyph is never an error.
const PART_ICONS = Object.freeze({
  'trade-log': 'rows', 'open-book': 'book', 'open-summary': 'book', 'month-calendar': 'calendar', 'coach-strip': 'sparkle', 'week-strip': 'calendar',
  goals: 'flag', 'checklist-today': 'check', 'my-rules': 'shield', regime: 'markets', 'today-note': 'edit', notices: 'bell',
  'my-metrics': 'dashboard', 'week-review': 'document', 'day-recap': 'document', 'insights-page': 'sparkle',
  'compass-page': 'compass', 'accounts-page': 'user', 'community-page': 'community',
})
const VIEW_ICONS = Object.freeze({ line: 'equity', bar: 'columns', columns: 'columns', calendar: 'calendar', months: 'calendar', heat: 'calendar', table: 'rows', list: 'rows', scatter: 'graph' })
const GROUP_ICONS = Object.freeze({ Journal: 'journal', Market: 'breadth', Performance: 'equity', Edge: 'scale', Risk: 'shield', Psychology: 'compass', Options: 'graph', 'My widgets': 'wrench' })
export function widgetIcon(def) {
  if (!def) return 'board'
  if (def.icon) return def.icon
  if (def.part) return PART_ICONS[def.part] || GROUP_ICONS[def.group] || 'board'
  if (def.saved) return GROUP_ICONS['My widgets']
  return VIEW_ICONS[def.look] || VIEW_ICONS[def.plan?.view?.type] || GROUP_ICONS[def.group] || 'board'
}
export const widgetTitle = w => (w && typeof w.title === 'string' && w.title) || widgetDef(w?.type)?.name || 'Widget'

// Find a widget by what a member would type: its name, the name of its kind, its group, or a word from its description.
// The ones that go by that name come first; one that only mentions it comes after them.
export function searchWidgets(query) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return WIDGET_LIST
  const words = q.split(/\s+/)
  const inAll = text => words.every(x => text.toLowerCase().includes(x))
  const named = [], mentioned = []
  for (const w of WIDGET_LIST) {
    const name = `${w.name} ${kindOfType(w.id)?.name || ''}`
    if (inAll(name)) named.push(w)
    else if (inAll(`${name} ${w.group} ${w.blurb}`)) mentioned.push(w)
  }
  return [...named, ...mentioned]
}

// The date ranges a board or a widget can be set to (the engine's own tokens), in menu order.
export const RANGES = Object.freeze([
  ['today', 'Today'], ['this_week', 'This week'], ['last_7d', '7 days'], ['this_month', 'This month'], ['last_30d', '30 days'],
  ['last_90d', '90 days'], ['this_quarter', 'This quarter'], ['ytd', 'This year'], ['last_12m', '12 months'], ['all', 'All time'],
  ['last_20_trades', 'Last 20 trades'], ['last_50_trades', 'Last 50 trades'], ['last_100_trades', 'Last 100 trades'],
])
export const RANGE_KEYS = Object.freeze(RANGES.map(r => r[0]))
/** Whether a board can be on it: one of these, or two days of the member's own. (A widget with a range of its own has one of these.) */
export const isRange = range => RANGE_KEYS.includes(range) || ownDays(range) !== null
// As the engine reads it. Two days of the member's own without the last end today; one that begins later than today ends where it begins.
const asPlanned = (range, today = todayET()) => {
  const own = ownDays(range)
  if (!own) return { token: range }
  const [from, to] = own
  return { from, to: to || (from > today ? from : today) }
}
export const rangeLabel = key => (RANGES.find(r => r[0] === key) || [null, ''])[1]
export const DEFAULT_RANGE = 'last_90d'

// What one widget asks the engine for: its plan, with the board's range and filter bar unless the
// widget keeps a range of its own (a widget setting, or a widget such as Open positions that has none).
//   board  = { range, accountId, scope }     widget.opts.range = a range of its own
export function cardFor(widget, board) {
  const def = widgetDef(widget?.type)
  const defId = def?.saved && typeof widget.opts?.defId === 'string' && widget.opts.defId ? widget.opts.defId : null
  if (!def || (!def.plan && !defId)) return null
  const settings = settingsFor(widget, def, board)
  return defId ? { key: widget.id, defId, settings } : { key: widget.id, def: def.plan, settings }
}
/** Whether a widget can stand in a window of its own (parts.js `ownWindow`). */
export const canLeave = (type) => widgetDef(type)?.ownWindow !== false
/** The range a widget keeps for itself, or null. One of a kind that has a range of its own (`ownRange`, `ownDates`) keeps none: what is
 *  stored is from what it showed before ("Show" in its settings), and is there again when it goes back to that. */
export function ownRangeOf(widget) {
  const def = widgetDef(widget?.type)
  return !def?.ownRange && !def?.ownDates && RANGE_KEYS.includes(widget?.opts?.range) ? widget.opts.range : null
}
/** The names of the widgets whose dates are their own, whatever the board's are: the filter window says so beside them. */
export const withOwnDates = widgets => [...new Set(widgets.filter((w) => {
  const def = widgetDef(w.type)
  return def && !def.openNow && (def.ownDates || (def.ownRange && def.plan?.source === 'closed_trades') || ownRangeOf(w))
}).map(widgetTitle))]
function settingsFor(widget, def, board) {
  const own = ownRangeOf(widget)
  const settings = {}
  if (own) settings.range = { token: own }
  else if (!def.ownRange && isRange(board?.range)) settings.range = asPlanned(board.range, board.today)
  if (typeof board?.accountId === 'string' && board.accountId) settings.accountId = board.accountId
  if (board?.scope && Object.keys(board.scope).length) settings.scope = board.scope
  return settings
}
/** Every request one widget needs: one, or for the results strip one for each widget it takes a figure from. */
export function cardsFor(widget, board) {
  const def = widgetDef(widget?.type)
  if (!def?.strip) { const one = cardFor(widget, board); return one ? [one] : [] }
  const settings = settingsFor(widget, def, board)
  return stripTypes(widget).map(type => ({ key: stripKey(widget, type), def: widgetDef(type).plan, settings }))
}
const planText = new Map()
const textOf = (def) => { if (!planText.has(def.id)) planText.set(def.id, JSON.stringify(def.plan)); return planText.get(def.id) }
/** What came back for one widget: its card, or for the strip `{ strip: { [type]: card } }`. A widget just turned into another of its
 *  kind has none yet: the last answer (`asked`, useBoardData.js) was for what it was, and would stand under the new name. */
export function cardOf(cards, widget) {
  if (!widget) return undefined
  const def = widgetDef(widget.type)
  if (!def?.strip) { const card = cards?.[widget.id]; return card?.asked && def?.plan && card.asked !== textOf(def) ? undefined : card }
  const strip = Object.fromEntries(stripTypes(widget).map(type => [type, cards?.[stripKey(widget, type)]]))
  return Object.values(strip).some(Boolean) ? { strip } : undefined
}
/** The card a widget's settings explain: its own, or for the strip its answers as one, with the figures it shows. */
export function explained(card, widget) {
  if (!card?.strip) return card || null
  const all = Object.values(card.strip).map(c => c?.payload).filter(Boolean)
  const shown = new Set(figuresOf(widget).map(f => f.id))
  const measures = all.flatMap(p => (Array.isArray(p.measures) ? p.measures.filter((m, k) => shown.has(p.def?.measures?.[k]?.key)) : []))
  return all.length ? { payload: { ...all[0], summary: '', measures } } : null
}
/** Why a widget has nothing to show, in the server's words (null while it has something, or is still loading). */
export function emptyOf(card) {
  const why = p => (typeof p?.empty === 'string' && p.empty ? p.empty : null)
  if (!card?.strip) return why(card?.payload)
  const all = Object.values(card.strip).map(c => why(c?.payload))
  return all.every(Boolean) ? all[0] : null
}

// What one row of a split is, for the head of a table's first column.
const ROW_NAMES = Object.freeze({
  setup: 'Setup', symbol: 'Symbol', side: 'Side', month: 'Month', day: 'Day', weekday: 'Weekday', entry_hour_et: 'Time', hold_bucket: 'Held for',
  size_quartile: 'Size', regime: 'Market', r_bucket: 'Result in R', account: 'Account', had_stop: 'Stop', mistake: 'Mistake', emotion: 'Feeling',
  plan_linked: 'Trading plan', result: 'Result', origin: 'Came from', mood: 'Mood', had_day_note: 'Day note', routine: 'Routine', strategy: 'Strategy',
  underlying: 'Underlying', direction: 'Direction', folder: 'Folder', prior_result: 'After a', day_order: 'Trade', day_load: 'Trades that day',
})
export const rowNameOf = def => ROW_NAMES[def?.plan?.split?.by] || null
