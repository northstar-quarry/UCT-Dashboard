// ⭐ CARRY-OVER TOOLS (2026-12-07; investigation C:/w/INVESTIGATION-3975-REAL-VS-SCRIPTED-1207.md).
//
// ⛔ BEHIND A FLAG, DEFAULT OFF: UCT_AGENT_CARRYOVER (server env → /api/agent/config `carryover` → agentClient.serverCarryover).
// It changes the tool set of follow-ups, and turning it on needs the owner's authorization. Off, useAgent's request is
// master's byte for byte (routeWith below; pinned by agentCarryover.test.js and carryoverPanel.test.jsx). Always on,
// whatever the flag: the size-drop CODES (usageCodes.js; capabilities.withOutsideBudget) and the tool-choice lint
// (qa/toolChoiceLint.test.js, the manifest's optional `choose`).
//
// A follow-up ("redo that study, but since 2010") is about what the LAST turn did, and the server replays that turn's request
// (turn.outcome_for_model: a local row's `prior_request` skeleton). The tool that request names must travel with it: a replay
// whose tool is not in the request cannot be edited and planned again, and the model picks something else (PR-check 1, #3975:
// 0/4, the study tool never reached the follow-up). With the flag on, any action the previous turn PLANNED or RAN is in the
// next request's tool set, outside the routing budget, never dropped without a recorded code.
//
// The design follows the owner's stated CONSTRAINTS for any such mechanism (12-07): carrying tools over must not bring stale
// context, wrong targeting, or unnecessary tools when the member changes subject. That is a list of requirements, not an
// authorization to ship it on. So:
//   • the LAST turn only, and only the actions that turn planned or ran (never accumulated across turns);
//   • TOOLS only: nothing here adds context, refs, targets or a pending plan (the request's context is built elsewhere, the
//     same with or without carry-over: carryoverPanel.test.jsx pins it);
//   • carried tools are APPENDED after the router's own selection (which is never changed by them unless room must be made),
//     and marked: `routing.carried` names them (the server reads only `groups` / `selected`, so this is browser telemetry);
//   • a NEW SUBJECT, read structurally: this message's own words select groups (routing.selectGroups `matched`) and none
//     of them is a carried tool's group. Then a carried tool is the FIRST to drop when the request is over the server's
//     per-request limit. Same subject (or words that select nothing, an elliptical follow-up): the routed request's
//     lowest-priority groups (fill groups, never always-on, never the message's own) make room first, and stay NAMED to the
//     model (unselected), so it can still ask for them (need_groups).
//   • every drop is recorded as a CODE (no text): `carry.dropped_carried`, `carry.dropped_group`, and the outside-budget
//     append's own `outside.dropped`. Counted in usageCodes.js (`usageCounts()`) and marked on the turn's trace.
//
// Planner v2 sends the WHOLE manifest (steps.js; MAX_CAPABILITIES_V2 = 300), so every tool is in its request by
// construction, with or without this; agentCarryover.test.js pins that too.
import { getCapability } from './capabilities'
import * as agentClient from './agentClient'
import { GROUPS, groupOfAction, selectGroups } from './routing'

import { USAGE_CODES, noteUsage } from './usageCodes'

export const CARRY_CODES = Object.freeze({
  DROPPED_CARRIED: USAGE_CODES.CARRY_DROPPED_CARRIED,
  DROPPED_GROUP: USAGE_CODES.CARRY_DROPPED_GROUP,
  OUTSIDE_DROPPED: USAGE_CODES.OUTSIDE_DROPPED,
})

/** UCT_AGENT_CARRYOVER (config `carryover`): true only when the server said so; false on any error or a client mock without it */
export function carryoverOn() {
  try { return typeof agentClient.serverCarryover === 'function' && agentClient.serverCarryover() === true } catch { return false }
}
/** UCT_AGENT_TARGET_ROLES_ENABLED (config `target_roles`): the same strict reading, for the target-vs-reference check */
export function targetRolesOn() {
  try { return typeof agentClient.serverTargetRoles === 'function' && agentClient.serverTargetRoles() === true } catch { return false }
}
/** UCT_AGENT_V2_TARGETING_RULE_ENABLED (config `v2_targeting_rule`): true only when the server said exactly true (steps.js kindHint) */
export function v2TargetingRuleOn() {
  try { return typeof agentClient.serverV2TargetingRule === 'function' && agentClient.serverV2TargetingRule() === true } catch { return false }
}
/** UCT_AGENT_V2_TARGET_CHECK_ENABLED (config `v2_target_check`): null (off) | 'apply' | 'card' — exactly those strings, else off */
export function v2TargetCheckMode() {
  try {
    const m = typeof agentClient.serverV2TargetCheck === 'function' ? agentClient.serverV2TargetCheck() : null
    return m === 'apply' || m === 'card' ? m : null
  } catch { return null }
}
/** UCT_AGENT_CHOOSE_LINES (config `choose_lines`): the same reading, for capabilities.manifestFor's `chooseLines` */
export function chooseLinesOn() {
  try { return typeof agentClient.serverChooseLines === 'function' && agentClient.serverChooseLines() === true } catch { return false }
}

let ENABLED = true
/** test seam: carry-over off (the request is exactly the router's) */
export function _setCarryoverForTest(on) { ENABLED = on !== false }
export const carryoverEnabled = () => ENABLED

