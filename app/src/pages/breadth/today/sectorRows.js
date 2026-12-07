/** The by-sector card's rows (owner 2026-12-06): formatting, change, bar width, tone and order. Pure. */

export const fmtValue = (v, kind) => {
  if (v == null || !Number.isFinite(Number(v))) return '—'
  if (kind === 'pct') return `${Number(v).toFixed(1)}%`
  if (kind === 'ratio') return Number(v).toFixed(2)
  if (kind === 'avg') return `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Number(v)).toFixed(2)}`
  if (kind === 'net') return `${v > 0 ? '+' : ''}${Number(v).toLocaleString()}`
  return Number(v).toLocaleString()
}
export const fmtDelta = (d, kind) => {
  if (d == null || !Number.isFinite(d)) return ''
  const n = kind === 'pct' ? Math.abs(d).toFixed(1) : kind === 'ratio' || kind === 'avg' ? Math.abs(d).toFixed(2)
    : Math.round(Math.abs(d)).toLocaleString()
  return `${d > 0 ? '+' : d < 0 ? '−' : ''}${n}`
}

/** Rows with their change, bar width (0–100) and tone, in the chosen order. Pure, for tests. */
export function sectorRows(rows, { kind, better = 'higher', sort = 'high' } = {}) {
  const list = (rows ?? []).filter(r => r && Number.isFinite(Number(r.value))).map(r => ({
    ...r, delta: r.open != null && Number.isFinite(Number(r.open)) ? Number(r.value) - Number(r.open) : null,
  }))
  const max = kind === 'pct' ? 100 : Math.max(1, ...list.map(r => Math.abs(Number(r.value))))
  const good = d => (better === 'lower' ? d < 0 : d > 0)
  const out = list.map(r => {
    const v = Number(r.value)
    // a % reads against half the sector; a count or net against zero: strong = the theme's up color
    const strong = kind === 'pct' ? v >= 50 : kind === 'ratio' ? v >= 1 : v >= 0
    return { ...r, width: Math.min(100, (Math.abs(v) / max) * 100),
      tone: (better === 'lower' ? !strong : strong) ? 'up' : 'down',
      deltaTone: r.delta == null || r.delta === 0 ? undefined : good(r.delta) ? 'up' : 'down' }
  })
  const by = {
    high: (a, b) => b.value - a.value, low: (a, b) => a.value - b.value,
    gain: (a, b) => (b.delta ?? -Infinity) - (a.delta ?? -Infinity), drop: (a, b) => (a.delta ?? Infinity) - (b.delta ?? Infinity),
    name: (a, b) => a.name.localeCompare(b.name),
  }
  return out.sort(by[sort] ?? by.high)
}

/** (owner 2026-12-06: 2-second ticks) the stored rows with each sector's newest value from the tip. */
export const withTip = (rows, ticked) => (ticked
  ? (rows ?? []).map(r => (Number.isFinite(ticked[r.name]) ? { ...r, value: ticked[r.name] } : r))
  : rows)
