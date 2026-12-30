// app/src/pages/charts/grid/lastMode.js
//
// ⭐⭐ WHICH VIEW IS OPEN (Workspace or Multi Chart) IS THIS WINDOW'S OWN, AND ONLY A SWITCH SETS IT.
// (owner 2026-12-27) `multichart_state` is one shared copy per member, and every save sends the WHOLE state, so any other
// window still showing the grid put `mode: grid` back on the server and this board flipped to it when the answer came.
// (owner 2026-12-29) it still flipped "sometimes": a fill of the grid's cells counted as a switch, and the grid is
// mounted hidden behind the workspace, where it fills its own page. A switch is now only a deliberate one
// (useMultiChartState `rememberMode`).
//
// Kept twice, per member and device class: in sessionStorage (this tab: a reload reopens what THIS tab showed, whatever
// another tab switched to since) and in localStorage (a new window opens on the last switch made on this device).
// Written with safeSetItem: on a full store a plain write failed silently and the server's copy decided again.
import { safeSetItem } from '../../../lib/persistence/safeStorage'

export const LAST_MODE_PREFIX = 'uct.charts.lastMode.'
const lastModeKey = (deviceClass, userId) => `${LAST_MODE_PREFIX}${userId ?? 'anon'}.${deviceClass}`
const valid = (v) => (v === 'grid' || v === 'workspace' ? v : null)
export function readLastMode(deviceClass, userId) {
  const key = lastModeKey(deviceClass, userId)
  let own = null
  try { own = valid(sessionStorage.getItem(key)) } catch { /* storage blocked */ }
  if (own) return own
  try { return valid(localStorage.getItem(key)) } catch { return null }
}
export function writeLastMode(deviceClass, userId, mode) {
  const key = lastModeKey(deviceClass, userId)
  try { sessionStorage.setItem(key, mode) } catch { /* the device's copy still holds it */ }
  safeSetItem(key, mode)
}
