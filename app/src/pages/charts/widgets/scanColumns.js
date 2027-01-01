// A scan's criteria become its columns (owner 11-28): the first time a member opens a scan,
// the list shows exactly what the scan screened for, so every row says why it is there.
//   • a criterion the watchlist column library already has (Market Cap, ADR %, RS Rank, EPS
//     Growth…) uses THAT column — the same live / re-based value as every watchlist;
//   • any other measured criterion becomes a scan column holding the value the scan read;
//   • a yes/no criterion ("EMA20 rising") and a field-vs-field one ("ADR 5-day below ADR %")
//     become a ✓ column: every stock on the list met it, so the cell is a quiet check.
// The member's own column edits win after the first open (per-scan column storage).
import { COLUMN_DEFS } from '../../screener/columnDefs'
import { CODE_LIST, answerSayer } from '../../screener/chipLabel'
import { formatCompact, formatNumber } from '../../../lib/presentation/presentationPrimitives'

/** Screener filter key → the watchlist column that already shows that value. */
export const LIBRARY_COLUMN_FOR = {
  market_cap: 'mcap', adr_pct: 'adr', rs_rank: 'rsrank', eps_growth: 'epsg', rev_growth: 'revg',
  dollar_vol_30d: 'avgdv', avg_volume_30d: 'avgvol', dist_52w_high_pct: 'h52', dist_52w_low_pct: 'l52',
  pct_vs_ema20: 'ema20d', pct_vs_sma50: 'sma50d', pct_vs_sma200: 'sma200d', ma_stack: 'mastack',
  rsi14: 'rsi', pe_ttm: 'pe', pe_fwd: 'pefwd', ps: 'ps', beta: 'beta', net_margin: 'netm', roe: 'roe',
  inst_pct: 'inst', rs_line_trend: 'rsline', vol_updown_ratio: 'udvol', chg_pct_ytd: 'ytd',
  chg_pct_1y: 'y1', chg_pct_6m: 'm6', chg_pct_3m: 'm3', sector: 'sector', industry: 'industry',
  price: 'price', chg_pct_1d: 'chg', rvol_live: 'rvol', accdis: 'accdis', gap_pct: 'gap', theme: 'theme',
}
// Filters that scope a scan rather than describe a stock: never a column.
const NOT_A_COLUMN = new Set(['security_type', 'scan', 'list', 'tickers'])
const BASE_ORDER = ['flag', 'sym', 'chg', 'price']

const fin = (v) => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null)
// (TERM-066) formatted through lib/presentation, rendering exactly what #3140's hand-rolled code did (the strings are
// pinned in scanColumns.format.test.js): `toFixed` rounding, ungrouped; the "$" written OUTSIDE the ladder so a negative
// amount still reads "$-2.5B"; a value that rounds to the next tier stays in its own ("$1000K", `promote: false`)
const fixed = (n, decimals) => formatNumber(n, { decimals, grouping: false })
const MONEY_TIERS = Object.freeze([
  Object.freeze({ at: 1e12, suffix: 'T', decimals: 1 }),
  Object.freeze({ at: 1e9, suffix: 'B', decimals: 1 }),
  Object.freeze({ at: 1e6, suffix: 'M', decimals: 1 }),
  Object.freeze({ at: 1e3, suffix: 'K', decimals: 0 }),
])
const fmtGeneric = (unit) => (v) => {
  const n = fin(v)
  if (n == null) return v == null || v === '' ? '—' : String(v)
  if (unit === '%') return `${fixed(n, Math.abs(n) >= 100 ? 0 : 1)}%`
  if (unit === '$') return `$${Math.abs(n) >= 1e3 ? formatCompact(n, { tiers: MONEY_TIERS, promote: false }) : fixed(n, 2)}`
  return Number.isInteger(n) ? String(n) : fixed(n, 2)
}

/** As wide as its heading (about 5.8px a letter, and room for the bold type and the arrow of a sorted column); past
 *  132px the heading ends in "…" and says the rest on hover. */
const wideFor = (heading, least) => Math.min(132, Math.max(least, Math.round(String(heading).length * 5.8) + 23))

