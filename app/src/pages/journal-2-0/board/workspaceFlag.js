// Is the Journal workspace (boards of widgets) on for this viewer? Two answers, both needed:
// the server's (`journal_workspace_enabled` on the auth payload: JOURNAL_WORKSPACE_ENABLED =
// 1 for everyone, admin for admins only, anything else off) and this browser's kill switch
// (`window.__uctJ2Feature('workspace', false)` hides it at once, with no deploy).
import { useAuth } from '../../../context/AuthContext'
import { useFeatureFlag } from '../featureFlags'

export const BOARDS_PATH = '/journal/boards'

export function useJournalWorkspace() {
  const auth = useAuth()
  const here = useFeatureFlag('workspace')
  return auth?.journalWorkspaceEnabled === true && here
}
