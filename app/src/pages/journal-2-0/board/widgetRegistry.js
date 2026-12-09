// The Journal workspace's own widget list. It is NOT the Charts registry (app/src/widgets/registry.js):
// that one is pinned to the chart board's types, and journal widgets do not belong in the chart picker.
//
// catalogue.json is the one list: each entry is a widget the engine runs (its `plan`), and the server
// validates every plan in it with the engine's own validator (tests/test_journal_board_catalogue.py).
import catalogue from './catalogue.json'
// The Journal's own pieces (trade log, open book, calendar): widgets with a component instead of a plan.
import { PARTS, PARTS_GROUP, SAVED } from './parts'

const ALL = [...PARTS, ...catalogue.widgets.map(w => Object.freeze(w))]
export const GROUPS = Object.freeze([PARTS_GROUP, ...catalogue.groups])
// `saved` (a widget the member built) is a real type the board draws, but not a row of the list: the picker
// lists the member's own widgets by name instead.
export const WIDGETS = Object.freeze(Object.fromEntries([...ALL, SAVED].map(w => [w.id, w])))
export const WIDGET_LIST = Object.freeze(ALL)
// What the board model needs to know about a type: its sizes and nothing else.
export const TYPES = Object.freeze(Object.fromEntries(Object.values(WIDGETS).map(w => [w.id, Object.freeze({ minW: w.minW, minH: w.minH, w: w.w, h: w.h })])))

export const widgetDef = type => WIDGETS[type] || null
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
