// A whole board from one sentence ("a biotech board with the strongest stocks, a heat map, a chart and news"): what
// each of its widgets is set to, and where they stand. The server says which widgets and which lists
// (api/services/screener/nl_create.py); where they stand is worked out here, by the sizes this page knows.
// Pure: a plan in, a board out, in the shape a ready-made board has (presets.js).
import { BASE_GROUPS } from '../../charts/colorGroups'
import { aboutPlan, listOptions, planSpec, screenItem, wholeOf } from './createPlan'
import { optionsFrom } from './analysis/asks'
import { LIST, cleanOptions, leads } from './options/asks'
import { COLS, ROWS, rowOf } from './boardModel'
import { COMPARE, CONTRACT, NUMBERS, RESULTS, SCREENS, WHY, isOptionType, isScreenerType } from './widgetTypes'

// ── where they stand ──
// The house arrangement: the chart (or what stands in for it) is the biggest, each list is a tall column at the side
// with one thing under it, figures are a strip across the top, and the rest share the rows under the big one.
const NARROW = [WHY, 'news', 'tradeExchangeNews', 'alerts', 'calendar', 'profile', 'watchlist', 'themes', 'notebook', 'researchLibrary']
const sum = all => all.reduce((a, b) => a + b, 0)

/** `total` cells shared out by weight, none under its minimum, all of them used. Null when the minimums do not fit. */
export function share(total, parts) {
  if (sum(parts.map(p => p.min)) > total) return null
  const weight = sum(parts.map(p => p.weight)), out = parts.map(p => Math.max(p.min, Math.round((total * p.weight) / weight)))
  for (let off = sum(out) - total; off !== 0; off = sum(out) - total) {
    // what is over comes off the one furthest over its due; what is missing goes to the one furthest under it
    const due = parts.map((p, i) => (total * p.weight) / weight - out[i])
    const able = parts.map((p, i) => i).filter(i => off < 0 || out[i] > parts[i].min)
    const at = able.reduce((a, b) => (off > 0 ? due[b] < due[a] : due[b] > due[a]) ? b : a)
    out[at] -= Math.sign(off)
  }
  return out
}

// The rows a number of widgets can stand in, the best looking first; the first that every widget fits in is used.
const SHAPES = { 1: [[1]], 2: [[1, 1], [2]], 3: [[1, 2], [2, 1], [1, 1, 1]], 4: [[1, 3], [2, 2], [1, 2, 1]], 5: [[2, 3], [1, 2, 2], [2, 2, 1]], 6: [[2, 4], [3, 3], [2, 2, 2]], 7: [[3, 4], [2, 2, 3], [1, 3, 3]], 8: [[4, 4], [2, 3, 3], [3, 3, 2], [2, 2, 2, 2]] }

function inRows(all, box, types, big) {
  for (const shape of SHAPES[all.length] || []) {
    let at = 0
    const rows = shape.map(n => all.slice(at, (at += n)))
    const heights = share(box.h, rows.map((row, i) => ({ min: Math.max(...row.map(w => types[w.type].minH)), weight: i || !big ? 2 : 3 })))
    const widths = heights && rows.map(row => share(box.w, row.map(w => ({ min: types[w.type].minW, weight: big && w === all[0] ? 2 : 1 }))))
    if (!widths || widths.includes(null)) continue
    let y = box.y
    return rows.flatMap((row, r) => {
      let x = box.x
      const line = row.map((w, i) => { const b = { ...w, x, y, w: widths[r][i], h: heights[r] }; x += widths[r][i]; return b })
      y += heights[r]
      return line
    })
  }
  return null
}

/** Widgets `{ type, of, ... }` (`of`: the list it is about, 0 first), each with its box, filling the board. `wide`: a list of
 *  figures needs more width. The order they come back in is not theirs. */
