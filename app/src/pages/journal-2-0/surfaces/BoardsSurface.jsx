/**
 * Boards surface: the Journal as a workspace of widget boards, at `/journal/boards`.
 * Dark behind `journal_workspace_enabled`; anyone without it lands on Today, and nothing
 * of the workspace is fetched or drawn for them.
 */
import { Navigate } from 'react-router-dom'
import { useAuth } from '../../../context/AuthContext'
import JournalWorkspace from '../board/JournalWorkspace'
import { useJournalWorkspace } from '../board/workspaceFlag'

export default function BoardsSurface() {
  const on = useJournalWorkspace()
  const { authProvisional } = useAuth()
  // While the sign-in answer is still provisional the flag is not known yet: draw nothing, send nobody away.
  if (!on) return authProvisional ? null : <Navigate to="/journal" replace />
  return <JournalWorkspace />
}
