/**
 * `/journal/boards`, the boards' first address. While the boards are on, JournalLayout draws them and puts the open
 * board's own address in the bar (board/useBoardAddress.js), so this is reached only with them off: go to Today.
 */
import { Navigate } from 'react-router-dom'
import { useAuth } from '../../../context/AuthContext'

export default function BoardsSurface() {
  const { authProvisional, loading } = useAuth()
  // Until the server has answered who this is, the flag is not known yet: send nobody away.
  return loading || authProvisional ? null : <Navigate to="/journal" replace />
}
