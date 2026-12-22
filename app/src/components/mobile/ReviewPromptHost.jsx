import { useEffect } from 'react'
import { useAuth } from '../../context/AuthContext'
import { endAppSession, noteAppSession } from '../../lib/reviewPrompt'

/** The phone app's rating-prompt bookkeeping (lib/reviewPrompt.js): counts the days a signed-in member opens the app.
 *  Mounted by Layout only in a shell with the `store-review` capability, lazily, so it is never first-open bytes. */
export default function ReviewPromptHost() {
  const { user } = useAuth()
  const id = user?.id ?? null
  useEffect(() => {
    if (id == null) return undefined
    noteAppSession(id)
    return () => endAppSession()
  }, [id])
  return null
}
