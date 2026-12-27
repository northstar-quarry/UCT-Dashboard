// TABLE: build your own table, the pure half (no React).
//
// ⭐ A TABLE IS A SAVED SCREEN. The Screener already keeps what a table needs (which stocks, which columns, in which order,
// sorted how) and runs it on the server, so a table is stored through the same door and opens on the Screener page too: a
// number can never differ between the two. Two extra keys ride in the spec, which the Screener ignores:
//   terminal_table: true          made in the Terminal (listed first in the panel's picker)
//   indicators: ['ind:…', …]      the formula columns
// Anything else a saved screen carries (`rank`, `logic`) is kept and sent as it is: dropping it would show a broader list.
//
// ⭐ WHICH STOCKS IS A FILTER. A watchlist, sector, industry, theme and the UCT universe are all filters the server already
// resolves (`list`, `sector`, `industry`, `theme`, `universe`), and typed tickers are the reserved `tickers` filter. The
// panel shows that one filter as "Stocks" and every other one as a filter chip.
import { isIndicatorColumnKey } from '../../watchlist/indicatorColumns'

export const TABLE_CODE = 'TABLE'
/** The filters the "Stocks" picker owns: exactly one of them, or none (every stock). */
export const SCOPE_KEYS = Object.freeze(['tickers', 'list', 'sector', 'industry', 'theme', 'universe'])
export const SCOPE_GROUPS = Object.freeze([['list', 'My lists'], ['sector', 'Sectors'], ['theme', 'Themes'], ['industry', 'Industries']])
/** Rows are asked for in steps, up to the server's largest page. */
export const ROW_STEP = 100
export const ROW_MAX = 500
export const TICKERS_MAX = 500
export const NAME_MAX = 60
/** Formula cells are computed for at most this many stocks (`indicator_columns.MAX_SYMBOLS`). */
export const FORMULA_ROWS_MAX = 400
export const DEFAULT_COLUMNS = Object.freeze(['ticker', 'company', 'price', 'chg_pct_1d', 'chg_pct_1m', 'rs_rank', 'vol_ratio', 'dist_52w_high_pct', 'market_cap'])

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const text = (v) => (typeof v === 'string' ? v.trim() : '')

/** A new table: the liquid UCT universe, strongest first. */
export function newTable() {
  return { filters: [{ key: 'universe', op: 'eq', value: 'uct' }], sort: { key: 'rs_rank', dir: 'desc' }, columns: [...DEFAULT_COLUMNS], indicators: [], rest: {} }
}

const cleanSort = (s) => (isObj(s) && text(s.key) ? { ...s, key: text(s.key), dir: s.dir === 'asc' ? 'asc' : 'desc' } : null)
const uniq = (list) => [...new Set(list)]

/** A saved screen's filters come as a list or as a map (both are stored today); a table keeps the list. */
function filterList(f) {
  if (Array.isArray(f)) return f.filter((x) => isObj(x) && text(x.key))
  if (isObj(f)) return Object.entries(f).filter(([, v]) => isObj(v)).map(([key, v]) => ({ ...v, key }))
  return []
}

/** A stored spec -> the table the panel edits. `viewColumns(key)` gives a view's own columns for a screen saved without any. */
export function tableOf(spec, viewColumns = () => null) {
  if (!isObj(spec)) return newTable()
  const { filters, sort, columns, indicators, terminal_table: _t, page: _p, page_size: _s, ...rest } = spec
  const cols = (Array.isArray(columns) && columns.length ? columns : viewColumns(text(spec.view) || 'overview') || DEFAULT_COLUMNS)
    .filter((c) => typeof c === 'string' && c && !isIndicatorColumnKey(c))
  return {
    filters: filterList(filters),
    sort: cleanSort(sort),
    columns: uniq(['ticker', ...cols]),
    indicators: uniq((Array.isArray(indicators) ? indicators : []).filter(isIndicatorColumnKey)).slice(0, 8),
    rest,
  }
}

/** The table -> the spec that is saved. */
export function specOf(table) {
  return {
    ...table.rest, filters: table.filters, ...(table.sort ? { sort: table.sort } : {}), columns: table.columns,
    ...(table.indicators.length ? { indicators: table.indicators } : {}), terminal_table: true,
  }
}

/** The table -> the body the scan route takes. A formula sort is done here on the rows, so the server gets its own order. */
export function scanBodyOf(table, limit = ROW_STEP) {
  const { rank, logic, view } = table.rest || {}
  const sort = table.sort && !isIndicatorColumnKey(table.sort.key) ? table.sort : null
  // A share class is stored with a dash or a dot depending on the source, so a typed one is asked for in both.
  const filters = table.filters.map((f) => (f.key === 'tickers' && Array.isArray(f.values)
    ? { ...f, values: uniq(f.values.flatMap((t) => [t, t.replace('-', '.')])).slice(0, TICKERS_MAX) } : f))
  return {
    filters, ...(sort ? { sort } : {}), ...(text(view) ? { view } : {}), ...(isObj(rank) ? { rank } : {}),
    ...(isObj(logic) ? { logic } : {}), columns: table.columns, page: 1, page_size: Math.min(ROW_MAX, Math.max(1, limit)),
  }
}

