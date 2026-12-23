// A plan from the Create box (api/services/screener/nl_create.py), as the panel shows it: one line for each part
// that can be taken out, and the screen that is left.
import { cleanColumns } from '../focus/tableColumns'
import { compactDigits } from '../focus/whyItsHere'
import { focusChipLabel } from '../focus/plainWords'

const some = (names, joint) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} ${joint} ${names.at(-1)}`)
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
    ...(logic?.all || (logic ? [logic] : [])).map((_, i) => ({ id: `l${i}`, text: (plan.rules?.[i]?.text || 'A group of rules').replace(/^NOT: /, 'Not: '), sub: plan.rules?.[i]?.sub || [] })),
    ...(order.length ? [{ id: 'rank', text: rank.top_n ? `The top ${rank.top_n} by ${some(order, 'and')}` : `Ranked by ${some(order, 'and')}`, sub: [] }] : []),
    ...(sort?.key && !order.length ? [{ id: 'sort', text: `Ordered by ${nameOf(sort.key, meta)}, ${sort.dir === 'asc' ? 'lowest' : 'highest'} first`, sub: [] }] : []),
  ]
}

/** The plan's screen without the parts in `out` (a Set of ids). Null when nothing is left to find stocks with. */
export function planSpec(plan, out = new Set()) {
  if (!plan?.spec) return null
  const { filters = [], logic, sort, rank } = plan.spec
  const left = filters.filter((_, i) => !out.has(`f${i}`))
  const rules = (logic?.all || (logic ? [logic] : [])).filter((_, i) => !out.has(`l${i}`))
  const keptRank = rank && !out.has('rank') ? rank : null
  const keptSort = sort && !out.has('sort') ? sort : null
  if (!left.length && !rules.length && !keptRank && !keptSort) return null
  return { filters: left, ...(rules.length ? { logic: logic.all ? { all: rules } : logic } : {}), ...(keptSort ? { sort: keptSort } : {}), ...(keptRank ? { rank: keptRank } : {}) }
}

/** What the box may change or add to: the open screen, as the server reads one. */
export const openScreen = (name, spec, columns) => (spec ? { name: String(name || '').slice(0, 120), filters: spec.filters || [], logic: spec.logic || null, sort: spec.sort || null, rank: spec.rank || null, columns: cleanColumns(columns) } : null)

/** The plan as a Results widget's options: a screen of its own, and a table when numbers were asked for. */
export function listOptions(plan, spec, name, asTable) {
  const columns = asTable ? cleanColumns(plan.columns) : null
  const whole = columns ? { ...spec, columns } : spec
  return { spec: whole, screen: { ...screenItem(name), spec: whole }, ...(columns ? { rows: 'table', cols: columns } : {}) }
}
/** A screen nobody saved yet: it has a name, and Save offers it. */
export const screenItem = name => ({ id: `made-${name}`, name, kind: 'made' })
