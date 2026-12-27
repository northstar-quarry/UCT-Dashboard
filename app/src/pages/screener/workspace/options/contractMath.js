// What buying one contract costs and what it is worth at expiry. For the Contract widget (ContractCard.jsx).
// ⛔ Reading only: nothing here sizes, places or suggests a trade.
const SHARES = 100
const ok = n => typeof n === 'number' && Number.isFinite(n)

/** { call, strike, pay (a share), cost, even, move (% the stock must go), most (gained; null: no limit), expected (one
 *  standard deviation by expiry, in dollars) }, or null when the row has no price to buy at. */
export function buyer(r) {
  if (!r || !ok(r.strike) || !ok(r.ask) || r.ask <= 0 || !['call', 'put'].includes(r.type)) return null
  const call = r.type === 'call', even = call ? r.strike + r.ask : r.strike - r.ask, price = ok(r.underlying_price) && r.underlying_price > 0 ? r.underlying_price : null
  return {
    call, strike: r.strike, pay: r.ask, cost: r.ask * SHARES, even, price,
    move: price ? (even / price - 1) * 100 : null,
    most: call ? null : Math.max(0, even) * SHARES,
    expected: price && ok(r.iv) && r.iv > 0 && r.dte > 0 ? price * r.iv * Math.sqrt(r.dte / 365) : null,
  }
}
/** What the buyer of one contract has made or lost at expiry, with the stock at `at`. */
export const resultAt = (b, at) => (Math.max(0, b.call ? at - b.strike : b.strike - at) - b.pay) * SHARES

/** The stock prices where the result bends, from `lo` to `hi`, for a picture that goes no higher than `top`: { line, area }. The
 *  line of a gain that goes on beyond it ends where it leaves the picture: drawn level from there it would read as a limit. */
export function bends(b, lo, hi, top) {
  const edge = b.call ? b.even + top / SHARES : b.even - top / SHARES
  const area = [...new Set([lo, b.strike, b.even, edge, hi].filter(v => v >= lo && v <= hi))].sort((p, q) => p - q)
  return { area, line: area.filter(v => (b.call ? v <= edge : v >= edge)) }
}

/** The stock prices the picture runs over: the price, strike and breakeven with room on both sides, and the expected move. */
export function span(b) {
  const marks = [b.strike, b.even, b.price].filter(ok), lo = Math.min(...marks), hi = Math.max(...marks)
  const mid = b.price ?? b.strike, room = Math.max((hi - lo) * 0.45, mid * 0.04, (b.expected || 0) * 0.25)
  return [Math.max(0, Math.min(lo, mid - (b.expected || 0)) - room), Math.max(hi, mid + (b.expected || 0)) + room]
}
