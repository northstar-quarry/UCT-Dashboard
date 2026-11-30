// app/src/pages/charts/layoutDockWidth.js: the Layout Dock lane's remembered width (LayoutDock.jsx).
// ⭐ (2026-11-30, zero shifts: diag 46404788794) THE LANE'S WIDTH IS REMEMBERED ON THE DEVICE. The dock painted empty
// (39 px: the + alone) while the layout list loaded, then its tabs arrived and pushed the toolbar 332-336 px right; and
// the tabs measured in the fallback font widened 2 px each when the page's font loaded (the 4 px tbSoft nudges). The
// lane's last natural width, measured with the page's font, and the tabs it held (`sig`) are kept here: while the list or
// the preferences are loading the lane holds that width, and until the font has loaded it holds it for the same tabs.
// (review of #3433) PER MEMBER: an ORDERED list of [member id, { sig, natural }], oldest first, the newest
// DOCK_WIDTH_MEMBERS_MAX kept (a write moves the member to the end), so a shared device never reserves another member's
// width; no member (signed out, auth loading) or none remembered: measure.
// (review of #3433, N1) `sig` is a 64-bit FNV-1a HASH of the tabs (16 hex: `dockSigHash`), never the layout names: nothing
// readable about a member's layouts sits on a shared device.
export const DOCK_WIDTH_STORE_NAME = 'uct.layoutDockWidth.v1'
export const DOCK_WIDTH_MEMBERS_MAX = 8

/** 64-bit FNV-1a of `text` (UTF-16 code units), as 16 hex digits. */
export function dockSigHash(text) {
  let h = 0xcbf29ce484222325n
  const P = 0x100000001b3n
  const M = 0xffffffffffffffffn
  const s = String(text ?? '')
  for (let i = 0; i < s.length; i++) { h ^= BigInt(s.charCodeAt(i)); h = (h * P) & M }
  return h.toString(16).padStart(16, '0')
}

function readAll() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(DOCK_WIDTH_STORE_NAME) : null
    const v = raw ? JSON.parse(raw) : null
    const list = v && Array.isArray(v.members) ? v.members : []
    return list.filter((e) => Array.isArray(e) && e.length === 2 && typeof e[0] === 'string' && e[1] && typeof e[1] === 'object')
  } catch { return [] }
}
/** This member's remembered lane ({ sig, natural }), or null. */
export function readDockWidth(memberId) {
  if (memberId == null || memberId === '') return null
  const hit = readAll().find(([id]) => id === String(memberId))
  const v = hit ? hit[1] : null
  return v && Number.isFinite(v.natural) && v.natural > 0 && typeof v.sig === 'string' && /^[0-9a-f]{16}$/.test(v.sig) ? v : null
}
/** Remember this member's lane: moved to the end (the newest); the oldest dropped past DOCK_WIDTH_MEMBERS_MAX. */
export function writeDockWidth(memberId, rec) {
  if (memberId == null || memberId === '') return
  try {
    const list = readAll().filter(([id]) => id !== String(memberId))
    list.push([String(memberId), { sig: rec.sig, natural: rec.natural }])
    while (list.length > DOCK_WIDTH_MEMBERS_MAX) list.shift()
    localStorage.setItem(DOCK_WIDTH_STORE_NAME, JSON.stringify({ members: list }))
  } catch { /* full or blocked */ }
}
/** The lane width to draw: the remembered one while the list is pending, or (fonts still loading) for the same tabs. */
export function dockLaneWidth({ natural, remembered, pending, fontsReady, sig }) {
  if (remembered && (pending || (!fontsReady && remembered.sig === sig))) return remembered.natural
  return natural
}
