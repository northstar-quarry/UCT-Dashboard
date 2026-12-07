// CAPABILITY REGRESSION (Mission 2) — level (a): what the PRODUCTION routed request carries for a message, built
// exactly as useAgent's legacy routed request builds it (the catalog for the Charts surface, the server's limit and
// the per-request budget, the member's names, the lexicon's typo readings, the last change's actions).
import { manifestFor, plannerV1Manifest, withOutsideBudget, MANIFEST_CONTRACT } from '../../../capabilities'
import { studyArmed } from '../../../capabilities/study'
import { routeManifest, routingNames } from '../../../routing'
import { correctTypos, lexiconFor } from '../../../nl/lexicon'
import { routeManifestV2 } from '../../../nlm1/routingV2'
import { v1Supplement } from '../../../nlm1/v1Supplement'

// NLM-1 D1: `v2: true` routes with routing v2 (the dark UCT_AGENT_ROUTING_V2 path); `after` = the pending question's groups
// `armed`: the armed-admin study gate (default: studyArmed(), as useAgent reads it); `outside: false` = the budgeted
// selection alone (what the outside-budget rail compares)
// `supplement: true`: routing v1 with the V1 SUPPLEMENT on (UCT_AGENT_V1_SUPPLEMENT_ENABLED; default off = master's routing)
export function routedNames(text, { host = null, recentActions = [], pendingActions = [], v2 = false, after = null, surface = host?.surface || 'charts', armed = studyArmed(), outside = true, supplement = false } = {}) {
  const { pool: full, extras } = plannerV1Manifest(manifestFor({ surface, createIndicator: true, manageIndicators: true }), { armed })   // as useAgent's v1 request
  const opts = { enabled: true, pendingActions, recentActions, limit: MANIFEST_CONTRACT.limits.maxCapabilities, budget: MANIFEST_CONTRACT.routingThreshold,
    names: routingNames(host), correct: (t) => (correctTypos(t, lexiconFor(host)) || []).map(v => v.text) }
  if (after) opts.after = after
  if (supplement && !v2) opts.supplement = v1Supplement(full, opts.correct)
  const selected = (v2 ? routeManifestV2 : routeManifest)(full, text, opts)
  const r = outside ? withOutsideBudget(selected, extras, MANIFEST_CONTRACT.limits.maxCapabilities) : selected
  return { names: r.manifest.map(c => c.name), routing: r.routing, overBudget: r.overBudget || [], v2: r.v2 || null, manifest: r.manifest, extras }
}
