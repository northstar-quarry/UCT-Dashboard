// What each analysis widget asks about its list, what it is set to, and what a press in one leaves on the list.
// Pure: options in, plain objects out. The server's side of it is api/services/screener/analysis.py.
import { bothEnds, ruleOf } from '../ranges'
import { GROUP_FIELDS } from '../../focus/itsGroup'
import { COMPARE, DAYS, GROUPS, HEAT, NUMBERS, PLOT, SPREAD, WHY } from '../widgetTypes'
import { isList, labelOf, midLabel, sayTick, sayValue, wordOf } from './fields'

// Most traded first, for the pictures that hold only so many.
export const EVERY_STOCK = Object.freeze({ filters: Object.freeze([]), sort: Object.freeze({ key: 'dollar_vol_30d', dir: 'desc' }) })
export const STATS = Object.freeze([['count', 'How many'], ['avg', 'Average'], ['median', 'Median'], ['share', 'Share that are'], ['max', 'Highest'], ['min', 'Lowest'], ['sum', 'Total']])
export const MAX_FIGURES = 6
// How far back the days go, in sessions: the server's own (match_days.LOOKS), held together by tests/test_screener_match_days.py.
export const LOOKS = Object.freeze([[21, '1 month'], [63, '3 months'], [126, '6 months'], [252, '1 year']])
export const DAY_SHOWS = Object.freeze([['found', 'Stocks found'], ['moves', 'New and gone']])
const MEASURES = STATS.map(([k]) => k)
/** The kind of field a statistic is about; null for a count, which is about none. */
export const typeFor = stat => (stat === 'count' || stat === 'of_all' ? null : stat === 'share' ? 'bool' : 'range')

// What a widget shows until it is set. A field the server does not have (an older build's) is answered by the server
// with a sentence, never by drawing something else.
export const DEFAULTS = Object.freeze({
  [NUMBERS]: { figures: [{ stat: 'count' }, { stat: 'avg', field: 'chg_pct_1d' }, { stat: 'avg', field: 'rs_rank' }, { stat: 'share', field: 'above_50sma' }, { stat: 'avg', field: 'adr_pct' }, { stat: 'avg', field: 'dist_52w_high_pct' }] },
  [GROUPS]: { by: 'sector', stat: 'count', field: null },
  [SPREAD]: { field: 'rs_rank' },
  [PLOT]: { x: 'dist_52w_high_pct', y: 'chg_pct_1m', size: null }, // not the RS rank: a list of leaders has four of them
  [COMPARE]: { with: null },
  [HEAT]: { by: 'sector', size: 'market_cap', tint: 'chg_pct_1d' },
  [DAYS]: { look: 63 },
})

