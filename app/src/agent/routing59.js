// ROUTING BUDGET 59 (owner 12-07, S4; #4153): the per-request routing budget 57 -> 59 AND the two chart actions that need it
// (chart.setETF here, chart.setHeaderStatLook in #4157), behind ONE server flag.
//
// ⛔ BEHIND A FLAG, DEFAULT OFF: UCT_AGENT_ROUTING_59_ENABLED (server env -> /api/agent/config `routing_59` -> agentClient.serverRouting59).
//   off (the default; the key is ABSENT from the config): the budget is MANIFEST_CONTRACT.routingThreshold and the gated
//        actions are never REGISTERED (builtins.registerServerGatedBuiltins -> capabilities/chart.registerChartRouting59Capabilities),
//        so the catalog, the manifest, routing, the typo lexicon and every request are the PR base's, byte for byte.
//   on:  the budget is ROUTING_59_BUDGET and the gated actions are registered.
// Turning it on needs the real-AI validation result (a 57 arm vs a 59 arm on the routed sets) AND both AUDITs (owner 12-07).
// maxCapabilities (the server's per-request ceiling) is unchanged.
import * as agentClient from './agentClient'
import MANIFEST_CONTRACT from './contract/manifest.contract.json'

export const ROUTING_59_BUDGET = 59
/** the actions registered only while the flag is on */
export const ROUTING_59_ACTIONS = Object.freeze(['chart.setETF', 'chart.setHeaderStatLook'])

/** UCT_AGENT_ROUTING_59_ENABLED (config `routing_59`): true only when the server said so; false on any error or a client mock without it */
export function routing59On() {
  try { return typeof agentClient.serverRouting59 === 'function' && agentClient.serverRouting59() === true } catch { return false }
}

/**
 * The per-request routing budget a routed request is packed under. `extras` = how many armed OUTSIDE-budget actions
 * (capabilities.plannerV1Manifest: study.* for an armed admin) this request appends after the routed selection.
 * ⛔ (#4153 joint NO-GO 12-07) Flag ON leaves room for them: the budget is min(59, maxCapabilities − extras), so 59 never
 * pushes routed + extras past the server's per-request ceiling, where withOutsideBudget would drop the armed domain WHOLE
 * (study.catalog + study.run = 2 → 58). Flag OFF is the contract's threshold, exactly as before (57 + 2 fits under 60).
 */
export function routingBudget({ extras = 0 } = {}) {
  if (!routing59On()) return MANIFEST_CONTRACT.routingThreshold
  const n = Number.isInteger(extras) && extras > 0 ? extras : 0
  return Math.min(ROUTING_59_BUDGET, MANIFEST_CONTRACT.limits.maxCapabilities - n)
}
