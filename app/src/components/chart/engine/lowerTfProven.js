// app/src/components/chart/engine/lowerTfProven.js
//
// ─── ⭐⭐⭐ WHICH PARTS OF A READ BELOW THE CHART THIS LANE CAN FOLLOW ─────────────────────────────────────────────────────────
//
// ⭐⭐ ENGINE 155 — the owner's ruling of 2026-12-25: our own intraday bars are served, every price and the volume. Until then only `close`
// was ("closes only", 2026-12-22): on SPY and RDDT our closes are within a cent on 97 to 99% of days, a high or a low sometimes holds a
// print TradingView leaves out, our first bar opens at the official 09:30 price, and our volume counts odd lots. The table is still
// docs/pine/evidence/lower-tf-closes-only-2026-12-22.md; the difference is known and no longer a reason to refuse.
//
// What is still refused is a tree holding a value in the place of one that could not be read: it says nothing about the bars.
// ⛔ Asked TWICE: at the translate door (`pine.js::lowerTfChildRefusal`, which says why) and where the tree is evaluated
// (`interpret.js::lowerSupplyOf`), so a document that never met this door is withheld, never drawn.
const PLACEHOLDERS = new Set(['refusedArm', 'boolNaWithheld'])

/** Why a child tree cannot be read below the chart: `{what, why}`, or null. */
export function lowerTfSeriesUnproven(tree) {
  const seen = new Set()
  const stack = [tree]
  while (stack.length) {
    const n = stack.pop()
    if (seen.has(n)) continue
    seen.add(n)
    if (!n || typeof n !== 'object' || PLACEHOLDERS.has(n.name)) {
      return { what: n && n.name ? `\`${n.name}\`` : 'a part that cannot be followed', why: 'a value stands there in place of one that could not be read' }
    }
    for (const a of Array.isArray(n.args) ? n.args : []) stack.push(a)
  }
  return null
}