const text = v => (typeof v === 'string' && v ? v : null)
const measure = m => {
  const stat = MEASURES.includes(m?.stat) || m?.stat === 'of_all' ? m.stat : 'count'
  const field = typeFor(stat) && text(m?.field)
  return typeFor(stat) && !field ? { stat: 'count', field: null } : { stat, field: field || null }
}
const DO = Object.fromEntries(STATS)
export const wordIn = (pairs, key) => pairs.find(([k]) => k === key)?.[1]
export const nameIn = (fields, key) => labelOf(fields.of(key) || { key })
/** "Average change today", "Above 50-day avg" (a share says its own yes), "Stocks". */
export const sayMeasure = (fields, { stat, field }) => (stat === 'count' ? 'Stocks' : stat === 'of_all' ? 'Share of the group' : stat === 'share' ? nameIn(fields, field) : `${DO[stat]} ${midLabel(nameIn(fields, field))}`.replace(/^Average avg /, 'Average '))
/** What a widget will draw, in one line, for the Create box. */
export function sayWidget(type, opts, fields) {
  const o = shownBy(type, opts), mid = key => midLabel(nameIn(fields, key))
  return {
    [NUMBERS]: () => o.figures.map(f => (f.stat === 'share' ? `${sayMeasure(fields, f)}, in percent` : f.stat === 'count' ? 'How many stocks' : sayMeasure(fields, f))).join('; '),
    [GROUPS]: () => `${o.stat === 'share' ? `${sayMeasure(fields, o)}, in percent,` : sayMeasure(fields, o)} by ${mid(o.by)}`,
    [SPREAD]: () => nameIn(fields, o.field),
    [PLOT]: () => `${nameIn(fields, o.x)} across, ${mid(o.y)} up${o.size ? `, sized by ${mid(o.size)}` : ''}`,
    [HEAT]: () => `${o.by ? `By ${mid(o.by)}` : 'In one group'}, ${o.size ? `sized by ${mid(o.size)}` : 'all the same size'}, colored by ${mid(o.tint)}`,
    [DAYS]: () => `${o.show === 'moves' ? 'The stocks new and gone' : 'How many stocks it found'} each day, ${wordIn(LOOKS, o.look)} back`,
    [COMPARE]: () => (o.with ? `Next to ${o.with.name}` : 'The second screen is chosen on the widget'),
  }[type]?.() || null
}
/** A widget's saved options as ones that can be asked with. */
export function shownBy(type, opts) {
  const d = DEFAULTS[type], o = opts || {}
  if (type === NUMBERS) {
    const own = Array.isArray(o.figures) ? o.figures.filter(f => f && f.stat !== 'of_all').map(measure).slice(0, MAX_FIGURES) : null
    return { figures: own?.length ? own : d.figures.map(measure) }
  }
  if (type === GROUPS) return { by: text(o.by) || d.by, ...measure(o.stat ? o : d) }
  if (type === SPREAD) return { field: text(o.field) || d.field }
  if (type === PLOT) return { x: text(o.x) || d.x, y: text(o.y) || d.y, size: text(o.size) }
  if (type === HEAT) return { by: o.by === 'none' ? null : text(o.by) || d.by, size: o.size === 'none' ? null : text(o.size) || d.size, tint: text(o.tint) || d.tint }
  // Without a choice of its own it shows what the screen can tell: one cut to its best 50 finds 50 every day.
  if (type === DAYS) return { look: LOOKS.some(([n]) => n === o.look) ? o.look : d.look, show: DAY_SHOWS.some(([k]) => k === o.show) ? o.show : null }
  return { with: o.with && typeof o.with === 'object' ? o.with : null }
}

/** The list a widget is about, as the server reads one, with what the OTHER widgets left on show. Never this widget's
 *  own part: its bars stay, and the pressed one is lit. */
export function listAsked(spec, parts, self) {
  if (!spec) return null
  const only = parts.filter(p => p.by !== self).flatMap(p => p.filters)
  return { filters: spec.filters || [], ...(spec.logic ? { logic: spec.logic } : {}), ...(spec.sort ? { sort: spec.sort } : {}), ...(spec.rank ? { rank: spec.rank } : {}), ...(only.length ? { only } : {}) }
}

export const askNumber = (spec, { stat, field }) => ({ kind: 'number', spec, ...(typeFor(stat) ? { stat, field } : {}) })
export const MOST_GROUPS = 40
/** What a group's bar is colored by when its own number has no up and down: how its stocks moved on the day, on average. */
export const TINT = 'chg_pct_1d'
export const askGroups = (spec, { by, stat, field }, tint = null) => ({ kind: 'groups', spec, by, limit: MOST_GROUPS, ...(tint ? { tint } : {}), ...(typeFor(stat) ? { stat, field, order: 'value' } : stat === 'of_all' ? { of_all: true } : {}) })
export const askSpread = (spec, { field }, bins) => ({ kind: 'spread', spec, field, bins })
export const MOST_DOTS = 600, MOST_TILES = 300
/** `size`: the field that sets how big each one is drawn. When not all fit, the largest are the ones drawn. */
export const askPoints = (spec, fields, limit, size = null) => ({ kind: 'points', spec, fields, limit, ...(size ? { largest: size } : {}) })
/** A day is of the whole screen, as the list on that day is: not of what is on show of it. Its order does not change which stocks it finds, so another order asks nothing. */
export const askDays = ({ filters, logic, rank }, look) => ({ kind: 'days', spec: { filters, ...(logic ? { logic } : {}), ...(rank ? { rank } : {}) }, days: look })
export const askCompare = (spec, other) => ({ kind: 'compare', spec, other })

