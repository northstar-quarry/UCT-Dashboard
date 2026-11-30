// app/src/components/chart/builder/inspect/tvCompare.js
//
// ⭐ H7 — COMPARE WITH TRADINGVIEW YOURSELF: the one comparison rule, as the browser applies it.
//
// EQUAL TO THE DISPLAYED PRECISION. The number of decimals TradingView displayed is the number of decimals in what
// the member pasted. UCT's value is rounded to that many decimals (`toFixed`: the exact stored value, half away from
// zero) and compared with the pasted number. Equal is agree; anything else is disagree. A paste that is not one plain
// number is never compared (a thousands comma, spaces and TradingView's minus sign are read; nothing else is).
//
// The server applies the SAME rule before it files a disagreement (`api/services/member_tv_reports.py::compare`);
// both are railed on one cases file (`tvCompareCases.json`). A disagreement is filed as a member-reported capture
// request, never a verdict.

export const MAX_DECIMALS = 10
const NUMBER = /^[+-]?(?:\d+(?:\.(\d*))?|\.(\d+))$/

/** `{value: number, decimals, text}` of what the member pasted, or null when it is not one plain number. */
export function readPasted(text) {
  if (typeof text !== 'string') return null
  const s = text.trim().replace(/−/g, '-').replace(/[,   ]/g, '')
  const m = NUMBER.exec(s)
  if (!m) return null
  const frac = m[1] !== undefined ? m[1] : (m[2] || '')
  if (frac.length > MAX_DECIMALS) return null
  const clean = s.endsWith('.') ? s.slice(0, -1) : s
  return { value: Number(clean), decimals: frac.length, text: clean }
}

/** The one rule: `{state: 'agree'|'disagree'|'unreadable'|'no-value', decimals?, uct?, tv?}`. */
export function compareWithTv(uctValue, pasted) {
  const read = readPasted(pasted)
  if (!read) return { state: 'unreadable' }
  const d = read.decimals
  if (typeof uctValue !== 'number' || !Number.isFinite(uctValue) || Math.abs(uctValue) >= 1e21) {
    return { state: 'no-value', decimals: d }
  }
  const ours = uctValue.toFixed(d)
  return { state: Number(ours) === read.value ? 'agree' : 'disagree', decimals: d, uct: ours, tv: read.text }
}

/** What the member reads for an answer, in plain words (no em dash). */
export function compareWords(answer) {
  if (!answer) return ''
  if (answer.state === 'unreadable') return 'Paste TradingView’s value as one number, for example 123.45.'
  if (answer.state === 'no-value') return 'UCT has no value on this bar to compare.'
  const places = answer.decimals === 1 ? '1 decimal' : `${answer.decimals} decimals`
  if (answer.state === 'agree') return `Agree: UCT reads ${answer.uct} at the ${places} TradingView shows.`
  return `Disagree: UCT reads ${answer.uct} at the ${places} TradingView shows, and TradingView shows ${answer.tv}.`
}
