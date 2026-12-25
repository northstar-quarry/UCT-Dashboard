// DROP, the pure half: the member's open stock positions times what those stocks have really done.
//   GET /api/research/what-if?symbols=…   { declines: [{ from, to, pct, ongoing }], symbols: { SYM: { state, beta, fit, moves } } }
// ⛔ The shares never leave the browser: the route is told only symbols; the dollars are worked out here.
// ⛔ A stock with no figure is left out AND NAMED, never counted as 0.
export const WHAT_IF_URL = '/api/research/what-if'
export const WHAT_IF_MAX = 40
export const MARKET_MOVES = Object.freeze([-5, -10, -20, 10])

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const fin = (v) => typeof v === 'number' && Number.isFinite(v)

/** Open stock positions as one row a stock: `{ sym, value }`, the value signed (a short is negative), biggest first.
 *  `priceOf(position)` is the Journal's own price rule. `unpriced`: held, with nothing to value it by. */
export function holdings(positions, priceOf) {
  const by = new Map()
  const unpriced = new Set()
  for (const p of Array.isArray(positions) ? positions : []) {
    if (!isObj(p) || p.closedAt || p.isOption || !p.symbol) continue
    const price = priceOf(p)
    const shares = Number(p.shares)
    if (!fin(price) || !fin(shares) || !shares) { unpriced.add(p.symbol); continue }
    const signed = Math.abs(shares) * price * (String(p.side || '').toLowerCase() === 'short' ? -1 : 1)
    by.set(p.symbol, (by.get(p.symbol) || 0) + signed)
  }
  const rows = [...by].map(([sym, value]) => ({ sym, value })).sort((a, b) => Math.abs(b.value) - Math.abs(a.value))
  return { rows, unpriced: [...unpriced] }
}

/** The symbols one read asks for (the biggest first), in alphabetical order so the same holdings are the same read. */
export const whatIfUrl = (rows) => {
  const syms = rows.slice(0, WHAT_IF_MAX).map((r) => r.sym).sort()
  return syms.length ? `${WHAT_IF_URL}?symbols=${syms.map(encodeURIComponent).join(',')}` : null
}

const total = (rows, of) => rows.reduce((s, r) => s + of(r), 0)
/** The money at work: longs and shorts both count, so a hedge does not hide the size. */
const gross = (rows) => total(rows, (r) => Math.abs(r.value))

/** Each stock in a market move of `pct` percent, by how far it has moved for each 1% of the market. */
export function scenario(rows, body, pct) {
  const all = rows.map((r) => {
    const got = body?.symbols?.[r.sym]
    const beta = got?.state === 'ok' && fin(got.beta) ? got.beta : null
    // a stock cannot lose more than all of it
    const move = beta === null ? null : Math.max(-100, beta * pct)
    return { ...r, beta, fit: beta === null ? null : got.fit, move, change: move === null ? null : (r.value * move) / 100 }
  })
  const counted = all.filter((r) => r.change !== null)
  return { rows: all, change: total(counted, (r) => r.change), worth: gross(counted), left: all.filter((r) => r.change === null).map((r) => r.sym) }
}

/** The same stocks, held at today's size through each past decline. `share`: how much of the money was trading then. */
export function pastDeclines(rows, body) {
  const worth = gross(rows)
  return (Array.isArray(body?.declines) ? body.declines : []).map((d, i) => {
    const counted = rows.map((r) => ({ ...r, move: body.symbols?.[r.sym]?.moves?.[i] })).filter((r) => fin(r.move))
      .map((r) => ({ ...r, change: (r.value * r.move) / 100 }))
    const then = gross(counted)
    const worst = counted.reduce((w, r) => (!w || r.change < w.change ? r : w), null)
    return {
      key: `${d.from} ${d.to}`, from: d.from, to: d.to, market: d.pct, ongoing: !!d.ongoing,
      counted: counted.length, share: worth ? then / worth : 0,
      change: counted.length ? total(counted, (r) => r.change) : null,
      pct: then ? (total(counted, (r) => r.change) / then) * 100 : null,
      worst: worst && worst.change < 0 ? { sym: worst.sym, move: worst.move } : null,
    }
  })
}
