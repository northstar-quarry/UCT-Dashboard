// ── TARGET vs REFERENCE (UCT_AGENT_TARGET_ROLES_ENABLED, default OFF; C:/w/pl-notes/TARGET-VS-REFERENCE-1208.md) ──────────────
// A request can name one chart as the TARGET and another only as the REFERENCE ("make the left chart look like the right one",
// "copy the indicators from the left chart to the right one"). No target rail objects when a plan writes the reference: it is a
// named chart. This check reads the roles the readers ALREADY read (conversation.chartRoles: MATCH_RE / MATCH2_RE / COPY_RE and
// their own chart resolution) and the plan's own structure (a capability's `argRefs.from` IS the reference) — no new words:
//   R1 (structural, no words): a source-taking op whose target chart IS its `from` chart (a copy onto itself)
//   R2 (match): the whole message is a match sentence with targets T and reference R, and the plan WRITES R
//   R3 (copy, copy ops only): a source-taking op whose target is not a destination the words name
// → null | { rule, targets, reference, wrote, unique }. v1 (useAgent model path) asks / refuses; v2 (the target check) refuses.
import { getCapability, getTargetKind, allTargetKindNames } from './capabilities'
import { chartRefOf } from './deixis'
import { chartRoles } from './conversation'

function chartOfRef(host, ref, kinds) {
  for (const name of kinds || []) {
    try {
      const k = getTargetKind(name)
      const snap = k ? (k.list(host) || []).find(x => x.ref === ref) : null
      const c = snap ? chartRefOf(k, snap) : null
      if (c) return c
    } catch { /* not this kind */ }
  }
  return null
}
const targetChart = (host, op) => { const cap = getCapability(op?.action); return cap ? chartOfRef(host, op.target, [cap.target]) : null }
// a capability's `argRefs.from`: one target kind ("chart") or several (["chart", "indicators", "indicatorEdits"])
const fromKinds = (cap) => { const k = cap?.argRefs?.from; return Array.isArray(k) ? k : typeof k === 'string' ? [k] : null }
const fromChart = (host, op) => {
  const kinds = fromKinds(getCapability(op?.action))
  return kinds && typeof op?.args?.from === 'string' ? chartOfRef(host, op.args.from, kinds) : null
}
const takesSource = (op) => { const cap = getCapability(op?.action); return !!cap && !cap.query && !!fromKinds(cap) }
const writes = (op) => { const cap = getCapability(op?.action); return !!cap && !cap.query }

// `declared` (option 3, the same flag): the REAL ref the model declared as the reference (v1 envelope `roles.reference`, a v2
// step's `reference`), or null. A declared reference the plan WRITES is caught (rule 'D'); none declared = no objection.
export function targetRoleVerdict({ host, ops, text, memory = null, epoch = null, declared = null }) {
  try {
    const list = (ops || []).filter(writes)
    if (!list.length) return null
    // R1 — structural: a copy onto itself
    for (const o of list.filter(takesSource)) {
      const t = targetChart(host, o)
      const f = fromChart(host, o)
      if (t && f && t === f) return { rule: 'R1', targets: [], reference: f, wrote: [t], unique: true }
    }
    // D — DECLARED (option 3, no words): the model named this chart as the one to follow, and the plan writes it
    if (typeof declared === 'string' && declared) {
      let kinds = []
      try { kinds = allTargetKindNames() } catch { kinds = ['chart'] }
      const d = chartOfRef(host, declared, kinds)
      if (d && list.some(o => targetChart(host, o) === d)) {
        let others = []
        try { others = (host?.charts?.list?.() || []).map(c => c.ref).filter(r => r !== d) } catch { others = [] }
        return { rule: 'D', targets: others, reference: d, wrote: [d], unique: true }
      }
    }
    const role = chartRoles(text, { host, memory, epoch })
    if (!role) return null
    if (role.kind === 'match' && role.reference) {
      const wrote = list.map(o => targetChart(host, o)).filter(c => c === role.reference)
      if (wrote.length) return { rule: 'R2', targets: role.targets, reference: role.reference, wrote: [role.reference], unique: role.targets.length === 1 }
      return null
    }
    if (role.kind === 'copy') {
      for (const o of list.filter(takesSource)) {
        const t = targetChart(host, o)
        const f = fromChart(host, o)
        // (AUDIT-2 12-09, X7: a `from` that is ALSO a destination is not judged — the only way the readers resolve such a set is
        // "to all my charts", which includes the source by construction, so judging it blocked the correct copy)
        if (t && !role.targets.includes(t)) {
          // (the words name no source here: a `from` that IS a destination is not shown as the reference)
          return { rule: 'R3', targets: role.targets, reference: f && !role.targets.includes(f) ? f : null, wrote: t ? [t] : [], unique: role.targets.length === 1 }
        }
      }
    }
    return null
  } catch { return null }
}
