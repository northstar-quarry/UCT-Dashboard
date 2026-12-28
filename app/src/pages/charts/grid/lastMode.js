// app/src/pages/charts/grid/lastMode.js
//
// ⭐⭐ (owner 2026-12-27: "it opens in Workspace, then switches to Multi Chart by itself") WHICH VIEW IS OPEN IS THIS
// WINDOW'S OWN, AND ONLY A SWITCH SETS IT. `multichart_state` is one shared copy per member, and every save sends the WHOLE
// state — so any window that last showed the grid (the desktop app, a browser tab, a popped-out board) put `mode: grid`
// back on the server with its next cell or group change, and this board, which paints its default before the server
// answers, then flipped to it. The view is now remembered here, per member and device class, written ONLY by an actual
// switch (enterGrid / exitGrid / applyCustomLayout — a click or the UCT Agent), and read before the first paint. The
// server copy still decides on a device that has never switched (first visit, cleared storage).
export const LAST_MODE_PREFIX = 'uct.charts.lastMode.'
const lastModeKey = (deviceClass, userId) => `${LAST_MODE_PREFIX}${userId ?? 'anon'}.${deviceClass}`
export function readLastMode(deviceClass, userId) {
  try { const v = localStorage.getItem(lastModeKey(deviceClass, userId)); return v === 'grid' || v === 'workspace' ? v : null } catch { return null }
}
export function writeLastMode(deviceClass, userId, mode) {
  try { localStorage.setItem(lastModeKey(deviceClass, userId), mode) } catch { /* private mode: the server copy decides */ }
}
