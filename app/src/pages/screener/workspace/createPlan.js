// A plan from the Create box (api/services/screener/nl_create.py), as the panel shows it: one line for each part
// that can be taken out, and the screen that is left.
import { cleanColumns } from '../focus/tableColumns'
import { compactDigits } from '../focus/whyItsHere'
import { focusChipLabel } from '../focus/plainWords'
import { bareDef, bareName } from '../focus/bareDef'
import { handlesOf, joinScans, ownOf, savedOf, scanOf, withoutScan } from '../focus/ownRules'
import { bothEnds, endsOf, ruleOf } from './ranges'

const some = (names, joint) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} ${joint} ${names.at(-1)}`)
const partsOf = logic => (!logic ? [] : logic.all || [logic])
const noted = (plan, said) => ({ ...plan, notes: [...(plan.notes || []), said] })
const again = (n, where) => `Picks the best ${n} again from the stocks that pass, so some may not be ${where}.`

// What the person said about a field goes for the ends it names; the screen's own rule keeps the other one ("Tight, but
// under $20"). [rules for the screen, a rule beside them when one cannot say both ends]
function joined(was, add) {
  if (was && add.key === 'scan') return [joinScans(was, add), null] // a stock passes both
  const own = endsOf(was), said = endsOf(add)
  if (!own || !said) return [add, null]
  const ends = { lo: said.lo || own.lo, hi: said.hi || own.hi }, rule = ruleOf(ends)
  if (rule) return [{ key: add.key, ...rule }, null]
  if (ends.lo && ends.hi && ends.lo.at >= ends.hi.at) return [add, null] // no stock could pass both: what was said goes
  return [add, { key: add.key, ...ruleOf(said.lo ? { hi: own.hi } : { lo: own.lo }) }]
}

/** A plan about screens by name. The server knows the names and what was asked for on top; the page holds the rules
 *  (`find(name)` -> { id, name, kind, spec } or nothing). `named`: those screens. With something added, the plan's screen
 *  is the first of them and the added rules; with nothing added it is that screen itself (`item`). A screen that keeps
 *  its best few is that screen too, and the added rules pick from those few (`only`): "UCT 50, but only tech" is the
 *  technology stocks of the fifty, never the best fifty technology stocks. */
export function onNamed(plan, find) {
  if (plan.more?.length) { // a board's other lists: each is a plan like this one
    const more = plan.more.map(m => onNamed(m, find)), own = onNamed({ ...plan, more: [] }, find)
    return [own, ...more].find(p => p.kind === 'cannot') || { ...own, more }
  }
  const named = (plan.screens || []).map(n => find(n) || null)
  const lost = named.indexOf(null)
  if (lost >= 0) return { kind: 'cannot', name: '', notes: [], say: `There is no screen called ${plan.screens[lost]} any more.` }
  const [base] = named
  if (!base || named.length > 1) return { ...plan, named }
  const was = base.spec, add = plan.spec || {}, more = add.filters || []
  const logic = was.logic && add.logic ? { all: [...partsOf(was.logic), ...partsOf(add.logic)] } : was.logic || add.logic || null // never one group around another for nothing: the engine reads four deep
  if (!more.length && !add.logic && !add.sort && !add.rank) return { ...plan, named, item: base, name: base.name, spec: wholeOf(was), rules: ruled(base) }
  const best = was.rank?.top_n
  if (best && plan.kind === 'screen' && !add.logic && !add.rank && !add.sort) return { ...plan, named, item: base, name: base.name, spec: wholeOf(was), rules: ruled(base), only: ofThose([], more) }
  if (best && (more.length || add.logic || add.rank)) plan = noted(plan, add.rank ? `Ranks every stock that passes the rules of ${base.name}, not only the ${best} on it.` : again(best, `in ${base.name}`))
  const both = new Map((was.filters || []).map(f => [f.key, f])), put = more.map(f => joined(both.get(f.key), f))
  const beside = put.map(([, rule]) => rule).filter(Boolean), said = new Set(more.map(f => f.key))
  return { ...plan, named, rules: [...ruled(base), ...(plan.rules || []), ...beside.map(() => ({ text: null, sub: [] }))], spec: {
    filters: [...(was.filters || []).filter(f => !said.has(f.key)), ...put.map(([rule]) => rule)], logic: beside.length ? { all: [...partsOf(logic), ...beside] } : logic,
    sort: (add.sort && was.rank && !add.rank ? { ...add.sort, in_rank: true } : add.sort) || (add.rank ? null : was.sort) || null, rank: add.rank || was.rank || null } }
}
const ruled = s => partsOf(s.spec.logic).map(() => ({ text: `A rule of ${s.name}`, sub: [] }))
export const wholeOf = s => ({ filters: s.filters || [], logic: s.logic || null, sort: s.sort || null, rank: s.rank || null })
// What picks from a list already cut: what did before, and what was said now, which goes where both are about one field.
// "The whole market" cannot add to such a list.
const ofThose = (had, more) => [...had.filter(f => !more.some(m => m.key === f.key)), ...more.map(m => { const was = m.key === 'scan' && had.find(f => f.key === 'scan'); return was ? joinScans(was, m) : m })].filter(f => !(f.key === 'universe' && f.value === 'all'))

const plainRule = ({ key, op, min, max, value, values }) => (op === 'eq' && typeof value === 'string' ? { key, op: 'in', values: [value] } : { key, op, ...(min != null ? { min } : {}), ...(max != null ? { max } : {}), ...(value != null ? { value } : {}), ...(values ? { values } : {}) })
const text = JSON.stringify
/** Does `now` leave only stocks that `was` leaves too? */
function within(now, was) {
  if (was.key === 'scan') return handlesOf(was).every(h => handlesOf(now).includes(h))
  const p = plainRule(now), q = plainRule(was)
  if (text(p) === text(q)) return true
  if (p.op === 'in' && q.op === 'in' && p.values && q.values) return p.values.every(v => q.values.includes(v))
  const ends = bothEnds(q, p)
  return !!ends && text(ends) === text(endsOf(p))
}
const order = rank => (rank?.criteria ? text([rank.top_n || 0, rank.criteria.map(c => [c.key, c.weight ?? 1, !!c.ascending])]) : '')
/** The same for a change to a screen that is open (`open`, as it was sent): "now only tech" over the best fifty. `had`:
 *  what already picks from them. A change to the screen's own rules picks its best again, and says so. */
export function afterCut(plan, open, had = []) {
  const best = open?.rank?.top_n, now = plan.spec
  if (plan.kind !== 'screen' || !plan.from_open || !now || !best || order(now.rank) !== order(open.rank)) return plan
  const was = open.filters || [], next = now.filters || []
  const kept = was.every(w => next.some(f => f.key === w.key && within(f, w))) && text(now.logic || null) === text(open.logic || null)
  const more = next.filter(f => !was.some(w => text(plainRule(w)) === text(plainRule(f))))
    .map(f => (f.key === 'scan' ? handlesOf(was.find(w => w.key === 'scan')).reduce((left, h) => left && withoutScan(left, h), f) : f)).filter(Boolean)
  const only = ofThose(had, kept ? more : [])
  return { ...(kept ? { ...plan, spec: wholeOf(open) } : noted(plan, again(best, 'on the list now'))), ...(only.length ? { only } : {}) }
}
/** The rules of `only` still ticked. */
export const onlyOf = (plan, out = new Set()) => (plan?.only || []).filter((_, i) => !out.has(`o${i}`))
/** Is the plan still the named screen itself? What picks from it does not change it, nor does a widget taken off its board. */
export const isItself = (plan, out = new Set()) => !!plan?.item && ![...out].some(id => !/^[ow]\d/.test(id))

/** What a plan is about, once parts were taken out of it: the named screen when it is still that one, else a new one. */
export const aboutPlan = (plan, spec, name, out = new Set()) => (!spec ? null : isItself(plan, out) ? plan.item : { ...screenItem(name), spec })
/** The same plan for a board whose list in use is `open`, by name: a widget about that screen is about that list, and
 *  follows it ("compare this with", "my list by sector"). */
export const onList = (plan, open) => (plan.kind !== 'widget' || !open || plan.named?.[0]?.name !== open ? plan : plan.item ? { ...plan, item: null, spec: null } : plan.named.length > 1 ? { ...plan, named: plan.named.slice(1), item: plan.named[1], spec: plan.named[1].spec } : plan)

const nameOf = (key, meta) => focusChipLabel((meta?.filters || []).find(f => f.key === key) || bareDef(key), {}).replace(/[:\s]+$/, '') || bareName(key)

// A saved scan by its name now, or by the one it had when the list was made.
function scanWords(f, meta) {
  const known = (meta?.filters || []).find(d => d.key === 'scan')?.scans || [], names = savedOf(f).map(h => known.find(s => s.def_hash === h)?.name).filter(Boolean)
  const said = names.length ? some(names, 'and') : !ownOf(f).length && typeof f.label === 'string' ? f.label : ''
  return `Passes your scan${said ? ` ${said}` : ''}`
}
// What a rule of its own was read as, unless its name says just that.
const linesOf = r => (r.lines || []).filter(l => l !== r.name)
/** The one scan filter as parts: a line for each rule of its own, and one for the saved scans beside them. */
const scanParts = (f, i, meta) => [...ownOf(f).map((r, j) => ({ id: `f${i}r${j}`, text: r.name, sub: linesOf(r) })), ...(savedOf(f).length ? [{ id: `f${i}s`, text: scanWords(f, meta), sub: [] }] : [])]
const scanLeft = (f, i, out) => scanOf(ownOf(f).filter((_, j) => !out.has(`f${i}r${j}`)), out.has(`f${i}s`) ? [] : savedOf(f))

function filterWords(f, plan, meta) {
  const { key, ...v } = f
  if (key === 'universe') return v.value === 'uct' ? 'Liquid stocks only (the UCT Universe)' : 'The whole market'
  if (key === 'tickers') { const all = v.values || []; return `Only ${some(all.length > 8 ? [...all.slice(0, 7), `${all.length - 7} more`] : all, 'and')}` }
  if (key === 'list') return plan.lists?.length ? `On your list ${some(plan.lists, 'or')}` : 'On the list it searched before'
  if (key === 'scan') return ownOf(f).length ? some(ownOf(f).map(r => r.name), 'and') : scanWords(f, meta)
  return compactDigits(focusChipLabel((meta?.filters || []).find(d => d.key === key) || bareDef(key), v) || bareName(key))
}

const OF_THOSE = /^(only |on your list|on the list|passes your|liquid stocks|the whole)/i // sentences of their own
const thoseWords = (f, plan, meta) => { const said = filterWords(f, plan, meta); return OF_THOSE.test(said) ? said.replace(/^Only /, '').replace(/^(On|Passes|Liquid)/, w => w.toLowerCase()) : said }

/** [{ id, text, sub }]: everything the screen is made of, in the order it is read. */
export function planParts(plan, meta) {
  const { filters = [], logic, sort, rank } = plan.spec || {}
  const order = (rank?.criteria || []).map(c => nameOf(c.key, meta))
  return [
    ...filters.flatMap((f, i) => (ownOf(f).length ? scanParts(f, i, meta) : [{ id: `f${i}`, text: filterWords(f, plan, meta), sub: [] }])),
    ...partsOf(logic).map((rule, i) => ({ id: `l${i}`, text: (plan.rules?.[i]?.text || (rule.key ? filterWords(rule, plan, meta) : 'A group of rules')).replace(/^NOT: /, 'Not: '), sub: plan.rules?.[i]?.sub || [] })),
    ...(order.length ? [{ id: 'rank', text: rank.top_n ? `The top ${rank.top_n} by ${some(order, 'and')}` : `Ranked by ${some(order, 'and')}`, sub: [] }] : []),
    ...(sort?.key && (!order.length || sort.in_rank) ? [{ id: 'sort', text: `Ordered by ${nameOf(sort.key, meta)}, ${sort.dir === 'asc' ? 'lowest' : 'highest'} first`, sub: [] }] : []),
    ...(plan.only || []).map((f, i) => ({ id: `o${i}`, text: `Of those, only${ownOf(f).length ? ':' : ''} ${thoseWords(f, plan, meta)}`, sub: ownOf(f).flatMap(linesOf) })),
  ]
}

/** The plan's screen without the parts in `out` (a Set of ids). Null when nothing is left to find stocks with. */
export function planSpec(plan, out = new Set()) {
  if (!plan?.spec) return null
  const { filters = [], logic, sort, rank } = plan.spec
  const left = filters.map((f, i) => (ownOf(f).length ? scanLeft(f, i, out) : out.has(`f${i}`) ? null : f)).filter(Boolean)
  const rules = partsOf(logic).filter((_, i) => !out.has(`l${i}`))
  const keptRank = rank && !out.has('rank') ? rank : null
  const keptSort = !sort || out.has('sort') ? null : keptRank || !sort.in_rank ? sort : { key: sort.key, dir: sort.dir } // an order of its own once the ranking is out
  if (!left.length && !rules.length && !keptRank && !keptSort) return null
  return { filters: left, ...(rules.length ? { logic: logic.all ? { all: rules } : logic } : {}), ...(keptSort ? { sort: keptSort } : {}), ...(keptRank ? { rank: keptRank } : {}) }
}

/** What the box may change or add to: the open screen, as the server reads one. */
export const openScreen = (name, spec, columns) => (spec ? { name: String(name || '').slice(0, 120), filters: spec.filters || [], logic: spec.logic || null, sort: spec.sort || null, rank: spec.rank || null, columns: cleanColumns(columns) } : null)

/** What picks from the list, as a Results widget keeps it: { text, filters }, or null. */
export function partOf(plan, meta, out) {
  const filters = onlyOf(plan, out)
  return filters.length ? { text: filters.map(f => thoseWords(f, plan, meta)).join(', '), filters } : null
}
/** What is left of a plan once the parts in `out` are gone, as a plan. */
export const leftOf = (plan, out) => { const spec = planSpec(plan, out); return { ...plan, spec: spec && wholeOf(spec), rules: (plan.rules || []).filter((_, i) => !out.has(`l${i}`)), only: onlyOf(plan, out), item: isItself(plan, out) ? plan.item : undefined, ...(plan.board ? { board: plan.board.filter((_, i) => !out.has(`w${i}`)) } : {}) } }
/** "Show short interest too", "as charts", "as it was on December 1", said of a plan on show: that plan, shown so. */
export const shownSo = (plan, how) => ({ ...plan, columns: cleanColumns([...(plan.columns || []), ...(how.columns || [])]) || [], rows: how.rows || (how.columns?.length ? 'table' : plan.rows), day: how.day || plan.day, notes: how.notes || [] })

/** The plan as a Results widget's options: a screen of its own, how its rows are drawn (`rows`), and the past `day` it is on. */
export function listOptions(plan, item, { rows = null, day = null } = {}, meta = null, out = undefined) {
  const part = day ? null : partOf(plan, meta, out) // a past day is shown whole
  const columns = rows === 'table' ? cleanColumns(plan.columns) : null
  const whole = columns ? { ...item.spec, columns } : item.spec
  return { spec: whole, screen: { ...item, spec: item.kind === 'made' ? whole : item.spec }, ...(columns ? { rows, cols: columns } : rows === 'charts' ? { rows } : {}), ...(day ? { asOf: day } : {}), ...(part ? { part } : {}) }
}
/** A screen nobody saved yet: it has a name, and Save offers it. */
export const screenItem = name => ({ id: `made-${name}`, name, kind: 'made' })
