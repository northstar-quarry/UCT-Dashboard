// app/src/alerts2/samplePrices.js — localhost only: SAMPLE prices for alert symbols when there is no live feed, so the
// Alerts widget's "% away" and the quick alert can be tested. Never on a production build (import.meta.env.DEV), and
// only when this browser asks for them: localStorage 'uct.alerts2.samplePrices' = '1' (then reload). Every number it
// makes is labelled "sample". (Not a VITE_ build flag: a dev-only switch has no business in the production build args.)
function samplesAsked() {
  try { return localStorage.getItem('uct.alerts2.samplePrices') === '1' } catch { return false }
}
export const SAMPLE_PRICES = !!(import.meta.env?.DEV && samplesAsked())

function hash(s) {
  let h = 2166136261
  for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  return h >>> 0
}

/** A steady sample price for `sym`, a few percent from the middle of its alert levels (or null without a level). */
export function samplePriceFor(sym, levels) {
  const ok = (levels || []).map(Number).filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b)
  if (!ok.length) return null
  const mid = ok[Math.floor(ok.length / 2)]
  const h = hash(String(sym).toUpperCase())
  const pct = 0.004 + (h % 460) / 10000           // 0.4% … 5%
  const sign = (h >> 9) & 1 ? 1 : -1
  return Math.round(mid * (1 + sign * pct) * 100) / 100
}
