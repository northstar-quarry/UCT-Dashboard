// The member's own figures as columns of the "My positions" list: what they paid, how many they hold and what it made. Only that
// list has them. The figures are the Portfolio widget's (portfolioModel.js); a stock held more than once is one line here.
import { COLUMNS, totalOf } from './portfolioModel'

const OFFERED = {
  pct: 'What the position has made since you bought it, in percent', pnl: 'What the position has made since you bought it, in dollars',
  day: 'What the position made today, in dollars', avg: 'The average price you paid', qty: 'How many you hold', value: 'What the position is worth now',
  weight: 'How much of your accounts is in it', side: 'Long or short', stop: 'Where your stop is now', sdist: 'How far the price is from your stop',
  risk: 'What you would give back from here if your stop hits', r: 'What it has made, in multiples of your first risk', held: 'Days since you bought it', setup: 'The setup you gave it',
}
const MONEY = new Set(['usd', 'usd0', 'usdSigned', 'qty'])
export const GROUP = { key: 'positions', label: 'Your position' }
const keyOf = (c) => `pf_${c}`
const label = (c) => COLUMNS[c].label

/** For the column library: [{ key, label, group, desc }] */
export const POSITION_CATALOG = Object.entries(OFFERED).map(([c, desc]) => ({ key: keyOf(c), label: label(c), group: GROUP.key, desc }))

/** One figure over every position the member has in a stock; null when they do not add up to one. */
export function combined(c, rows) {
  const col = COLUMNS[c]
  if (rows.length === 1) return col.get(rows[0])
  if (c === 'pct' || col.total) return totalOf(c, rows)
  const oneWay = rows.every((r) => r.dir === rows[0].dir && r.kind === rows[0].kind)
  if (c === 'side') return oneWay ? rows[0].side : 'Mixed'
  if (c === 'qty') return oneWay ? rows.reduce((a, r) => a + r.qty, 0) : null
  if (c === 'avg') { const n = rows.reduce((a, r) => a + r.qty, 0); return oneWay && n ? rows.reduce((a, r) => a + r.qty * r.avg, 0) / n : null }
  const first = col.get(rows[0])
  return rows.every((r) => col.get(r) === first) ? first : null
}

/** The Watchlist's `scanColumns`: { [key]: { label, width, signed, text, shareHidden, cells: { [sym]: { v, t } } } }.
 *  `f`: how a figure is written (portfolioText.js `writer`); `shareUsd`: dollars may stand in a shared picture; `quiet`: a hidden dollar
 *  figure takes no color either, for a green or red dot tells a gain from a loss (the app's privacy mode). */
export function positionColumns(rows, f, shareUsd = false, quiet = false) {
  const bySym = new Map()
  for (const r of rows) bySym.set(r.sym, [...(bySym.get(r.sym) || []), r])
  return Object.fromEntries(Object.keys(OFFERED).map((c) => {
    const col = COLUMNS[c], money = MONEY.has(col.kind)
    const cells = Object.fromEntries([...bySym].map(([sym, list]) => { const v = combined(c, list); return [sym, { v: typeof v === 'number' ? v : null, t: f.write(col.kind, v) }] }))
    return [keyOf(c), { label: label(c), width: c === 'setup' ? 110 : Math.max(66, col.w), signed: !!col.tone && !(quiet && money), text: col.kind === 'text', shareHidden: (money && (f.hideUsd || !shareUsd)) || (f.hidePct && (col.kind === 'pct' || col.kind === 'pct1')), cells }]
  }))
}
