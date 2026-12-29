// Spec §6.3. A ✓ only for a filter that reads one column with a plain
// comparison; pools read "In …"; everything that cannot be checked per row
// (scan joins, logic trees, ranks, field-to-field, structure contains) is a
// plain sentence. Never a ✓ we cannot back with the row's own value.
import { chipLabel, valueWord, CODE_ENUM_KEYS } from '../chipLabel'
import { plainColumnLabel, structureSentence, patternEngineSentence, relationWords, wholeWords, lowerOperator, compact, compactDigits, requiresFalse, yesNoWords, volumeRule, logicWords } from './plainWords'
import { sessionCloseLabel } from './dates'
import { bareDef, bareName } from './bareDef'
import { countFilters, ownOf, savedOf } from './ownRules'

export const NOT_CHECKABLE_KEYS = new Set([
  'universe', 'list', 'scan', 'tickers', 'arith', 'base_structure', 'pattern_engine_id',
])
const CHECK_OPS = new Set(['gte', 'lte', 'gt', 'lt', 'between', 'eq', 'in', 'not_in'])
const MAX = 5
// RS screens (unit U5): the strip's places kept for fact notes when the screen's own filter
// checks would fill it. Every RS screen has five or more filters, so facts appended after them
// under a cap of five would never be seen. Decided 2026-11-14 (coordinator, unit U6): two of
// the five places stay with the RS facts.
export const FACT_SLOTS = 2

// (Exported with the four wording helpers below for whyNot.js, unit U8: "Why isn't a stock
// here?" words each rule exactly as this strip does, so the two can never read differently.)
export const isCheckable = (key, spec) =>
  !NOT_CHECKABLE_KEYS.has(key) && CHECK_OPS.has(spec?.op) && !String(spec?.op || '').endsWith('_col')

// The rules a stock's own row proves although they are no plain comparison: one column against another, and the pattern a
// screen is about.
const RELATIONS = { gte_col: (a, b) => a >= b, gt_col: (a, b) => a > b, lte_col: (a, b) => a <= b, lt_col: (a, b) => a < b }
const isStructure = (key, spec) => key === 'base_structure' && spec?.op === 'contains' && !!spec.value
const provenBy = (key, spec) => (isStructure(key, spec) ? ['base_matches'] : // the column that filter reads
  RELATIONS[spec?.op] && spec.other ? [key, spec.other] : [])

/** The columns the plain comparisons read: what "Why isn't a stock here?" judges a row by. */
export const checkColumns = filters => Object.entries(filters || {}).filter(([k, v]) => v && isCheckable(k, v)).map(([k]) => k)
// The one number a ranked screen goes by, or null when it weighs several.
const rankedOn = rank => (Array.isArray(rank?.criteria) && rank.criteria.length === 1 && rank.criteria[0]?.key) || null
/** Those, and the ones that prove the rest. */
export const whyColumns = (filters, rank = null) => [...Object.entries(filters || {}).flatMap(([k, v]) => (!v ? [] : isCheckable(k, v) ? [k] : provenBy(k, v))), ...(rankedOn(rank) ? [rankedOn(rank)] : [])]

// A row value we cannot read: absent, empty, or a non-finite number. Such a
// filter cannot be backed by the row, so it is a note, never a ✓.
export const isMissing = v =>
  v === null || v === undefined || v === '' || (typeof v === 'number' && !Number.isFinite(v))

// Bool row value: only 1 / true / 'true' / '1' read Yes; 0 / false / '0' read No.
export const isYes = v => Number(v) === 1 || v === true || v === 'true'

export { compact, compactDigits, requiresFalse }

export function fmtValue(def, v) {
  if (isMissing(v)) return '—'
  if (def?.type === 'bool') return isYes(v) ? 'Yes' : 'No'
  // A stored code reads as its word ("At pivot", never "at_pivot"); several stored together (",hammer,doji,") as theirs.
  if (typeof v === 'string' && /^,.+,$/.test(v)) return v.slice(1, -1).split(',').map(code => valueWord(def, `,${code},`).replace(/^,|,$/g, '')).join(', ')
  if (typeof v !== 'number') return valueWord(def, v)
  const big = compact(v)
  const n = big ?? (Math.abs(v) >= 100 ? v.toFixed(2).replace(/\.00$/, '') : String(Math.round(v * 100) / 100))
  if (def?.unit === '$') return `$${n}`
  if (def?.unit === '%') return `${n}%`
  if (def?.unit === '×' || def?.unit === 'x') return `${n}×`
  if (def?.key === 'weeks_up') return `${n} week${v === 1 ? '' : 's'}`
  if (def?.key === 'group_place_1d') return `#${n}`
  return n
}

// chipLabel says "RS Rank: ≥ 80"; the strip reads "RS Rank ≥ 80".
const stripColon = s => s.replace(/:\s*/, ' ').replace(/\s+/g, ' ').trim()