/** colour -> the fields its Spread widgets, and the card of the selected stock, read off that stock, as text: the list on that
 *  colour reads them beside its own columns, so they move with the arrow keys and nothing is fetched for them. */
export function fieldsWanted(widgets) {
  const out = {}
  const add = (color, type, opts) => { for (const f of type === SPREAD ? [shownBy(type, opts).field] : type === WHY ? GROUP_FIELDS : []) (out[color] ||= new Set()).add(f) }
  for (const w of widgets) { add(w.color, w.type, w.opts); for (const t of w.wtabs || []) if (t) add(t.color || w.color, t.type, t.opts) }
  return Object.fromEntries(Object.entries(out).map(([c, set]) => [c, [...set].sort().join(',')]))
}

// ── a press, as part of the list ── { text, filters, mark, keep }
// `filters` leave exactly the stocks that were counted there. `mark` lights the pressed bars again. `keep`: its words as
// one rule of the screen's own ("$50 to $100" has both ends in it), for "Keep as a filter"; null where none can say it.
const words = all => (all.length < 3 ? all.join(' or ') : `${all[0]} and ${all.length - 1} more`)
export function groupPart(field, keys) {
  if (!keys.length) return null
  const same = keys.length === 1 && (field?.presets || []).find(p => p?.op && [keys[0], `,${keys[0]},`].includes(p.value))
  const { label: _label, ...rule } = same || {}
  return { text: words(keys.map(k => wordOf(field, k))), filters: [{ key: field.key, op: 'in', values: keys }], mark: keys,
    keep: { key: field.key, spec: same ? rule : { op: 'in', values: keys }, ...(isList(field) ? { several: true } : {}) } }
}

/** Bars `from` to `to` of a spread. Whole numbers are said by the last one inside ("80 to 84"), the rest by the edge. */
export function barPart(field, spread, from, to) {
  const { bins, open, whole, times } = spread
  const lo = bins[from][0], hi = bins[to][1], step = bins[from][1] - bins[from][0]
  const below = open[0] && from === 0, above = open[1] && to === bins.length - 1
  if (below && above) return null // every bar: the whole list
  const last = whole ? hi - 1 : hi
  const say = v => sayTick(field, v, times ? v : step)
  const filters = [...(below ? [] : [{ key: field.key, op: 'gte', min: lo }]), ...(above ? [] : [{ key: field.key, op: to === bins.length - 1 ? 'lte' : 'lt', max: hi }])]
  return {
    text: `${labelOf(field)} ${below ? `under ${say(hi)}` : above ? `${say(lo)} and up` : whole && last === lo ? say(lo) : `${say(lo)} to ${say(last)}`}`,
    filters, mark: [below ? -Infinity : lo, above ? Infinity : hi],
    keep: { key: field.key, spec: below ? (whole ? { op: 'lte', max: last } : { op: 'lt', max: hi }) : above ? { op: 'gte', min: lo } : { op: 'between', min: lo, max: last } },
  }
}
/** Which bars a mark lights: the bars may have moved since (the list is live). */
export const barsLit = (bins, mark) => (mark ? bins.map(([lo, hi]) => (lo + hi) / 2 >= mark[0] && (lo + hi) / 2 < mark[1]) : null)

export const yesPart = field => ({ text: labelOf(field), filters: [{ key: field.key, op: 'eq', value: 1 }], mark: field.key, keep: { key: field.key, spec: { op: 'eq', value: 1 } } })
/** A box drawn on a scatter: [lowest, highest] of each field. */
export const boxPart = (x, y, [x0, x1], [y0, y1], step) => ({
  text: [[x, x0, x1, step.x], [y, y0, y1, step.y]].map(([f, lo, hi, s]) => `${labelOf(f)} ${lo === hi ? sayValue(f, lo) : `${sayTick(f, lo, s)} to ${sayTick(f, hi, s)}`}`).join(', '),
  filters: [{ key: x.key, op: 'between', min: x0, max: x1 }, { key: y.key, op: 'between', min: y0, max: y1 }], mark: [x0, x1, y0, y1], keep: null,
})
export const namesPart = (said, tickers, mark) => ({ text: said, filters: [{ key: 'tickers', op: 'in', values: tickers }], mark, keep: null })

