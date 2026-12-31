// app/src/pages/charts/share/tfWords.js
const WORDS = { D: 'Daily', W: 'Weekly', M: 'Monthly' }

/** A chart's timeframe as a picture's title says it: 'D' → "Daily", '5' → "5 min", '60' → "1 hour". */
export function tfWords(tf) {
  const k = String(tf ?? '').toUpperCase()
  if (WORDS[k]) return WORDS[k]
  const n = Number(k)
  if (!Number.isFinite(n) || n <= 0) return String(tf ?? '')
  return n % 60 === 0 ? `${n / 60} hour${n === 60 ? '' : 's'}` : `${n} min`
}