export const sameTable = (a, b) => JSON.stringify(specOf(a)) === JSON.stringify(specOf(b))

/** "nvda, amd  $brk.b" -> { tickers: ['NVDA','AMD','BRK-B'], bad: [] }; anything that is no ticker is named, never dropped. */
export function parseTickers(raw) {
  const tickers = []
  const bad = []
  for (const w of String(raw || '').split(/[\s,;]+/).filter(Boolean)) {
    const s = w.replace(/^\$/, '').toUpperCase().replace(/[./]/g, '-')
    if (/^[A-Z][A-Z0-9-]{0,9}$/.test(s)) { if (!tickers.includes(s)) tickers.push(s) } else bad.push(w)
  }
  return { tickers: tickers.slice(0, TICKERS_MAX), bad, over: Math.max(0, tickers.length - TICKERS_MAX) }
}

const operand = (p) => ({ op: p.op, ...(p.value !== undefined ? { value: p.value } : {}), ...(p.min !== undefined ? { min: p.min } : {}), ...(p.max !== undefined ? { max: p.max } : {}) })
const sameOperand = (a, b) => JSON.stringify(operand(a)) === JSON.stringify(operand(b))

/** The "Stocks" choices the server offers this member: [{ group, items: [{ id, label, filter }] }]. */
export function scopeGroups(meta) {
  const out = []
  for (const [key, group] of SCOPE_GROUPS) {
    const def = (meta?.filters || []).find((f) => f?.key === key)
    const items = (def?.presets || []).filter((p) => isObj(p) && p.value != null && text(p.label))
      .map((p, i) => ({ id: `${key}:${i}`, label: p.label, filter: { key, ...operand(p) } }))
    if (items.length) out.push({ group, items })
  }
  return out
}

/** What the picker shows for a table: { id, tickers }. `other` when the scope is not one of the choices (kept as it is). */
export function scopeOf(table, groups = []) {
  const f = table.filters.find((x) => SCOPE_KEYS.includes(x.key))
  if (!f) return { id: 'all', filter: null }
  if (f.key === 'tickers') return { id: 'typed', filter: f }
  if (f.key === 'universe') return { id: f.value === 'uct' ? 'uct' : 'other', filter: f }
  for (const g of groups) for (const it of g.items) if (it.filter.key === f.key && sameOperand(it.filter, f)) return { id: it.id, filter: f }
  return { id: 'other', filter: f }
}

/** The table with its stocks replaced; every other filter stays. */
export function withScope(table, filter) {
  const others = table.filters.filter((f) => !SCOPE_KEYS.includes(f.key))
  return { ...table, filters: filter ? [filter, ...others] : others }
}

/** The filters shown as chips: all but the one the "Stocks" picker owns. */
export function chipFilters(table) {
  const scope = table.filters.find((x) => SCOPE_KEYS.includes(x.key))
  return table.filters.filter((f) => f !== scope)
}

/** Set, replace or (null) remove one filter. */
export function withFilter(table, key, value) {
  const i = table.filters.findIndex((f) => f.key === key)
  if (value == null) return { ...table, filters: table.filters.filter((f) => f.key !== key) }
  const next = { ...value, key }
  return { ...table, filters: i < 0 ? [...table.filters, next] : table.filters.map((f, k) => (k === i ? next : f)) }
}

/** Columns changed: the ticker always leads, and a sort on a column that left goes back to the server's own order. */
export function withColumns(table, columns) {
  return { ...table, columns: uniq(['ticker', ...columns]) }
}

/** The filters a member may add: those the server offers, not already on the table, by name. */
export function addableFilters(meta, table) {
  const used = new Set(table.filters.map((f) => f.key))
  return (meta?.filters || [])
    .filter((f) => f?.key && text(f.label) && !used.has(f.key) && !SCOPE_KEYS.includes(f.key))
    .sort((a, b) => a.label.localeCompare(b.label))
}

/** A formula column's raw value for one stock, for sorting: a number, a yes/no as 1/0, or null. */
export function formulaValue(columns, key, sym) {
  const cell = columns?.[key]?.cells?.[sym]
  if (cell?.state === 'value') return typeof cell.value === 'number' && Number.isFinite(cell.value) ? cell.value : null
  if (cell?.state === 'signal') return cell.fired ? 1 : 0
  return null
}

/** The rows in display order: the server's, or by a formula column among the rows loaded (blanks last either way). */
export function orderRows(rows, sort, columns) {
  if (!sort || !isIndicatorColumnKey(sort.key)) return rows
  const v = new Map(rows.map((r) => [r.ticker, formulaValue(columns, sort.key, r.ticker)]))
  const d = sort.dir === 'asc' ? 1 : -1
  return rows.map((r, i) => [r, i]).sort(([a, i], [b, j]) => {
    const x = v.get(a.ticker), y = v.get(b.ticker)
    if (x == null || y == null) return x == null && y == null ? i - j : x == null ? 1 : -1
    return x === y ? i - j : (x - y) * d
  }).map(([r]) => r)
}

