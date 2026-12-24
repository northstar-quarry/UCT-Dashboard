// app/src/components/a11y/usePrivacyOn.js
//
// Is privacy mode showing (lib/privacyMode.js)? For the few places the CSS mask cannot reach: an `aria-label` or a
// `title` that spells a dollar amount out. One MutationObserver on <html> for the whole app, however many callers.
import { useSyncExternalStore } from 'react'
import { privacyShowing } from '../../lib/privacyMode'

const listeners = new Set()
let observer = null

function subscribe(fn) {
  listeners.add(fn)
  if (!observer && typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
    observer = new MutationObserver(() => { for (const l of [...listeners]) l() })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-privacy'] })
  }
  return () => {
    listeners.delete(fn)
    if (!listeners.size && observer) { observer.disconnect(); observer = null }
  }
}

export default function usePrivacyOn() {
  return useSyncExternalStore(subscribe, privacyShowing, () => false)
}
