// app/src/components/chart/tickerPrices.js
//
// ⭐ (2026-12-30) A PRICE PLACED ON THE CHART BELONGS TO THE TICKER IT WAS PLACED ON.
// A JavaScript program's `price` setting (`pick: 'price'`) is an entry, a stop, a level: 714.16 on SPY says nothing on NVDA.
// It was one value for every symbol, so changing the ticker drew SPY's plan across NVDA.
//
//   STORED      the copy's `prices: { SPY: { entry: 714.16 }, NVDA: { … } }`. Its `inputs` hold no placed price.
//   ON A CHART  `pricesOn(cs, sym)`: this ticker's prices laid into `inputs`, so the engine, the legend, the settings form, the
//               grips, an alert and the assistant all read a plain setting and none of them knows about tickers.
//   WRITTEN     `setInstanceInput` as any setting; it notes that the setting is a price (`withPriceKey`).
//   SAVED       `storedPrices(next, sym)` at each door that persists: the prices go back under the ticker.
//
// ⛔ A copy read for a ticker says which (`pricesFor`), so its prices can only go back to THAT ticker, whatever the chart shows
// by then. ⛔ Neither read nor save writes anything; both return their argument BY IDENTITY when there is nothing to do.
// A price written where there is no ticker (a page of many charts) stays in `inputs`: it stands on every ticker without its own.
// A pasted Pine script's picks stay one value per copy, as on TradingView: they are what the script waits for before it runs.
//
// Leaf module: no imports.

/** Tickers one copy remembers; the least recently changed goes first. */
export const TICKERS_KEPT = 200

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const tickerOf = (sym) => String(sym || '').trim().toUpperCase()

/** The settings of `def` that hold a placed price: a JavaScript program's only. */
export function priceKeysOf(def) {
  if (!def || !def.compute || def.compute.kind !== 'script' || !Array.isArray(def.inputs)) return []
  return def.inputs.filter((s) => s && typeof s.key === 'string' && s.pick === 'price').map((s) => s.key)
}

const storedOf = new WeakMap()   // a copy (or list) read for a ticker → the stored one it was read from
const shownOf = new WeakMap()    // a stored copy (or settings) → the last ticker it was read for, so a redraw compares equal

function readFor(inst, ticker) {
  if (!isObj(inst) || !isObj(inst.prices)) return inst
  const seen = shownOf.get(inst)
  if (seen && seen.ticker === ticker) return seen.view
  const own = isObj(inst.prices[ticker]) ? inst.prices[ticker] : {}
  const view = { ...inst, inputs: { ...(inst.inputs || {}), ...own }, pricesFor: { sym: ticker, keys: Object.keys(own) } }
  storedOf.set(view, inst)
  shownOf.set(inst, { ticker, view })
  return view
}

/** The settings a chart of `sym` reads and edits. */
export function pricesOn(cs, sym) {
  const ticker = tickerOf(sym)
  if (!ticker || !cs || !Array.isArray(cs.indicatorInstances) || !cs.indicatorInstances.some((i) => i && (i.prices || i.pricesFor))) return cs
  const seen = shownOf.get(cs)
  if (seen && seen.ticker === ticker) return seen.view
  const from = storedPrices(cs)
  const list = from.indicatorInstances.map((i) => readFor(i, ticker))
  storedOf.set(list, from.indicatorInstances)
  const view = { ...from, indicatorInstances: list }
  shownOf.set(cs, { ticker, view })
  return view
}

/** `inst` after its setting `key` was written: noted when it is a placed price. Every price of the program is noted with it, so a
 *  plan placed before prices had tickers goes to this ticker whole, not its entry alone. */
export function withPriceKey(inst, def, key) {
  const prices = priceKeysOf(def)
  if (!prices.includes(key)) return inst
  const { sym = null, keys = [] } = inst.pricesFor || {}
  return { ...inst, pricesFor: { sym, keys: [...new Set([...keys, ...prices])] } }
}

function store(inst, ticker) {
  if (!isObj(inst) || !isObj(inst.pricesFor)) return inst
  if (storedOf.has(inst)) return storedOf.get(inst)
  const { pricesFor: { sym, keys }, prices, ...rest } = inst
  const held = isObj(prices) ? prices : {}
  const at = sym || ticker
  if (!at) return { ...rest, ...(prices ? { prices } : {}) }
  const inputs = { ...(inst.inputs || {}) }
  const mine = sym ? {} : { ...held[at] }
  for (const k of keys) {
    if (typeof inputs[k] === 'number') mine[k] = inputs[k]
    delete inputs[k]
  }
  const { [at]: was, ...others } = held
  // the ticker that changed goes last; one that did not keeps its place
  const next = JSON.stringify(was || {}) === JSON.stringify(mine) ? held : { ...others, ...(Object.keys(mine).length ? { [at]: mine } : {}) }
  const kept = Object.entries(next).slice(-TICKERS_KEPT)
  return { ...rest, inputs, ...(kept.length ? { prices: Object.fromEntries(kept) } : {}) }
}

/** `next` as it is saved: every placed price under its ticker. `sym` files a price written on a copy that had none yet. */
export function storedPrices(next, sym = null) {
  if (!next || !Array.isArray(next.indicatorInstances)) return next
  const list = next.indicatorInstances
  if (storedOf.has(list)) return { ...next, indicatorInstances: storedOf.get(list) }
  const out = list.map((i) => store(i, tickerOf(sym)))
  return out.every((i, n) => i === list[n]) ? next : { ...next, indicatorInstances: out }
}

/** A copy's placed prices after an edit of its program: a renamed setting's under its new name, a removed one's let go, on
 *  every ticker. `inst` itself when every one is still a price of `def`. */
export function refitPrices(inst, def, renamed = new Map()) {
  if (!isObj(inst?.prices) && !isObj(inst?.pricesFor)) return inst
  const now = new Set(priceKeysOf(def))
  const nameOf = (k) => (now.has(k) ? k : now.has(renamed.get(k)) ? renamed.get(k) : null)
  const all = [...Object.values(inst.prices || {}).flatMap((own) => Object.keys(own || {})), ...(inst.pricesFor?.keys || [])]
  if (all.every((k) => now.has(k))) return inst
  const out = { ...inst }
  if (inst.prices) {
    out.prices = Object.fromEntries(Object.entries(inst.prices)
      .map(([t, own]) => [t, Object.fromEntries(Object.entries(own || {}).map(([k, v]) => [nameOf(k), v]).filter(([k]) => k))])
      .filter(([, own]) => Object.keys(own).length))
  }
  if (inst.pricesFor) out.pricesFor = { ...inst.pricesFor, keys: inst.pricesFor.keys.map(nameOf).filter(Boolean) }
  return out
}

/** The copies as another person may have them: `sym`'s placed prices only (the plan on the chart being shared), or none. ⛔ A
 *  member's entries and stops on their other tickers never leave with a link or a template. */
export function pricesShared(list, sym = null) {
  if (!Array.isArray(list)) return list
  const ticker = tickerOf(sym)
  return storedPrices({ indicatorInstances: list }).indicatorInstances.map((i) => {
    if (!isObj(i) || !i.prices) return i
    const { prices, ...rest } = i
    return ticker && isObj(prices[ticker]) ? { ...rest, prices: { [ticker]: prices[ticker] } } : rest
  })
}