export function arrange(widgets, types, { tablet = false, wide = false } = {}) {
  const lists = widgets.filter(w => w.type === RESULTS), left = widgets.filter(w => w.type !== RESULTS)
  const take = fits => { const i = left.findIndex(fits); return i < 0 ? null : left.splice(i, 1)[0] }
  const columns = lists.map(list => {
    const under = take(w => w.type === WHY && w.of === list.of) || (left.some(w => !NARROW.includes(w.type)) ? take(w => NARROW.includes(w.type) && w.type !== WHY) : null)
    return { side: 'list', all: under ? [list, under] : [list] }
  })
  // On a board about options the first of their lists is the tall column, at the left as on the ready-made ones.
  const lead = !lists.length && left.length > 1 ? take(w => isOptionType(w.type) && w.type !== CONTRACT) : null
  if (lead) columns.push({ side: 'options', all: [lead] })
  if (!lead && !lists.length && left.length > 1 && left.some(w => !NARROW.includes(w.type))) {
    const feeds = [take(w => NARROW.includes(w.type)), left.length > 1 ? take(w => NARROW.includes(w.type)) : null].filter(Boolean)
    if (feeds.length) columns.push({ side: 'feed', all: feeds })
  }
  const screens = left.length > 1 || columns.length ? take(w => w.type === SCREENS) : null
  const strip = left.length > 1 ? left.filter(w => w.type === NUMBERS) : []
  const main = left.filter(w => !strip.includes(w))
  const hero = main.find(w => w.type === 'chart') || main[0]
  const middle = hero ? [hero, ...main.filter(w => w !== hero)] : []

  const across = [...(screens ? [{ side: 'screens', all: [screens] }] : []), ...columns]
  const minOf = c => Math.max(...c.all.map(w => types[w.type].minW))
  const listW = lists.length > 2 ? 5 : lists.length === 2 ? 6 : tablet ? 9 : wide ? 10 : 7
  const wanted = c => Math.max(minOf(c), c.side === 'screens' ? 4 : c.side === 'feed' ? 7 : c.side === 'options' ? 9 : listW)
  const need = middle.length || strip.length ? 24 - sum(across.map(wanted)) : 0
  const widths = need > 0 ? across.map(wanted) : share(COLS, across.map(c => ({ min: minOf(c), weight: wanted(c) })))
  if (!widths) return null

  // One list is at the right of the chart, as on the ready-made board; of two, the first is at the left.
  const order = across.map((c, i) => ({ ...c, w: widths[i] }))
  const atLeft = lists.length > 1 ? order.filter((c, i) => c.side === 'screens' || i === order.findIndex(o => o.side === 'list')) : order.filter(c => c.side === 'screens' || c.side === 'options')
  const atRight = order.filter(c => !atLeft.includes(c))
  const out = []
  let x = 0
  const stand = c => {
    const heights = share(ROWS, c.all.map((w, i) => ({ min: types[w.type].minH, weight: i ? 7 : 13 })))
    if (!heights) return false
    let y = 0
    c.all.forEach((w, i) => { out.push({ ...w, x, y, w: c.w, h: heights[i] }); y += heights[i] })
    x += c.w
    return true
  }
  if (!atLeft.every(stand)) return null
  if (need > 0) {
    let y = 0
    if (strip.length) {
      const one = middle.length ? inRows(strip, { x, y: 0, w: need, h: 4 }, types, false) : inRows(strip, { x, y: 0, w: need, h: ROWS }, types, false)
      if (!one) return null
      out.push(...one)
      y = 4
    }
    const rest = middle.length ? inRows(middle, { x, y, w: need, h: ROWS - y }, types, true) : []
    if (!rest) return null
    out.push(...rest)
    x += need
  }
  return atRight.every(stand) ? out : null
}
// On a phone they are one strip: the lists first.
const inStrip = widgets => [...widgets.filter(w => w.type === RESULTS), ...widgets.filter(w => w.type !== RESULTS)].map((w, i) => ({ ...w, ...rowOf(i) }))

// ── the plan ──
const LIST_KEYS = ['spec', 'rules', 'lists', 'item', 'named', 'only', 'kept', 'columns', 'rows', 'listName']
const listPart = plan => Object.fromEntries(LIST_KEYS.map(k => [k, plan[k]]))
const itemOf = ({ widget, fields = [], measures = [], past_days = 0, changes = false, options, stock }) => ({ widget, fields, measures, past_days, changes, of_list: 1, ...(isOptionType(widget) ? { options: options || {}, stock: stock || null } : {}) })
const plain = name => String(name || '').replace(/\s+(board|workspace|page|layout|dashboard)$/i, '').trim()
const readsList = w => (isOptionType(w.widget) ? w.options?.of === LIST : isScreenerType(w.widget) && w.widget !== SCREENS)

/** A board plan with every list it names on it: a list nobody can see is no list. `open`: the list in use ({ name, spec, columns,
 *  item }), for a board that is about that one. */
