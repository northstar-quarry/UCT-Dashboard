// A plan from the Create box (api/services/screener/nl_create.py), as the panel shows it: one line for each part
// that can be taken out, and the screen that is left.
import { cleanColumns } from '../focus/tableColumns'
import { compactDigits } from '../focus/whyItsHere'
import { focusChipLabel } from '../focus/plainWords'

const some = (names, joint) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} ${joint} ${names.at(-1)}`)
const partsOf = logic => (!logic ? [] : logic.all || [logic])

/** A plan about screens by name. The server knows the names and what was asked for on top; the page holds the rules
 *  (`find(name)` -> { id, name, kind, spec } or nothing). `named`: those screens. With something added, the plan's screen
 *  is the first of them and the added rules, the added one where both have a rule for a field; with nothing added it is
 *  that screen itself (`item`). */
export function onNamed(plan, find) {
  const named = (plan.screens || []).map(n => find(n) || null)
  const lost = named.indexOf(null)
  if (lost >= 0) return { kind: 'cannot', name: '', notes: [], say: `There is no screen called ${plan.screens[lost]} any more.` }
  const [base] = named
  if (!base || named.length > 1) return { ...plan, named }
  const was = base.spec, add = plan.spec || {}, more = add.filters || []
  const logic = was.logic && add.logic ? { all: [...partsOf(was.logic), ...partsOf(add.logic)] } : was.logic || add.logic || null // never one group around another for nothing: the engine reads four deep
  if (!more.length && !add.logic && !add.sort && !add.rank) return { ...plan, named, item: base, name: base.name, spec: { filters: was.filters || [], logic: was.logic || null, sort: was.sort || null, rank: was.rank || null }, rules: ruled(base) }
  const both = new Set(more.map(f => f.key))
  return { ...plan, named, rules: [...ruled(base), ...(plan.rules || [])], spec: {
    filters: [...(was.filters || []).filter(f => !both.has(f.key)), ...more], logic,
    sort: add.sort || (add.rank ? null : was.sort) || null, rank: add.rank || was.rank || null } }
}
const ruled = s => partsOf(s.spec.logic).map(() => ({ text: `A rule of ${s.name}`, sub: [] }))

/** What a plan is about, once parts were taken out of it: the named screen when it is still that one, else a new one. */
export const aboutPlan = (plan, spec, name, out = new Set()) => (!spec ? null : plan.item && !out.size ? plan.item : { ...screenItem(name), spec })
/** The same plan for a board whose list in use is `open`, by name: a widget about that screen is about that list, and
 *  follows it ("compare this with", "my list by sector"). */
export const onList = (plan, open) => (plan.kind !== 'widget' || !open || plan.named?.[0]?.name !== open ? plan : plan.item ? { ...plan, item: null, spec: null } : plan.named.length > 1 ? { ...plan, named: plan.named.slice(1), item: plan.named[1], spec: plan.named[1].spec } : plan)

const nameOf = (key, meta) => focusChipLabel((meta?.filters || []).find(f => f.key === key) || { key, label: key, presets: [] }, {}).replace(/[:\s]+$/, '') || key

function filterWords(f, plan, meta) {
  const { key, ...v } = f
  if (key === 'universe') return v.value === 'uct' ? 'Liquid stocks only (the UCT Universe)' : 'The whole market'
  if (key === 'tickers') { const all = v.values || []; return `Only ${some(all.length > 8 ? [...all.slice(0, 7), `${all.length - 7} more`] : all, 'and')}` }
  if (key === 'list') return plan.lists?.length ? `On your list ${some(plan.lists, 'or')}` : 'On the list it searched before'
  if (key === 'scan') return `Passes your scan${typeof v.label === 'string' && v.label ? ` ${v.label}` : ''}`
  const def = (meta?.filters || []).find(d => d.key === key)
  return compactDigits(focusChipLabel(def || { key, label: key, presets: [] }, v) || key)
}

/** [{ id, text, sub }]: everything the screen is made of, in the order it is read. */
export function planParts(plan, meta) {
  const { filters = [], logic, sort, rank } = plan.spec || {}
  const order = (rank?.criteria || []).map(c => nameOf(c.key, meta))
  return [
    ...filters.map((f, i) => ({ id: `f${i}`, text: filterWords(f, plan, meta), sub: [] })),
    ...partsOf(logic).map((_, i) => ({ id: `l${i}`, text: (plan.rules?.[i]?.text || 'A group of rules').replace(/^NOT: /, 'Not: '), sub: plan.rules?.[i]?.sub || [] })),
    ...(order.length ? [{ id: 'rank', text: rank.top_n ? `The top ${rank.top_n} by ${some(order, 'and')}` : `Ranked by ${some(order, 'and')}`, sub: [] }] : []),
    ...(sort?.key && !order.length ? [{ id: 'sort', text: `Ordered by ${nameOf(sort.key, meta)}, ${sort.dir === 'asc' ? 'lowest' : 'highest'} first`, sub: [] }] : []),
  ]
}

/** The plan's screen without the parts in `out` (a Set of ids). Null when nothing is left to find stocks with. */
export function planSpec(plan, out = new Set()) {
  if (!plan?.spec) return null
  const { filters = [], logic, sort, rank } = plan.spec
  const left = filters.filter((_, i) => !out.has(`f${i}`))
  const rules = partsOf(logic).filter((_, i) => !out.has(`l${i}`))
  const keptRank = rank && !out.has('rank') ? rank : null
  const keptSort = sort && !out.has('sort') ? sort : null
  if (!left.length && !rules.length && !keptRank && !keptSort) return null
  return { filters: left, ...(rules.length ? { logic: logic.all ? { all: rules } : logic } : {}), ...(keptSort ? { sort: keptSort } : {}), ...(keptRank ? { rank: keptRank } : {}) }
}

/** What the box may change or add to: the open screen, as the server reads one. */
export const openScreen = (name, spec, columns) => (spec ? { name: String(name || '').slice(0, 120), filters: spec.filters || [], logic: spec.logic || null, sort: spec.sort || null, rank: spec.rank || null, columns: cleanColumns(columns) } : null)

/** The plan as a Results widget's options: a screen of its own, and a table when numbers were asked for. */
export function listOptions(plan, item, asTable) {
  const columns = asTable ? cleanColumns(plan.columns) : null
  const whole = columns ? { ...item.spec, columns } : item.spec
  return { spec: whole, screen: { ...item, spec: item.kind === 'made' ? whole : item.spec }, ...(columns ? { rows: 'table', cols: columns } : {}) }
}
/** A screen nobody saved yet: it has a name, and Save offers it. */
export const screenItem = name => ({ id: `made-${name}`, name, kind: 'made' })
