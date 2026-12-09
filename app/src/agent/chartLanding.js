// ── THE CHARTS ONE CHANGE LANDS ON ─────────────────────────────────────────────────────────────────────────────────────
// A target snapshot names ONE chart (deixis.chartRefOf: a chart's own ref, or a chart-backed entry's `chartRef`). Some changes
// reach further than that chart, exactly as the member's own clicks do:
//   • a drawing lives on its SYMBOL (drawingsStore keys by drawSym), so a drawing change shows on EVERY chart of that symbol —
//     the target kind says so (`kind.sharedBy(snap, charts)`, capabilities/drawings.js);
//   • a symbol change on a color-LINKED chart retargets every chart in its link group (ChartWidget.handleSymbolChange; the
//     chart.setSymbol summary: "Widgets linked to the same color group follow"), and a Watchlist / Scanner widget's arrow step
//     moves the charts linked to it (watchlist.step: "the linked chart follows") — the actions below.
// The excluded-chart gate (spatialCheck.withoutExcludedCharts) reads this, so a chart the words exclude is never changed through
// a chart it shares drawings or a link group with. never throws; an unreadable landing is `unknown` and the gate drops it.
import { chartRefOf } from './deixis'
import { getCapability } from './capabilities'

/** Actions whose change FOLLOWS the target chart's color link group onto every chart in it. (A rail —
 *  agentExcludedSharedLanding.test.js — fails when a chart capability says linked widgets follow and is not listed here.)
 *  A link-following action registered only behind a flag (chart.setETF, UCT_AGENT_ROUTING_59_ENABLED) is a member only while
 *  it is REGISTERED (read live from the registry), so with the flag off this set is the base's. No import of the capability
 *  modules here: the registry lookup is capabilities.getCapability (a leaf module), so no import cycle is added. */
const FLAG_LINK_FOLLOWING = Object.freeze(['chart.setETF'])
class LinkFollowingSet extends Set {
  #live() { return [...super.values(), ...FLAG_LINK_FOLLOWING.filter(n => !super.has(n) && !!getCapability(n))] }
  has(n) { return super.has(n) || (FLAG_LINK_FOLLOWING.includes(n) && !!getCapability(n)) }
  get size() { return this.#live().length }
  values() { return this.#live()[Symbol.iterator]() }
  keys() { return this.values() }
  entries() { return this.#live().map(n => [n, n])[Symbol.iterator]() }
  forEach(fn, self) { for (const n of this.#live()) fn.call(self, n, n, this) }
  [Symbol.iterator]() { return this.values() }
}
export const LINK_FOLLOWING = new LinkFollowingSet(['chart.setSymbol', 'watchlist.step'])

/** A chart's link group key, or null when it is unlinked ('N' / 'N:<id>', as host.buildChartSource and the fixture board use). */
export const linkGroupOf = (c) => (typeof c?.group === 'string' && c.group && !c.group.startsWith('N') ? c.group : null)

/**
 * → Set of chart refs the op lands on: the snapshot's own chart, every chart the target kind says shares the object, and — for a
 * link-following action — every chart in the link group of those charts or of the snapshot itself (`snap.group`: a non-chart
 * target such as a Watchlist widget reports its own link color). ⛔ FAILS CLOSED: when the landing cannot be read — a kind's
 * reader throws, or a link-following target reports neither a chart nor a link group — the set carries `unknown: true`, and
 * the excluded-chart gate drops the op whenever the words exclude a chart.
 */
export function chartsLandedOn(cap, kind, snap, charts = []) {
  const out = new Set()
  try {
    const own = chartRefOf(kind, snap)
    if (own) out.add(own)
    if (typeof kind?.sharedBy === 'function') for (const r of kind.sharedBy(snap, charts) || []) if (r) out.add(r)
    if (cap?.name && LINK_FOLLOWING.has(cap.name)) {
      const reportsGroup = !!snap && Object.prototype.hasOwnProperty.call(snap, 'group')
      if (!out.size && !reportsGroup) { out.unknown = true; return out }
      const groups = new Set([...charts.filter(c => out.has(c?.ref)).map(linkGroupOf), reportsGroup ? linkGroupOf(snap) : null].filter(Boolean))
      if (groups.size) for (const c of charts) if (groups.has(linkGroupOf(c))) out.add(c.ref)
    }
  } catch { out.unknown = true }
  return out
}
