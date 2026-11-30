// app/src/pages/charts/layoutDockWidth.js: the Layout Dock lane's remembered width (LayoutDock.jsx).
// ⭐ (2026-11-30, zero shifts: diag 46404788794) THE LANE'S WIDTH IS REMEMBERED ON THE DEVICE. The dock painted empty
// (39 px: the + alone) while the layout list loaded, then its tabs arrived and pushed the toolbar 332-336 px right; and
// the tabs measured in the fallback font widened 2 px each when the page's font loaded (the 4 px tbSoft nudges). The
// lane's last natural width, measured with the page's font, and the tabs it held (`sig`) are kept here: while the list or
// the preferences are loading the lane holds that width, and until the font has loaded it holds it for the same tabs.
// (review of #3433) PER MEMBER: the record is a map of member id -> { sig, natural } (the newest DOCK_WIDTH_MEMBERS_MAX), so a
// shared device never reserves another member's width; no member (signed out, auth loading) or none remembered: measure.
export const DOCK_WIDTH_STORE_NAME = 'uct.layoutDockWidth.v1'
export const DOCK_WIDTH_MEMBERS_MAX = 8
function readAll() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(DOCK_WIDTH_STORE_NAME) : null
    const v = raw ? JSON.parse(raw) : null
    return v && typeof v === 'object' && !Array.isArray(v) && v.members && typeof v.members === 'object' ? v.members : {}
  } catch { return {} }
}
/** This member's remembered lane ({ sig, natural }), or null. */
export function readDockWidth(memberId) {
  if (memberId == null || memberId === '') return null
  const v = readAll()[String(memberId)]
  return v && Number.isFinite(v.natural) && v.natural > 0 && typeof v.sig === 'string' ? v : null
}
/** Remember this member's lane (the newest DOCK_WIDTH_MEMBERS_MAX members are kept). */
export function writeDockWidth(memberId, rec) {
  if (memberId == null || memberId === '') return
  try {
    const all = readAll()
    delete all[String(memberId)]
    all[String(memberId)] = { sig: rec.sig, natural: rec.natural }
    const ids = Object.keys(all)
    while (ids.length > DOCK_WIDTH_MEMBERS_MAX) delete all[ids.shift()]
    localStorage.setItem(DOCK_WIDTH_STORE_NAME, JSON.stringify({ members: all }))
  } catch { /* full or blocked */ }
}
/** The lane width to draw: the remembered one while the list is pending, or (fonts still loading) for the same tabs. */
export function dockLaneWidth({ natural, remembered, pending, fontsReady, sig }) {
  if (remembered && (pending || (!fontsReady && remembered.sig === sig))) return remembered.natural
  return natural
}