// The one rule that leaves what `was` and `now` leave together, or null when there is none. A group was drawn from
// stocks that pass `was`, so it stands for both; a bar can reach past the screen's own end, which then stays.
function together(was, { spec: now, several }) {
  if (!was) return now
  if (several) return null // a stock can have two candles today: one rule cannot ask for both
  if (now.op === 'in' || now.op === 'eq' || now.op === 'contains') return now
  const ends = bothEnds(was, now) // null for one field against another
  return ends && ruleOf(ends)
}
/** The parts as rules of the screen's own, or null when that would not be the same stocks: a list cut to its best N is
 *  cut again after a rule, and one rule is kept for each field. */
export function rulesOf(parts, { filters, rank }) {
  if (!parts.length || rank?.top_n || parts.some(p => !p.keep) || new Set(parts.map(p => p.keep.key)).size < parts.length) return null
  const rules = parts.map(({ keep }) => ({ key: keep.key, spec: together(filters?.[keep.key], keep) }))
  return rules.some(r => !r.spec) ? null : rules
}

/** What the Create box found, as a widget's options: `fields` it groups or draws by, `measures` it works out, and what it
 *  is about when that is not the list in use (`about`: { id, name, kind, spec }). Null for a widget that has none. */
export function optionsFrom(type, plan, about, fields) {
  const kindOf = key => fields.of(key)?.type
  const named = (plan.fields || []).filter(kindOf), said = (plan.measures || []).filter(m => m.stat === 'count' || kindOf(m.field) === typeFor(m.stat))
  const of = (t, more = []) => [...new Set([...named.filter(k => kindOf(k) === t), ...more])]
  const numbers = of('range', said.filter(m => typeFor(m.stat) === 'range').map(m => m.field)), kinds = of('enum')
  // A field with no statistic named for it is averaged, a yes or no counted as a share.
  const worked = [...said, ...named.filter(k => kindOf(k) !== 'enum' && !said.some(m => m.field === k)).map(k => ({ stat: kindOf(k) === 'bool' ? 'share' : 'avg', field: k }))]
  const by = kinds.length ? { by: kinds[0] } : {}
  const set = {
    [NUMBERS]: () => (worked.length ? { figures: worked.slice(0, MAX_FIGURES) } : {}),
    [GROUPS]: () => ({ ...by, ...(worked.length ? worked[0] : {}) }),
    [SPREAD]: () => (numbers.length ? { field: numbers[0] } : {}),
    [PLOT]: () => (numbers.length > 1 ? { x: numbers[0], y: numbers[1], ...(numbers[2] ? { size: numbers[2] } : {}) } : numbers.length ? { y: numbers[0] } : {}),
    // Named in the order of its description: the size, then the color. One alone is a size when it is an amount of money.
    [HEAT]: () => { const [size, tint] = numbers.length > 1 || fields.of(numbers[0])?.unit === '$' ? numbers : [null, numbers[0]]; return { ...by, ...(size ? { size } : {}), ...(tint ? { tint } : {}) } },
    // The length that holds as many days as were asked for, give or take a holiday.
    [DAYS]: () => ({ ...(plan.past_days ? { look: (LOOKS.find(([n]) => n >= plan.past_days * 0.95) || LOOKS.at(-1))[0] } : {}), ...(plan.changes ? { show: 'moves' } : {}) }),
    // Two names: the first next to the second. One, or stocks in words: next to the list in use.
    [COMPARE]: () => (plan.named?.length > 1 ? { of: plan.named[0], with: plan.named[1] } : about ? { with: about } : {}),
  }[type]
  return set ? { ...set(), ...(about && type !== COMPARE ? { of: about } : {}) } : null
}