export function wholeBoard(plan, open) {
  const about = !plan.spec && open?.spec && (plan.from_open || plan.board.some(w => w.of_list === 1 && readsList(w)))
    ? { ...plan, spec: wholeOf(open.spec), rules: [], listName: open.name, item: open.item || undefined, columns: plan.columns?.length ? plan.columns : [] } : plan
  const missing = [about.spec ? 1 : 0, ...(about.more || []).map((_, i) => i + 2)].filter(n => n && !about.board.some(w => w.widget === RESULTS && w.of_list === n))
  return { ...about, listName: about.listName || about.list_name || undefined, from_open: false, board: [...missing.map(n => ({ ...itemOf({ widget: RESULTS }), of_list: n })), ...about.board] }
}
/** What an answer about the board plan on show leaves: that board, with what was asked changed. Null: it is about something else. */
export function ontoBoard(shown, read) {
  const said = { notes: read.notes || [] }
  if (read.kind === 'board') return { ...read, name: read.name || shown.name, ...(!read.from_open ? {} : read.spec ? { listName: shown.listName } : listPart(shown)) }
  if (read.kind === 'widget' && !read.spec) return { ...shown, ...said, board: [...shown.board, itemOf(read)] }
  if (read.kind === 'screen' && read.from_open) return { ...shown, ...said, ...listPart(read), listName: shown.listName, columns: read.columns?.length ? read.columns : shown.columns, rows: read.rows || shown.rows }
  if (read.kind === 'columns') return { ...shown, ...said, columns: [...new Set([...(shown.columns || []), ...(read.columns || [])])], rows: read.rows || (read.columns?.length ? 'table' : shown.rows) }
  return null
}
/** The plan as it is sent back to be changed. */
export const boardSaid = (plan, name) => ({ name: String(name || plan.name || '').slice(0, 120), widgets: plan.board.map(w => ({ ...itemOf(w), of_list: w.of_list })),
  more: (plan.more || []).map(m => ({ name: m.name, filters: m.spec?.filters || [], logic: m.spec?.logic || null, sort: m.spec?.sort || null, rank: m.spec?.rank || null })) })
export const listNameOf = (plan, name) => plan.listName || plan.item?.name || plain(name) || 'My list'
/** The widgets still ticked, with their ids in the plan. */
export const widgetsLeft = (plan, out = new Set()) => plan.board.map((w, i) => ({ ...w, id: `w${i}` })).filter(w => !out.has(w.id))

/** Its lists, first the board's own: [{ name, item, spec }], null where there is none (a board of a chart and the news). */
export function listsOf(plan, out, name) {
  const title = listNameOf(plan, name)
  return [aboutPlan(plan, planSpec(plan, out), title, out), ...(plan.more || []).map((m, i) => m.item || (m.spec ? { ...screenItem(m.name || `${title} ${i + 2}`), spec: planSpec(m) } : null))]
}

/** What each widget is set to: its options, as the widget keeps them. */
export function setTo(plan, w, lists, { fields, meta, out }) {
  const at = w.of_list - 1, list = lists[at]
  if (w.widget === RESULTS) return { rows: 'line', nth: at, ...(list ? at ? listOptions(plan.more[at - 1], list) : listOptions(plan, list, { rows: plan.rows }, meta, out) : {}) }
  if (w.widget === COMPARE) { const other = lists.find((l, i) => l && i !== at); return other ? { with: other } : {} }
  return (isOptionType(w.widget) ? cleanOptions(w.widget, w.options) : optionsFrom(w.widget, w, null, fields)) || null
}
/** The color of a widget that has not its list's: another stock than the first one named, and beside a named stock a list of
 *  the whole market, which would put its own first row in that stock's place. Null: its list's. */
function ownColors(widgets, many) {
  const all = [...new Set(widgets.map(w => w.stock).filter(Boolean))], free = many + Math.max(0, all.length - 1)
  return w => (all.indexOf(w.stock) > 0 ? BASE_GROUPS[many + all.indexOf(w.stock) - 1] : all.length && !w.stock && leads(w.type, w.opts) ? BASE_GROUPS[free] : null)
}
/** The plan as a ready-made board: { name, widgets: [{ type, x, y, w, h, color, opts }], stocks?: { color: the stock on it } }. Null when nothing is left on it, or it
 *  does not fit. `types`: what this page can draw. */
export function boardFrom(plan, name, { fields, meta, out = new Set(), types, tier = 'desktop' }) {
  const lists = listsOf(plan, out, name)
  const all = widgetsLeft(plan, out).filter(w => types[w.widget]).map(w => ({ type: w.widget, of: w.of_list - 1, stock: w.stock || null, opts: setTo(plan, w, lists, { fields, meta, out }) }))
  if (!all.length) return null
  const wide = plan.rows === 'table' && (plan.columns || []).length > 3
  const placed = tier === 'phone' ? inStrip(all) : arrange(all, types, { tablet: tier === 'tablet', wide })
  if (!placed) return null
  const own = ownColors(all, Math.max(1, lists.filter(Boolean).length)), colorOf = w => (tier === 'phone' ? 'A' : own(w) || BASE_GROUPS[w.of] || 'A')
  const stocks = Object.fromEntries(placed.filter(w => w.stock).map(w => [colorOf(w), w.stock]))
  return { name: String(name || plan.name || 'My board'), ...(Object.keys(stocks).length ? { stocks } : {}),
    widgets: placed.map(({ of, opts, stock, ...w }) => ({ ...w, color: colorOf({ ...w, of, stock, opts }), ...(opts && Object.keys(opts).length ? { opts } : {}) })) }
}
