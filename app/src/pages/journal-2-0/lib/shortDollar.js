// A signed dollar figure for a space too narrow for the whole one (a phone's calendar day is about 46 px wide):
// "+$5.2K", never a figure cut off at both ends. What it is drawn on says the full figure to a screen reader.
export function shortDollar(value) {
  const v = Number(value) || 0
  const n = Math.abs(v)
  const sign = v > 0 ? '+' : v < 0 ? '−' : ''
  if (n < 999.5) return `${sign}$${Math.round(n)}`
  const inM = n >= 999500
  const k = n / (inM ? 1000000 : 1000)
  return `${sign}$${k < 99.95 ? String(Number(k.toFixed(1))) : Math.round(k)}${inM ? 'M' : 'K'}`
}