/** A criterion's own column: the value the scan read, as the screener's column of it writes it. */
const ownColumn = (f, m) => {
  const column = m.column || f.key
  const def = COLUMN_DEFS[column]
  const label = m.label || f.key
  const fmt = def?.fmt || fmtGeneric(m.unit)
  const set = m.type === 'enum'
  const short = def?.label || label
  const many = set && (m.presets || []).some((p) => p?.op === 'contains') // several answers in one cell
  return {
    key: `sc:${f.key}`,
    filterKey: f.key,
    column,
    scan: {
      label, short, text: set, width: many ? 150 : wideFor(short, set ? 110 : 80),
      signed: m.unit === '%' && /chg|growth|change|dist|pct_vs/.test(f.key),
      fmt: set ? answerSayer(m, fmt, [f.value, ...(Array.isArray(f.values) ? f.values : [])]) : fmt,
    },
  }
}

/** The scan's criteria, one entry each: what column shows it. `metaByKey` = the screener
 *  registry by key (labels, types, units, columns). */
export function criteriaColumns(spec, metaByKey = {}) {
  const out = []
  const seen = new Set()
  const add = (c) => { if (!seen.has(c.key)) { seen.add(c.key); out.push(c) } }
  const filters = Array.isArray(spec?.filters) ? spec.filters : []
  const rankKeys = (spec?.rank?.criteria || []).map((c) => c?.key).filter(Boolean)
  for (const f of [...filters, ...rankKeys.map((key) => ({ key, op: 'rank' }))]) {
    if (!f?.key || NOT_A_COLUMN.has(f.key)) continue
    const m = metaByKey[f.key] || {}
    const label = m.label || f.key
    if (/_col$/.test(f.op || '')) {
      const other = metaByKey[f.other]?.label || f.other
      const word = { gt_col: 'above', gte_col: 'at least', lt_col: 'below', lte_col: 'at most' }[f.op] || 'vs'
      add({ key: `sc:${f.key}:${f.op}:${f.other}`, scan: { label: `${label} ${word} ${other}`, short: label, check: true, width: wideFor(label, 92) } })
      continue
    }
    const lib = LIBRARY_COLUMN_FOR[f.key]
    if (lib) { add({ key: lib, filterKey: f.key }); continue }
    if (m.type === 'bool') { add({ key: `sc:${f.key}`, scan: { label, short: label, check: true, width: wideFor(label, 78) } }); continue }
    add(ownColumn(f, m))
  }
  return out
}

/** The screener columns a scan run must return so its scan columns have values. */
export const columnsToFetch = (crit) => [...new Set(crit.filter((c) => c.column).map((c) => c.column))]

/** `scanColumns` for the watchlist table: each scan column with its per-ticker cells. */
export function scanColumnsFor(crit, rows = []) {
  const out = {}
  for (const c of crit) {
    if (!c.scan) continue
    const cells = {}
    for (const r of rows) {
      const sym = String(r?.ticker || '').toUpperCase()
      if (!sym) continue
      if (c.scan.check) { cells[sym] = true; continue }
      const raw = r[c.column]
      if (raw == null || raw === '') continue
      const t = String(c.scan.fmt(raw) ?? '—')
      cells[sym] = { v: c.scan.text ? null : fin(raw), t, ...(c.scan.text && CODE_LIST.test(raw) ? { title: t } : {}) } // the whole list on hover
    }
    const rest = { ...c.scan }
    delete rest.fmt
    out[c.key] = { ...rest, cells }
  }
  return out
}

/** First-open columns + sort: the base columns, then every criterion in the scan's order. The
 *  scan's own sort (or its ranking) leads when it is one of those columns; else % change. */