export function checkLabel(def, spec) {
  const whole = wholeWords(def.key, spec)
  if (whole) return whole
  if (def.type === 'bool') return yesNoWords(def.label, spec)
  if ((spec.op === 'in' || spec.op === 'not_in') && Array.isArray(spec.values) && spec.values.length) {
    const list = spec.values.map(v => valueWord(def, v)).join(', ')
    return stripColon(spec.op === 'not_in' ? `${def.label}: not ${list}` : `${def.label}: ${list}`)
  }
  return compactDigits(stripColon(lowerOperator(chipLabel(def, spec))))
}

// Does `v` satisfy a plain comparison? Used only where the shown value is NOT the one the
// screen ran on (a live price): the scan's own answer already vouches for the snapshot value.
function satisfies(spec, v) {
  switch (spec.op) {
    case 'gte': return !Number.isFinite(spec.min) || v >= spec.min
    case 'lte': return !Number.isFinite(spec.max) || v <= spec.max
    case 'gt': return !Number.isFinite(spec.min) || v > spec.min
    case 'lt': return !Number.isFinite(spec.max) || v < spec.max
    case 'between': return (!Number.isFinite(spec.min) || v >= spec.min) && (!Number.isFinite(spec.max) || v <= spec.max)
    default: return true
  }
}

// The columns whose live value is shown instead of the snapshot's (livePrice.js decides it).
const LIVE_FIELDS = { price: 'price', chg_pct_1d: 'chg' }

// P10: a structure filter reads as what the stock has or is doing ("Has a short boxy base",
// "In a downtrend: lower highs and lows"), from the preset names in plain words (plainWords
// structureSentence); any other filter that cannot be checked per row reads its chip.
export function noteLabel(key, def, spec, labelOf) {
  const relation = relationWords(key, def.label, spec, labelOf)
  if (relation) return relation
  const chip = stripColon(lowerOperator(chipLabel(def, spec) || ''))
  const preset = (def.presets || []).find(o => o.op === spec.op && o.value === spec.value && o.label && o.label !== 'Any')
  if (key === 'base_structure' && preset) {
    return structureSentence(preset.label)
  }
  // The engine's verdict, not the row's structure: the setup line beside this strip names the
  // base read, which can call the same stock something else (or nothing).
  if (key === 'pattern_engine_id' && spec.op === 'contains') {
    return patternEngineSentence(preset?.label, spec.value)
  }
  return chip && chip !== def.label ? compactDigits(chip) : `Matches ${def.label}`
}

// The tick for such a rule when the row holds what proves it, else null (it stays a note). Two columns are shown side by
// side, unless the sentence is not about their numbers ("Closed at or under the buy point the day before").
function proven(key, def, spec, row, defs) {
  const [mine, other] = provenBy(key, spec)
  if (!mine || isMissing(row?.[mine])) return null
  if (!other) return String(row[mine]).includes(spec.value) ? {} : null
  if (isMissing(row[other]) || !RELATIONS[spec.op](row[mine], row[other])) return null
  return relationWords(key, def.label, spec).startsWith(def.label) ? { value: `${fmtValue(def, row[mine])} vs ${fmtValue(defs[other] || bareDef(other), row[other])}` } : {}
}

// The screen's own criteria: the volume rule the ready-made screens share is ticked with the number that met it; any other
// set is only named.
function logicItem(logic, row) {
  const rule = volumeRule(logic)
  if (!rule) return { kind: 'note', label: "Matches the screen's custom criteria" }
  const v = isMissing(row?.rvol_live) ? row?.vol_ratio : row.rvol_live
  return !isMissing(v) && v >= rule.min ? { kind: 'check', label: logicWords(logic), value: `${v.toFixed(1)}×` } : { kind: 'note', label: logicWords(logic) }
}

// Trader archive (2026-10-16): ONE evidence item naming the team's newest call
// on the name. Always a 'note', never a ✓: it is context the screen did not
// test, so nothing here may read as a condition the row met. Present only when
// the row carries the archive columns (the Team Archive view, or a member who
// added them) and the team has actually called the name.
export function archiveNote(row) {
  const n = Number(row?.archive_calls_n)
  if (!Number.isFinite(n) || n < 1) return null
  const setup = row?.archive_last_setup ? String(row.archive_last_setup).replace(/_/g, ' ') : null
  const date = row?.archive_last_call_date ? String(row.archive_last_call_date).slice(0, 10) : null
  const r20 = Number(row?.archive_last_r20)
  const outcome = row?.archive_last_r20 != null && Number.isFinite(r20)
    ? ` (r20 ${r20 >= 0 ? '+' : ''}${r20.toFixed(1)}%)` : ''
  const head = setup && date ? `Team: ${setup} called ${date}${outcome}` : date ? `Team: called ${date}${outcome}` : 'Team: called'
  return { kind: 'note', label: `${head} · ${n} call${n === 1 ? '' : 's'}` }
}

// What a rule is called and its unit come with the registry. Until it answers the reasons wait: a rule said by a
// column's short name first and its full one a moment later reads as two rules. (If it cannot be loaded, bareDef names it.)
// `naming`: how many lines are kept for them, at most the four the card shows; how many more there are is known already.
export const namingOf = rules => ({ items: [], more: Math.max(0, rules - 4), filters: rules, tested: 0, naming: Math.min(4, rules) })

