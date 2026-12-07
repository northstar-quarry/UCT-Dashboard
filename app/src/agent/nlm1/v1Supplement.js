// V1 SUPPLEMENT (UCT_AGENT_V1_SUPPLEMENT_ENABLED, default OFF; C:/w/pl-notes/V1MISS-1207.md): routing v1 selects ONLY the groups
// whose literal words matched once any did, so one incidental word ("chart" the verb, "list" the verb) shuts out the group a
// request is really about. On, v1 also offers routing v2's TOP-SCORED BAND: the groups v2's own scorer (scoreGroups: the
// stemmed catalog index + vocabulary) puts within TUNING.TIE of its best score and at least TUNING.STRONG_FLOOR. No new
// vocabulary: v2's scorer and constants only. routing.js packs them LAST (routeManifest `opts.supplement`), never displacing
// the message's own groups, and only when v1's own words matched.
import { scoreGroups, TUNING } from './routingV2'

const NEVER = new Set(['agent', 'undo'])

/** The band for one message over one manifest (v1's budgeted pool): group ids, best first. */
export function v2Band(manifest, message, { correct = null } = {}) {
  const { scores } = scoreGroups(manifest, message, { correct })
  const ranked = Object.entries(scores).filter(([id]) => !NEVER.has(id)).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
  const top = ranked.length ? ranked[0][1] : 0
  return ranked.filter(([, v]) => v >= TUNING.STRONG_FLOOR && v >= TUNING.TIE * top).map(([id]) => id)
}

/** routeManifest's `opts.supplement` for this request: (message) → the band. */
export const v1Supplement = (manifest, correct = null) => (message) => v2Band(manifest, message, { correct })