export function defaultColsFor(spec, crit) {
  const order = [...BASE_ORDER]
  for (const c of crit) if (!order.includes(c.key)) order.push(c.key)
  const byFilter = Object.fromEntries(crit.filter((c) => c.filterKey).map((c) => [c.filterKey, c.key]))
  const rankKey = spec?.rank?.criteria?.[0]?.key
  const sortFilter = spec?.sort?.key || rankKey
  const sortCol = sortFilter ? (byFilter[sortFilter] || LIBRARY_COLUMN_FOR[sortFilter]) : null
  const sort = sortCol && order.includes(sortCol)
    ? { key: sortCol, dir: spec?.sort?.dir === 'asc' ? 'asc' : 'desc' }
    : { key: 'chg', dir: 'desc' }
  return { order, sort }
}

/** A stable string for a spec (key order normalised) — the SWR key and the column-storage id. */
export function specKey(spec) {
  const norm = (v) => (Array.isArray(v) ? v.map(norm)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, norm(v[k])])) : v)
  return JSON.stringify(norm({ filters: spec?.filters || [], rank: spec?.rank || null, logic: spec?.logic || null }))
}


// ── a past day (owner 11-28: "what did this scan show on Nov 28, 2024?") ──
// Every value in the table must be THAT day's, so no criterion borrows a live watchlist column (those
// show today's numbers): each one is a scan column read from the rebuilt row. Around them: the day's
// close and change, then what happened next. ⛔ Measured from the ENTRY, the next session's close (the day's
// rows are published the next morning, asof_scan.entry_session), never from the screened close: the move
// from the screened close to the entry, then the week / month / quarter / half-year after the entry, and
// the move since the entry to the newest close.
const signedPct = (v) => (v == null ? '—' : `${v >= 0 ? '+' : ''}${fixed(Number(v), 1)}%`)
const HISTORY_LEAD = [
  { key: 'h:close', column: 'close_then', scan: { label: 'Close that day', short: 'Close', width: 76, fmt: (v) => (v == null ? '—' : fixed(Number(v), 2)) } },
  { key: 'h:chg', column: 'chg_pct_1d', scan: { label: '% Chg that day', short: 'Day %', width: 70, signed: true, fmt: signedPct } },
]
const HISTORY_TAIL = [
  { key: 'h:entry', column: 'entry_move_pct', scan: { label: 'Screened close to entry (next session close)', short: 'To entry', width: 74, signed: true, fmt: signedPct } },
  { key: 'h:fwd1w', column: 'fwd_1w', scan: { label: '1 week after entry', short: '+1W', width: 66, signed: true, fmt: signedPct } },
  { key: 'h:fwd1m', column: 'fwd_1m', scan: { label: '1 month after entry', short: '+1M', width: 66, signed: true, fmt: signedPct } },
  { key: 'h:fwd3m', column: 'fwd_3m', scan: { label: '3 months after entry', short: '+3M', width: 70, signed: true, fmt: signedPct } },
  { key: 'h:fwd6m', column: 'fwd_6m', scan: { label: '6 months after entry', short: '+6M', width: 70, signed: true, fmt: signedPct } },
  { key: 'h:since', column: 'since_pct', scan: { label: 'Since entry', short: 'Since', width: 74, signed: true, fmt: signedPct } },
]

/** The columns of a scan shown on a past day: lead · every criterion (that day's value) · what came next. */
export function historyCriteriaColumns(spec, metaByKey = {}) {
  const crit = criteriaColumns(spec, metaByKey)
    // a criterion that had a live watchlist column: read that day's value from the rebuilt row instead
    .map((c) => (c.scan ? c : ownColumn({ key: c.filterKey }, metaByKey[c.filterKey] || {})))
    .filter((c) => c.column !== 'price' && c.column !== 'chg_pct_1d')
  return [...HISTORY_LEAD, ...crit, ...HISTORY_TAIL]
}

/** First-open columns on a past day: Symbol, the lead, the criteria, what came next; the scan's sort leads. */
export function historyDefaultCols(spec, crit) {
  const order = ['flag', 'sym', ...crit.map((c) => c.key)]
  const byFilter = Object.fromEntries(crit.filter((c) => c.filterKey).map((c) => [c.filterKey, c.key]))
  const sortCol = spec?.sort?.key ? byFilter[spec.sort.key] : null
  return { order, sort: sortCol ? { key: sortCol, dir: spec.sort.dir === 'asc' ? 'asc' : 'desc' } : null }
}
