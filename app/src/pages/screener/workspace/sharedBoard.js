// A board as it is shared with the community, and a shared one as a board of the member's own.
//
// ⛔ WHAT LEAVES IS NAMED HERE, one option at a time (TRAVELS): how rows are drawn, which columns and figures, a widget's own
// colours, a chart's timeframe. A screen, its filters, a part of a list, a stock, a past day, a formula and the names a
// member typed on a widget have no entry, so they stay. The server checks the same list again and is the one that counts
// (api/services/screener/shared_boards.py; tests/test_screener_shared_boards.py holds the two together).
import { SWITCHES } from '../focus/board/boardModel'
import { asColumn, cleanWidgets, inOrder } from './boardModel'
import { NAMED } from './options/asks'
import { CONTRACTS, DAYS, GROUPS, HEAT, INTEREST, IV_RANK, NUMBERS, PLOT, RESULTS, SCREENS, SPREAD, VOLUME, WHY, isScreenerType } from './widgetTypes'

export const SHARED_VERSION = 2
// Of an options list: which stocks, by the kind of it only (the ones a member named stay behind), and a ready-made set of
// filters, never filters of their own.
const TRAVELS = {
  [RESULTS]: ['rows', 'cols', 'widths', 'setup', 'lineWidths', 'grid', ...SWITCHES.map(([k]) => k)],
  [NUMBERS]: ['figures'],
  [GROUPS]: ['by', 'stat', 'field'],
  [SPREAD]: ['field'],
  [PLOT]: ['x', 'y', 'size'],
  [HEAT]: ['by', 'size', 'tint'],
  [DAYS]: ['look', 'show'],
  [CONTRACTS]: ['of', 'set', 'sort'],
  [VOLUME]: ['of', 'floor', 'sort'],
  [IV_RANK]: ['of', 'end', 'floor', 'sort'],
  [INTEREST]: ['of', 'by', 'side', 'sort'],
  chart: ['tf'],
}
const COLORS = ['bgMode', 'bg', 'bgGradient', 'textColor', 'upColor', 'downColor']
const pick = (from, keys) => Object.fromEntries(keys.filter(k => from?.[k] !== undefined && from[k] !== null).map(k => [k, from[k]]))
const bag = opts => (Object.keys(opts).length ? { opts } : {})

/** `eachOwn`: on this board every widget wears its own colours, so they count without having stepped out of the board's. */
function optsToShare(type, opts, eachOwn) {
  const out = pick(opts, TRAVELS[type] || [])
  if (out.of === NAMED) delete out.of
  if (!isScreenerType(type)) return out // a Charts widget's colours are the chart's of whoever uses the board
  const own = opts?.ownLook === true || eachOwn
  const settings = pick(opts?.settings, own ? [...COLORS, 'fontSize'] : ['fontSize'])
  if (Object.keys(settings).length) { out.settings = settings; if (own && COLORS.some(k => k in settings)) out.ownLook = true }
  return out
}

/** The board as it is sent. Its lists are numbered in reading order, so each opens another of the screens its new owner pinned. */
export function toShared(board, { phone = false, eachOwn = false } = {}) {
  let lists = 0
  const face = w => {
    const opts = optsToShare(w.type, w.opts, eachOwn)
    if (w.type === RESULTS) { if (lists) opts.nth = lists; lists += 1 }
    return { type: w.type, color: w.color, ...bag(opts) }
  }
  return {
    v: SHARED_VERSION, for: phone ? 'phone' : 'wide',
    widgets: inOrder(board.widgets).map(w => ({ ...face(w), x: w.x, y: w.y, w: w.w, h: w.h, ...(w.wtabs?.length ? { tabs: w.wtabs.map(face) } : {}) })),
  }
}

// The scan board's widgets (the page before this one), whose shared layouts are in the same gallery.
const FORMER = { results: RESULTS, details: WHY, screens: SCREENS, chart: 'chart', news: 'news' }

/** A shared board's widgets, ready for a board here (`api.addPresetBoard({ name, widgets })`), or null when this page
 *  cannot draw it: none of its widgets is known here, or it is a phone's one column and this is not a phone. A board made
 *  for a wider screen is offered on a phone when more than its list is left of it there. */
export function fromShared(layout, { types, phone = false }) {
  if (!layout || !Array.isArray(layout.widgets) || (layout.for === 'phone' && !phone)) return null
  const older = layout.v !== SHARED_VERSION
  const raw = layout.widgets.map(w => (older
    ? { type: FORMER[w?.type], x: w?.x, y: w?.y, w: w?.w, h: w?.h, color: 'A', ...bag(pick(w?.opts, ['rows'])) }
    : { ...w, wtabs: (w?.tabs || []).map((t, n) => ({ ...t, id: `t-${n + 1}` })) })).map((w, i) => ({ ...w, id: `w-${i + 1}` }))
  if (phone && layout.for !== 'phone') { const left = asColumn({ widgets: cleanWidgets(raw, {}) }, types)?.widgets; return left?.length > 1 ? left : null }
  const known = raw.filter(w => types[w.type]).map(w => (w.wtabs ? { ...w, wtabs: w.wtabs.filter(t => types[t.type]) } : w))
  const widgets = cleanWidgets(known, types).map(w => { const { id: _, ...rest } = w; return rest })
  return widgets.length ? widgets : null
}
