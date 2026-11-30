// app/src/lib/communityGateMemory.js
//
// ⭐ (2026-11-30, zero shifts: diag 46418248396) THE FLOOR'S NAV GATE, REMEMBERED PER MEMBER ON THIS DEVICE. The rail's
// "Community" row renders only once /api/community/status says the dark-launched Floor is on for the member; it arrived
// ~0.5 s after the first paint and every rail item (space-between) moved ~30 px. The last answer is kept here as a
// recency-ordered list of [member id, enabled] (the newest COMMUNITY_GATE_MEMBERS_MAX), so a member whose rail had the row
// has it from the first paint; the live answer always rules once it lands (NavBar). No member, or none remembered:
// the row waits for the answer, as before. Nothing but a boolean per member id is stored.
export const COMMUNITY_GATE_STORE_NAME = 'uct.communityGate.v1'
export const COMMUNITY_GATE_MEMBERS_MAX = 8

function readAll() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(COMMUNITY_GATE_STORE_NAME) : null
    const v = raw ? JSON.parse(raw) : null
    const list = v && Array.isArray(v.members) ? v.members : []
    return list.filter((e) => Array.isArray(e) && e.length === 2 && typeof e[0] === 'string' && typeof e[1] === 'boolean')
  } catch { return [] }
}

/** True when this member's last answer said the Floor is on (false/unknown otherwise). */
export function readCommunityEnabled(memberId) {
  if (memberId == null || memberId === '') return false
  const hit = readAll().find(([id]) => id === String(memberId))
  return !!(hit && hit[1])
}

/** Remember this member's answer (moved to the newest; the oldest dropped past the cap). */
export function rememberCommunityEnabled(memberId, enabled) {
  if (memberId == null || memberId === '') return
  try {
    const all = readAll()
    const hit = all.find(([id]) => id === String(memberId))
    if (hit && hit[1] === !!enabled && all[all.length - 1] === hit) return
    const list = all.filter(([id]) => id !== String(memberId))
    list.push([String(memberId), !!enabled])
    while (list.length > COMMUNITY_GATE_MEMBERS_MAX) list.shift()
    localStorage.setItem(COMMUNITY_GATE_STORE_NAME, JSON.stringify({ members: list }))
  } catch { /* full or blocked */ }
}