/** Typed tickers the answer does not hold, when nothing but the typed list decides who is in it. */
export function missingTickers(table, rows, total) {
  const f = table.filters.find((x) => x.key === 'tickers')
  if (!f || table.filters.length > 1 || table.rest?.logic || table.rest?.rank || total > rows.length) return []
  const have = new Set(rows.map((r) => String(r.ticker).replace('.', '-')))
  return (Array.isArray(f.values) ? f.values : []).filter((t) => !have.has(t))
}

/** The member's saved tables and screens for the picker: [{ group, items: [{ id, name }] }]. */
export function savedGroups(saved) {
  const rows = (Array.isArray(saved) ? saved : []).filter((s) => s?.id != null)
  const of = (keep) => rows.filter(keep).map((s) => ({ id: Number(s.id), name: text(s.name) || 'Untitled' })).sort((a, b) => a.name.localeCompare(b.name))
  return [['My tables', of((s) => s.spec?.terminal_table === true)], ['My screens', of((s) => s.spec?.terminal_table !== true)]]
    .filter(([, items]) => items.length).map(([group, items]) => ({ group, items }))
}

/** `TABLE 12` / `TABLE #12` -> 12. */
export function parseTableId(tok) {
  const m = /^#?(\d{1,9})$/.exec(String(tok ?? '').trim())
  return m && Number(m[1]) > 0 ? Number(m[1]) : null
}

// ── unsaved work ─────────────────────────────────────────────────────────────
// A board panel can keep 1 KB, less than a table, so edits not saved yet are kept in this browser, one draft per table.
const draftKey = (id) => `uct.terminal.table.draft.${id || 'new'}`
export function readDraft(id, storage = globalThis.localStorage) {
  try { const v = JSON.parse(storage.getItem(draftKey(id)) || 'null'); return isObj(v) ? tableOf(v) : null } catch { return null }
}
export function writeDraft(id, table, storage = globalThis.localStorage) {
  try { if (table) storage.setItem(draftKey(id), JSON.stringify(specOf(table))); else storage.removeItem(draftKey(id)) } catch { /* kept for the visit only */ }
}

// A table handed over by UCT Agent (agent/tableSlot.js) is the new unsaved one; the one the member was making is set aside, not lost.
const ASIDE = 'aside'
const HANDED = 'handed'
export const handedDraft = (storage) => readDraft(ASIDE, storage)
export function takeHanded(table, storage) {
  const was = readDraft(null, storage)
  const last = readDraft(HANDED, storage)
  // a second screen over an untouched first one: what is aside is still the member's own work, so it stays
  if (was && !(last && sameTable(was, last))) writeDraft(ASIDE, was, storage)
  writeDraft(HANDED, table, storage)
  writeDraft(null, table, storage)
}
export function putBackDraft(storage) {
  writeDraft(null, readDraft(ASIDE, storage), storage)
  writeDraft(ASIDE, null, storage)
  writeDraft(HANDED, null, storage)
}
/** A working screen (specUrl.decodeSpec) as a table: its stocks and its order, on the usual columns plus the ones it filters or sorts on. */
export function tableOfScreen(screen, isColumn = () => false) {
  if (!isObj(screen)) return null
  const { filters, sort, rank, logic, columns } = screen
  const t = tableOf({ filters, sort, ...(isObj(rank) ? { rank } : {}), ...(isObj(logic) ? { logic } : {}), ...(Array.isArray(columns) ? { columns } : {}) })
  return withColumns(t, [...t.columns, ...t.filters.map((f) => f.key), t.sort?.key].filter((k) => k && (t.columns.includes(k) || isColumn(k))))
}

// ── alert on a table ── (the server's standing screen alerts: which stocks joined or left, once overnight)
/** What decides WHICH stocks a table holds: its filters, grouped rules and ranking. Columns and sorting never change that. */
export function alertSpecOf(table) {
  const { filters, sort, rank, logic } = scanBodyOf(table)
  return { filters, ...(logic ? { logic } : {}), ...(rank ? { rank, ...(sort ? { sort } : {}) } : {}) }
}
/** A table that only names its stocks can never gain or lose one, so an alert on it would never speak. */
export const canAlert = (table) => chipFilters(table).length > 0 || isObj(table.rest?.logic) || isObj(table.rest?.rank)
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v)
/** The newest alert made for saved table `id`: { alert, stale } (stale: it still watches an earlier version), or null. */
export function alertFor(alerts, id, table) {
  const mine = (Array.isArray(alerts) ? alerts : []).filter((a) => a && Number(a.saved_screen_id) === Number(id))
  const alert = [...mine].reverse().find((a) => !a.suspended) || mine[mine.length - 1] || null
  return alert ? { alert, stale: JSON.stringify(sorted(alert.spec)) !== JSON.stringify(sorted(alertSpecOf(table))) } : null
}
/** Grouped rules set or (null) taken off. */
export function withLogic(table, logic) {
  const { logic: _was, ...rest } = table.rest || {}
  return { ...table, rest: isObj(logic) ? { ...rest, logic } : rest }
}
