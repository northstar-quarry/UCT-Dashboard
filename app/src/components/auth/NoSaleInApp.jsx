import { Navigate } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext'
import { UPGRADE_PATH } from '../../constants/freePages'
import { useBillingMode } from '../../lib/billingMode'

/**
 * Route-level purchase gate (lib/billingMode.js). In a browser and the desktop app it renders its
 * children unchanged. Inside the phone app, where selling is off, a marketing or pricing route
 * renders `inApp` when given, else sends the member home: signed out -> /login (the app has no
 * marketing pages), signed in -> their home (/charts, or the no-access screen at UPGRADE_PATH).
 * `passSignedIn`: a signed-in member gets the children (for "/", whose PublicOnly owns the home redirect).
 */
export default function NoSaleInApp({ children, inApp, passSignedIn = false }) {
  const mode = useBillingMode()
  const { user, isPaid, loading } = useAuth()
  if (mode === 'web') return children
  if (inApp !== undefined) return inApp
  if (loading) return null
  if (user && passSignedIn) return children
  return <Navigate to={user ? (isPaid ? '/charts' : UPGRADE_PATH) : '/login'} replace />
}
