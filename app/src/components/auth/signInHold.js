import { useSyncExternalStore } from 'react'

/** "A sign-in is finishing on this page": while held, PublicOnly keeps showing the sign-in screen even though the
 *  member is now logged in, so Login can play its success flare and then make the ONE navigation itself (to ?next= or
 *  the member's home). Login holds it at submit and always releases it (failure, two-factor step, unmount). */
let held = false
const subs = new Set()
const emit = () => subs.forEach((f) => f())

export function holdSignIn() { if (!held) { held = true; emit() } }
export function releaseSignIn() { if (held) { held = false; emit() } }
export function useSignInHeld() {
  return useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f) }, () => held, () => false)
}
