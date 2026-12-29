// app/src/lib/indicatorAlertLabels.js — the words for a stored indicator alert, read off the served catalog
// (GET /api/indicator-alerts/catalog). One home, shared by the chart's indicator alert form
// (components/chart/IndicatorAlertPopover.jsx) and the Alerts widget's list (Alerts v2), so the two never name the
// same alert differently.

/** Every plot an entry offers. An entry with no `plots` is one plot of itself (the served shape is backward-compatible). */
export const plotsOf = (entry) =>
  entry?.plots?.length
    ? entry.plots
    : entry
      ? [{
          value: entry.indicator,
          label: entry.label,
          conditions: entry.conditions,
          default_threshold: entry.default_threshold,
        }]
      : []

/** address -> plot, from the catalog. A stored alert names a plot ADDRESS (`adx.plusDI`), not an entry id. */
export function plotsByAddress(catalog) {
  const m = new Map()
  for (const e of catalog || []) for (const p of plotsOf(e)) m.set(p.value, p)
  return m
}

/** "RSI (14) crosses above 70 · 1D": the indicator, its condition and level, and the timeframe. */
export function indicatorAlertText(a, byAddress) {
  const plot = byAddress?.get(a?.indicator)
  const ind = a?.instance_label || plot?.label || a?.indicator || 'Indicator'
  const cond = plot?.conditions?.find((c) => c.value === a?.condition)?.label || a?.condition || ''
  const thr = a?.threshold !== null && a?.threshold !== undefined && Number.isFinite(+a.threshold) ? ` ${+(+a.threshold).toFixed(4)}` : ''
  return `${ind} ${cond}${thr}${a?.tf ? ` · ${a.tf}` : ''}`.replace(/\s+/g, ' ').trim()
}
