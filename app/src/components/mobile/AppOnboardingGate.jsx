// The phone app's first-run cards, mounted only when the server offers them to this member (/me `onboarding`, lane R2).
// This gate is all the entry chunk carries: the cards themselves (AppOnboarding.jsx) load only for that member.
// `useContext`, not `useAuth`: a shell rendered outside an AuthProvider (a test of the layout) simply shows nothing.
import { lazy, Suspense, useContext } from 'react'
import { AuthContext } from '../../context/AuthContext'

const AppOnboarding = lazy(() => import('./AppOnboarding').catch(() => ({ default: () => null })))

export default function AppOnboardingGate() {
  const ctx = useContext(AuthContext)
  if (!ctx?.onboardingDue) return null
  return <Suspense fallback={null}><AppOnboarding /></Suspense>
}
