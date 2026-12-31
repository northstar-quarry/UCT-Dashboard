// How the Portfolio widget writes its figures and months.
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
export const monthName = (m) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`
export const NO = '—'
export const n = (v, k = 2) => Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: k, maximumFractionDigits: k })

/** How figures are written. A dollar figure keeps its cents under $1,000. */
export function writer({ hideUsd = false, hidePct = false } = {}) {
  const known = (v, write) => (Number.isFinite(v) ? write(v) : NO)
  const sign = (v, plus) => (v < 0 ? '−' : plus && v > 0 ? '+' : '')
  const usd = (v, plus = false, k) => known(v, () => (hideUsd ? '•••••' : `${sign(v, plus)}$${n(v, k ?? (Math.abs(v) >= 1000 ? 0 : 2))}`))
  const pct = (v, plus = true, k = 2) => known(v, () => (hidePct ? '••••' : `${sign(v, plus)}${n(v, k)}%`))
  const price = (v) => known(v, () => n(v, Math.abs(v) < 1 ? 4 : 2))
  const qty = (v) => known(v, () => (hideUsd ? '••••' : v.toLocaleString('en-US', { maximumFractionDigits: 4 })))
  const kinds = {
    text: (v) => v || NO, usd: (v) => usd(v), usd0: (v) => usd(v, false, 0), usdSigned: (v) => usd(v, true, Math.abs(v) >= 10000 ? 0 : 2), pct: (v) => pct(v), pct1: (v) => pct(v, false, 1),
    move: (v) => known(v, () => `${sign(v, true)}${n(v)}%`), dist: (v) => known(v, () => `${sign(v)}${n(v, 1)}%`), price, qty,
    r: (v) => known(v, () => `${sign(v, true)}${n(v, 1)}R`), int: (v) => (v == null ? NO : String(Math.round(v))), days: (v) => (v == null ? NO : v ? `${v}d` : 'Today'),
  }
  return { usd, pct, price, qty, write: (kind, v) => kinds[kind](v), hidePct, hideUsd }
}
