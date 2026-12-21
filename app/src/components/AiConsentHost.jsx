// Mounts the AI consent sheet only while a request needs it (App Store 5.1.2(i)). The sheet itself is a lazy
// chunk, so the first open of every page carries only this host and lib/aiConsent.js (the `bytes` budgets).
import { lazy, Suspense, useSyncExternalStore } from 'react'
import { currentRequest, subscribe } from '../lib/aiConsent'

const AiConsentSheet = lazy(() => import('./AiConsentSheet'))

export default function AiConsentHost() {
  const req = useSyncExternalStore(subscribe, currentRequest, () => null)
  if (!req) return null
  return (
    <Suspense fallback={null}>
      <AiConsentSheet />
    </Suspense>
  )
}
