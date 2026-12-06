import { Navigate } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext'
import { UPGRADE_PATH } from '../../constants/freePages'
import { useSignInHeld } from './signInHold'

/** Show a logged-out page only if NOT logged in; otherwise redirect to the member's home
 *  (/charts for paid/admin, the upgrade screen otherwise). */
export default function PublicOnly({ children }) {
  const { user, isPaid, loading } = useAuth()
  // A sign-in finishing on this page: Login navigates itself once its flare has played (review #1, 2026-12-05).
  const finishing = useSignInHeld()
  if (loading) return null
  if (user && finishing) return children
  if (user) return <Navigate to={isPaid ? '/charts' : UPGRADE_PATH} replace />
  return children
}
