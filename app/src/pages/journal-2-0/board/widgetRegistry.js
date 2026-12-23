// The Journal workspace's own widget list. It is NOT the Charts registry (app/src/widgets/registry.js):
// that one is pinned to the chart board's types, and journal widgets do not belong in the chart picker.
//
// catalogue.json is the one list: each entry is a widget the engine runs (its `plan`), and the server
// validates every plan in it with the engine's own validator (tests/test_journal_board_catalogue.py).
import catalogue from './catalogue.json'
// The Journal's own pieces (trade log, open book, calendar): widgets with a component instead of a plan.
import { MARKET_GROUP, PARTS, PARTS_GROUP, RETIRED, SAVED } from './parts'
export { RETIRED }

const ALL = [...PARTS, ...catalogue.widgets.map(w => Object.freeze(w))]
export const GROUPS = Object.freeze([PARTS_GROUP, MARKET_GROUP, ...catalogue.groups])
// `saved` (a widget the member built) is a real type the board draws, but not a row of the list: the picker
// lists the member's own widgets by name instead.
export const WIDGETS = Object.freeze(Object.fromEntries([...ALL, SAVED].map(w => [w.id, w])))
export const WIDGET_LIST = Object.freeze(ALL)
// What the board model needs to know about a type: its sizes and nothing else.
export const TYPES = Object.freeze(Object.fromEntries(Object.values(WIDGETS).map(w => [w.id, Object.freeze({ minW: w.minW, minH: w.minH, w: w.w, h: w.h })])))

export const widgetDef = type => WIDGETS[type] || null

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

// Find a widget by what a member would type: its name, its group, or a word from its description.
export function searchWidgets(query) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return WIDGET_LIST
  const words = q.split(/\s+/)
  return WIDGET_LIST.filter(w => { const hay = `${w.name} ${w.group} ${w.blurb}`.toLowerCase(); return words.every(x => hay.includes(x)) })
}

// The date ranges a board or a widget can be set to (the engine's own tokens), in menu order.
export const RANGES = Object.freeze([
  ['today', 'Today'], ['this_week', 'This week'], ['last_7d', '7 days'], ['this_month', 'This month'], ['last_30d', '30 days'],
  ['last_90d', '90 days'], ['this_quarter', 'This quarter'], ['ytd', 'This year'], ['last_12m', '12 months'], ['all', 'All time'],
  ['last_20_trades', 'Last 20 trades'], ['last_50_trades', 'Last 50 trades'], ['last_100_trades', 'Last 100 trades'],
])
export const RANGE_KEYS = Object.freeze(RANGES.map(r => r[0]))
export const rangeLabel = key => (RANGES.find(r => r[0] === key) || [null, ''])[1]
export const DEFAULT_RANGE = 'last_90d'

// What one widget asks the engine for: its plan, with the board's range and filter bar unless the
// widget keeps a range of its own (a widget setting, or a widget such as Open positions that has none).
//   board  = { range, accountId, scope }     widget.opts.range = a range of its own
export function cardFor(widget, board) {
  const def = widgetDef(widget?.type)
  const defId = def?.saved && typeof widget.opts?.defId === 'string' && widget.opts.defId ? widget.opts.defId : null
  if (!def || (!def.plan && !defId)) return null
  const own = RANGE_KEYS.includes(widget.opts?.range) ? widget.opts.range : null
  const settings = {}
  if (own) settings.range = { token: own }
  else if (!def.ownRange && RANGE_KEYS.includes(board?.range)) settings.range = { token: board.range }
  if (typeof board?.accountId === 'string' && board.accountId) settings.accountId = board.accountId
  if (board?.scope && Object.keys(board.scope).length) settings.scope = board.scope
  return defId ? { key: widget.id, defId, settings } : { key: widget.id, def: def.plan, settings }
}

// What one row of a split is, for the head of a table's first column.
const ROW_NAMES = Object.freeze({
  setup: 'Setup', symbol: 'Symbol', side: 'Side', month: 'Month', day: 'Day', weekday: 'Weekday', entry_hour_et: 'Time', hold_bucket: 'Held for',
  size_quartile: 'Size', regime: 'Market', r_bucket: 'Result in R', account: 'Account', had_stop: 'Stop', mistake: 'Mistake', emotion: 'Feeling',
  plan_linked: 'Plan', result: 'Result', origin: 'Came from', mood: 'Mood', had_day_note: 'Day note', routine: 'Routine', strategy: 'Strategy',
  underlying: 'Underlying', direction: 'Direction', folder: 'Folder', prior_result: 'After a', day_order: 'Trade', day_load: 'Trades that day',
})
export const rowNameOf = def => ROW_NAMES[def?.plan?.split?.by] || null
