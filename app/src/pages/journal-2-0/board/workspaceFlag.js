// Is the Journal workspace (boards of widgets) on for this viewer? Two answers, both needed:
// the server's (`journal_workspace_enabled` on the auth payload: JOURNAL_WORKSPACE_ENABLED =
// 1 for everyone, admin for admins only, anything else off) and this browser's kill switch
// (`window.__uctJ2Feature('workspace', false)` hides it at once, with no deploy).
import { useAuth } from '../../../context/AuthContext'
import { useFeatureFlag } from '../featureFlags'

export const BOARDS_PATH = '/journal/boards'
export const BOARDS_NAV = Object.freeze({ to: BOARDS_PATH, label: 'Boards', icon: 'board' })

export function useJournalWorkspace() {
  const auth = useAuth()
  const here = useFeatureFlag('workspace')
  return auth?.journalWorkspaceEnabled === true && here
}

// The Journal's section list with Boards after Today while the workspace is on; the list as given otherwise.
export const withBoards = (nav, on) => (on ? [nav[0], BOARDS_NAV, ...nav.slice(1)] : nav)
