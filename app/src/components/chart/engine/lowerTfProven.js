// app/src/components/chart/engine/lowerTfProven.js
//
// ─── ⭐⭐⭐ "CLOSES ONLY" (2026-12-22): WHICH OF OUR INTRADAY BARS A READ BELOW THE CHART MAY USE ─────────────────────
//
// `lowerTf.js` proves the RULE on TradingView's own bars; the product reads OURS. Those were compared on SPY and RDDT
// (docs/pine/evidence/lower-tf-closes-only-2026-12-22.md). No timeframe is equal on every price of 99% of sessions, so
// that bar (`storeIntradayAgreement.js::FLIP_CRITERION`) is NOT met, and it is not weakened here. What holds is the CLOSE:
// the day's last one within a cent on 97 to 99% of days, 10 cents apart at the worst. So with the gate on
// (`lowerTfGate.js`), 15, 60 and 240 are served for `close` and what is computed from it, and nothing else is.
//
// ⛔ AN ALLOW-LIST, NEVER A DENY-LIST, asked of the RESOLVED tree: a name, a parameter and a source input are already what
// they are bound to, so a `src` that is `hl2` is `high` and `low` here. A node this file does not know is refused.
// ⛔ Asked TWICE: at the translate door (`pine.js::lowerTfChildRefusal`, which says why) and where the tree is evaluated
// (`interpret.js::lowerSupplyOf`), so a document that never met this door is withheld, never drawn.
import { TABLE } from './ast/parse.js'
import { lowerTf5ServingEnabled } from './lowerTfServing.js'

const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k)

/** The timeframes whose closes were compared on both symbols, each over more than 340 sessions. */
export const LOWER_TF_PROVEN_CODES = Object.freeze(['15', '60', '240'])

/** Why OUR bars at `code` are not served although the gate is on (the end of a sentence), or null when they are. */
export function lowerTfCodeUnproven(code) {
  const c = String(code)
  if (LOWER_TF_PROVEN_CODES.includes(c)) return null
  if (c !== '5') return 'they have not been compared with TradingView\'s on enough symbols'
  return lowerTf5ServingEnabled() ? null : 'part of our 5-minute history is rounded to a whole cent'
}

const HIGH_LOW = 'our intraday highs and lows sometimes hold a print TradingView leaves out'
const WHY = Object.freeze({
  open: 'our first bar of the day opens at the official 09:30 price, TradingView\'s at its first trade',
  high: HIGH_LOW,
  low: HIGH_LOW,
  volume: 'our volume includes odd lots, TradingView\'s does not',
})
// a value the tree holds in place of one that could not be read: whether it is taken is not decided here
const PLACEHOLDERS = new Set(['refusedArm', 'boolNaWithheld'])

/** Why a child tree is not made of `close` alone: `{what, why}`, `what` naming each series that is not good enough yet
 *  (or the part that cannot be followed). Null when `close`, numbers, arithmetic, comparisons, history offsets and
 *  functions fed by them are all it holds. */
export function lowerTfSeriesUnproven(tree) {
  const held = new Set()
  const seen = new Set()
  const stack = [tree]
  let other = null
  while (stack.length) {
    const n = stack.pop()
    if (seen.has(n)) continue
    seen.add(n)
    const type = n && n.type
    if (type === 'num' || (type === 'series' && n.name === 'close')) continue
    if (type === 'series' && own(WHY, n.name)) { held.add(n.name); continue }
    const fn = type === 'call' && own(TABLE.functions, n.name) ? TABLE.functions[n.name] : null
    const known = type === 'offset' || (type === 'op' && own(TABLE.operators, n.name)) || (fn && !PLACEHOLDERS.has(n.name))
    // ⛔ a function that `reads` the bars itself (`vwap`, `bop`, `aroonUp`) names no series in its arguments
    if (!known || (fn && fn.reads !== undefined) || !Array.isArray(n.args) || !n.args.length) {
      other = other || (n && n.name ? `\`${n.name}\`` : 'a part that cannot be followed')
      continue
    }
    for (const a of n.args) stack.push(a)
  }
  if (held.size) {
    const names = Object.keys(WHY).filter((s) => held.has(s))
    return { what: names.map((s) => `\`${s}\``).join(', '), why: [...new Set(names.map((s) => WHY[s]))].join('; ') }
  }
  return other ? { what: other, why: 'only `close`, and what is computed from it, is known to be good enough' } : null
}
