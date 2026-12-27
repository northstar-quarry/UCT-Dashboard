// app/src/components/chart/patternShapes/patternPrice.js: a price printed on a pattern drawing. Two decimals; under $5 a
// price that is not a whole cent keeps four figures (a coin's: 2.146, 0.3512, 0.000003612). Same rule as the server's
// `coin_patterns.figures`. Pure.
export function patternPrice(v) {
  const n = Number(v)
  if (!Number.isFinite(n)) return ''
  const cents = Math.round(n * 100)
  if (n >= 5 || n <= 0 || (cents >= 1 && Math.abs(n * 100 - cents) < 1e-6)) return n.toFixed(2)
  return n.toFixed(Math.min(14, 3 - Math.floor(Math.log10(n))))
}
