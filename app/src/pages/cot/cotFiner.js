// app/src/pages/cot/cotFiner.js — the COT view's "Detailed" trader groups.
//
// The CFTC's Traders in Financial Futures (financial markets) and Disaggregated
// (commodities) reports split the legacy three groups into finer classes. The
// backend reads them on its own schedule (api/services/cot_finer.py) and serves one
// market through GET /api/cot/{sym}/breakdown:
//   { state: 'ok', report, report_name, classes: [{key, cftc, ...}],
//     rows: [{date, open_interest, classes: {key: {long, short, spread, ...} | null}}] }
// These helpers turn that answer into pane definitions and merge each class's NET
// (long − short) onto the legacy rows by report date, so the existing panes,
// readouts and tooltip work unchanged.
import { fmtNum } from './cotFormat'
import { SERIES_COLORS } from './cotPalette'
import { SERIES } from '../breadth/signature/sigFormat'

// Each class borrows the hue of the legacy group it was split out of (cotPalette.js:
// hedgers teal, funds violet, the crowd blue); the two classes with no legacy twin get
// their own. No gold / amber (UCT Signature).
export const FINER_COLORS = {
  dealer:            SERIES_COLORS.commercials,
  producer_merchant: SERIES_COLORS.commercials,
  asset_manager:     SERIES[3],
  swap_dealer:       SERIES[3],
  leveraged_funds:   SERIES_COLORS.largeSpecs,
  managed_money:     SERIES_COLORS.largeSpecs,
  other_reportable:  SERIES[5],
  nonreportable:     SERIES_COLORS.smallSpecs,
}

export const FINER_LABELS = {
  dealer:            'Dealers',
  producer_merchant: 'Producers and merchants',
  asset_manager:     'Asset managers',
  swap_dealer:       'Swap dealers',
  leveraged_funds:   'Leveraged funds',
  managed_money:     'Managed money',
  other_reportable:  'Other reportables',
  nonreportable:     'Non-reportables',
}

export const finerField = key => `fin_${key}`

/** One pane definition per class in the report's own order. */
export function finerPaneDefs(answer) {
  if (!answer || answer.state !== 'ok' || !Array.isArray(answer.classes)) return null
  return answer.classes.map(c => ({
    key: `fin_${c.key}`,
    label: FINER_LABELS[c.key] || c.cftc || c.key,
    field: finerField(c.key),
    color: FINER_COLORS[c.key] || SERIES[6],
  }))
}

/** Legacy rows with every class's net added as `fin_<key>` (null where the finer
 *  report has no week, or a side is missing). Returns new objects; input untouched. */
export function mergeFiner(rows, answer) {
  if (!Array.isArray(rows)) return rows
  const byDate = new Map()
  for (const r of answer?.rows || []) byDate.set(r.date, r.classes || {})
  const keys = (answer?.classes || []).map(c => c.key)
  return rows.map(row => {
    const cls = byDate.get(row.date)
    const out = { ...row }
    for (const k of keys) {
      const p = cls ? cls[k] : null
      out[finerField(k)] = p && p.long != null && p.short != null ? p.long - p.short : null
    }
    return out
  })
}

/** Tooltip rows in the Detailed view: the hovered class first, the rest, then OI and price. */
export function finerTooltipRows(row, hoveredKey, defs, price) {
  if (!row) return []
  const series = defs.map(d => ({ key: d.key, label: d.label, value: row[d.field] == null ? '—' : fmtNum(row[d.field]) }))
  series.push({ key: 'openInterest', label: 'Open Interest', value: fmtNum(row.open_interest) })
  if (price && price.close != null && Number.isFinite(price.close)) {
    series.push({ key: 'price', label: `Price (${price.ticker})`, value: price.close.toFixed(2) })
  }
  const head = series.filter(s => s.key === hoveredKey)
  const rest = series.filter(s => s.key !== hoveredKey)
  return [...head, ...rest].map(s => ({ ...s, hot: s.key === hoveredKey }))
}
