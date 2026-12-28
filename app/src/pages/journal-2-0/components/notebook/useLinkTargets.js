import { useEffect, useState } from 'react'
import { requestNoteLinkTarget, subscribeNoteLinkTargets } from '../../lib/noteLinkTargetsBatch'

/** The notes behind these ids: `{ id, target }`, where target is undefined while it is asked for, null when the note is gone. */
export default function useLinkTargets(ids) {
  const [, bump] = useState(0)
  useEffect(() => subscribeNoteLinkTargets(() => bump((n) => n + 1)), [])
  return ids.map((id) => ({ id, target: requestNoteLinkTarget(id) }))
}
