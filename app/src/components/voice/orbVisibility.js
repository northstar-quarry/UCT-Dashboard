// "Hide Compass" (owner 2026-12-13): the floating Compass orb can be taken off the screen entirely from its ⋮ menu,
// and only Settings › Compass brings it back. Kept on this device, like the orb's other choices (minimized, its
// position, the wake word). Hiding it removes the button only: push-to-talk and the wake word still work.
import { useSyncExternalStore } from 'react'

export const ORB_HIDDEN_KEY = 'voice.orb.hidden'
const EVENT = 'uct:voice:orb-hidden'

export function isOrbHidden() {
  try { return localStorage.getItem(ORB_HIDDEN_KEY) === '1' } catch { return false }
}

export function setOrbHidden(hidden) {
  try { localStorage.setItem(ORB_HIDDEN_KEY, hidden ? '1' : '0') } catch { /* storage refused: this tab still follows */ }
  window.dispatchEvent(new Event(EVENT))
}

function subscribe(cb) {
  const onStorage = (e) => { if (e.key === ORB_HIDDEN_KEY) cb() }   // another tab changed it
  window.addEventListener(EVENT, cb)
  window.addEventListener('storage', onStorage)
  return () => { window.removeEventListener(EVENT, cb); window.removeEventListener('storage', onStorage) }
}

/** true while the member has hidden the orb on this device. */
export function useOrbHidden() {
  return useSyncExternalStore(subscribe, isOrbHidden, () => false)
}