// `facts` (RS screens only, rsRows.rowFacts): notes about the row the screen did not test. They
// follow the filter checks, most distinctive first, inside the strip's maximum. When the checks
// alone would leave them fewer than FACT_SLOTS places, the last places go to the facts and the
// checks they displace are counted into `more` (which opens the Filters drawer, where they are).
// A fact that does not fit is simply not shown: it is no filter, so it is never counted there.
// `filters`: how many of them the Filters button counts (no pool, no note about the stock), and `tested`: how many of `items`,
// from the first, came from the screen and not from `facts`.
export function whyItsHere({ filters = {}, logic = null, rank = null, metaFilters = [], row = {}, live = null, snapshotDate = null, facts = null } = {}) {
  const defs = Object.fromEntries((metaFilters || []).map(f => [f.key, f]))
  const all = []
  const counted = countFilters(filters) + (logic ? 1 : 0)
  // The close the row's numbers describe: its own bars_asof, else the session before the build.
  const asOfClose = sessionCloseLabel(snapshotDate, row?.bars_asof)
  for (const [key, spec] of Object.entries(filters || {})) {
    if (!spec) continue
    if (key === 'universe') { all.push({ kind: 'pool', label: `In ${spec.label || 'UCT Universe'}` }); continue }
    if (key === 'list') { all.push({ kind: 'pool', label: `In ${spec.label || 'your list'}` }); continue }
    if (key === 'scan') {
      const own = ownOf(spec) // rules in the member's own words, each by its name
      for (const r of own) all.push({ kind: 'check', label: r.name, own: r.handle })
      if (savedOf(spec).length) all.push({ kind: 'note', label: `In My Scan ${own.length ? '' : spec.label || ''}`.trim() })
      continue
    }
    const raw = defs[key] || bareDef(key)
    // Plain words (owner decision 5): the strip names a column as the list and sort menu do.
    const def = { ...raw, label: plainColumnLabel(key) || raw.label }
    if (!isCheckable(key, spec)) {
      const met = proven(key, def, spec, row, defs)
      all.push({ kind: met ? 'check' : 'note', label: noteLabel(key, def, spec, k => defs[k]?.label || bareName(k)), ...met }); continue
    }
    const label = checkLabel(def, spec)
    const field = LIVE_FIELDS[key]
    if (field && live?.live) {
      // B5: the header shows the live price, so the strip checks the live price too.
      const v = live[field]
      if (isMissing(v)) { all.push({ kind: 'note', label, value: '—' }); continue }
      if (satisfies(spec, v)) { all.push({ kind: 'check', label, value: fmtValue(def, v) }); continue }
      // Moved out of range since the snapshot: say so, and say when it matched.
      all.push({ kind: 'note', label, value: `${fmtValue(def, v)} now${asOfClose ? ` (matched at ${asOfClose})` : ''}` })
      continue
    }
    if (isMissing(row[key])) {
      // RS screens (unit U6): a blank PASSES an exclude list on the server (query.py keeps a NULL
      // under not_in), and for the Setup label and its flag a blank is the ordinary answer (no
      // label, no flag). The row is here because it holds none of the excluded ones: a check.
      // Every other filter keeps its rule: a value the row does not carry is never a tick.
      if (spec.op === 'not_in' && CODE_ENUM_KEYS.has(key)) { all.push({ kind: 'check', label, value: 'None' }); continue }
      all.push({ kind: 'note', label, value: '—' }); continue
    }
    const value = fmtValue(def, row[key])
    // The one word a rule asks for stands in its sentence and is not said again beside it ("Sector Technology").
    if (typeof row[key] === 'string' && !(spec.values?.length > 1) && label.endsWith(` ${value}`)) { all.push({ kind: 'check', label }); continue }
    // No live price: the value is the snapshot's, and says which close it is.
    all.push({ kind: 'check', label, value: field && asOfClose ? `${value} at ${asOfClose}` : value })
  }
  if (logic) all.push(logicItem(logic, row))
  if (rank) {
    // One number ranked by is named, and ticked with the row's own; several are the screen's weights, whoever wrote them.
    const only = rankedOn(rank), name = only && (plainColumnLabel(only) || defs[only]?.label), by = name || "the screen's weights"
    const label = rank.top_n ? `In the top ${rank.top_n} by ${by}` : `Ranked by ${by}`
    all.push(name && rank.top_n && !isMissing(row?.[only]) ? { kind: 'check', label, value: fmtValue(defs[only], row[only]) } : { kind: 'note', label })
  }
  const team = archiveNote(row)
  if (team) all.push(team)
  const notes = (facts || []).filter(f => f && f.label).map(f => ({ kind: 'note', label: f.label }))
  if (notes.length) {
    const shown = notes.slice(0, Math.min(MAX, Math.max(MAX - all.length, FACT_SLOTS)))
    const kept = all.slice(0, MAX - shown.length)
    return { items: [...kept, ...shown], more: all.length - kept.length, filters: counted, tested: kept.length }
  }
  return { items: all.slice(0, MAX), more: Math.max(0, all.length - MAX), filters: counted, tested: Math.min(all.length, MAX) }
}
