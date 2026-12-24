// Is the Screener workspace on for this viewer? The server's answer: `screener_workspace_enabled`
// on the auth payload (SCREENER_WORKSPACE_ENABLED = 1 for everyone, admin for admins only, anything
// else off).
import { useContext } from 'react'
import { AuthContext } from '../../../context/AuthContext'

export const useScreenerWorkspaceFlag = () => useContext(AuthContext)?.screenerWorkspaceEnabled === true