/**
 * The carry: which actions the LAST turn planned or ran. `begin(planned)` at the start of every member turn makes the turn
 * that just ended the carry and starts a new, empty one; `planned` is useAgent's lastActionsRef.current (counted only when
 * that turn re-assigned it: an unchanged array is an older turn's). `note(actions)` adds what a turn recorded as run.
 */
export function createCarryover() {
  let carried = []
  let current = new Set()
  let seenPlanned = null
  return {
    begin(planned) {
      const fresh = Array.isArray(planned) && planned !== seenPlanned ? planned : []
      seenPlanned = planned
      carried = [...new Set([...current, ...fresh].filter(a => typeof a === 'string' && a))]
      current = new Set()
    },
    note(actions) { for (const a of Array.isArray(actions) ? actions : []) if (typeof a === 'string' && a) current.add(a) },
    carried: () => carried,
  }
}

/** A carried tool's subject: its routing group, else its domain (study.*: no group, outside the budget). */
const subjectOf = (name) => groupOfAction(name) || `domain:${getCapability(name)?.domain || String(name).split('.')[0]}`

/** NEW SUBJECT (structural, no word list of its own): this message's words select groups, and none is a carried tool's. */
export function isNewSubject(message, carried, opts = {}) {
  if (!carried?.length) return false
  let sel
  try { sel = selectGroups(message, { names: opts.names, correct: opts.correct }) } catch { return false }
  if (!sel?.matched) return false
  const own = new Set(sel.priority || [])
  return !carried.some(n => own.has(subjectOf(n)))
}

/**
 * Append the carried tools to a routed request (`routed` = { manifest, routing, … } after the router and the outside-budget
 * append). `available` = every capability this request could carry (v1's pool + its outside-budget extras). Returns the
 * routed request with `carried` (names appended) and `codes` (what had to be dropped, if anything).
 */
export function withCarryover(routed, { available = [], carried = [], newSubject = false, limit = Infinity, message = '' } = {}) {
  const codes = []
  const prior = Array.isArray(routed?.codes) ? routed.codes : []
  if (!ENABLED || !carried.length || !Array.isArray(routed?.manifest)) return { ...routed, carried: [], codes: prior }
  const have = new Set(routed.manifest.map(c => c.name))
  const byName = new Map(available.map(c => [c.name, c]))
  let carry = [...new Set(carried)].map(n => byName.get(n)).filter(c => c && !have.has(c.name))
  if (!carry.length) return { ...routed, carried: [], codes: prior }
  let manifest = routed.manifest
  let routing = routed.routing
  const room = () => limit - manifest.length
  if (carry.length > room() && !newSubject && routing) {
    // same subject: the routed request's LOWEST-priority groups make room — never an always-on group, never one this
    // message's own words selected, never a carried tool's own group; the largest first (fewest groups dropped). A dropped
    // group stays in `groups` (unselected): the model is still told it exists and may ask for it.
    let own = new Set()
    try { const s = selectGroups(message, {}); if (s?.matched) own = new Set(s.priority || []) } catch { /* none */ }
    const always = new Set(GROUPS.filter(g => g.always).map(g => g.id))
    const carriedGroups = new Set(carry.map(c => groupOfAction(c.name)).filter(Boolean))
    const sizeOf = (id) => manifest.filter(c => groupOfAction(c.name) === id).length
    const candidates = (routing.selected || []).filter(id => !always.has(id) && !own.has(id) && !carriedGroups.has(id)).sort((a, b) => sizeOf(b) - sizeOf(a))
    const dropped = []
    for (const id of candidates) {
      if (carry.length <= room()) break
      manifest = manifest.filter(c => groupOfAction(c.name) !== id)
      dropped.push(id)
    }
    if (dropped.length) {
      routing = { ...routing, selected: (routing.selected || []).filter(id => !dropped.includes(id)) }
      codes.push(CARRY_CODES.DROPPED_GROUP)
    }
  }
  if (carry.length > room()) {
    // a new subject (or nothing else could make room): the carried tools are the first to go
    carry = carry.slice(0, Math.max(0, room()))
    codes.push(CARRY_CODES.DROPPED_CARRIED)
  }
  for (const c of codes) noteUsage(c)
  const names = carry.map(c => c.name)
  return {
    ...routed,
    manifest: [...manifest, ...carry],
    routing: routing && names.length ? { ...routing, carried: names } : routing,
    carried: names,
    codes: [...prior, ...codes],
  }
}

/**
 * useAgent's planner-v1 request builder for one turn: `route(manifest, text, opts, extraGroups)` → the routed request. It is
 * EXACTLY master's `append(router(...))` — useAgent's append is `withOutsideBudget(r, outside, limit)` — unless `on`
 * (UCT_AGENT_CARRYOVER); then the carried tools are added (withCarryover). Every drop code, either way, goes to `onCode`.
 */
export function routeWith({ router, append = (r) => r, limit, on = false, carried = [], newSubject = false, available = [], onCode = null }) {
  return (m, t, o, x) => {
    const base = append(router(m, t, o, x))
    const r = on ? withCarryover(base, { available, carried, newSubject, limit, message: t }) : base
    if (typeof onCode === 'function') for (const c of r.codes || []) onCode(c)
    return r
  }
}
