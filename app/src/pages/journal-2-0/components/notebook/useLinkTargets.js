import { useEffect, useState } from 'react'
import { noteLinkTargetUnread, requestNoteLinkTarget, subscribeNoteLinkTargets } from '../../lib/noteLinkTargetsBatch'

/** The notes behind these ids: `{ id, target, unread }`, where target is undefined while it is asked for, null when the note is gone;
 *  `unread`: the last time it was asked for that failed (it is asked again by itself). */
export default function useLinkTargets(ids) {
  const [, bump] = useState(0)
  useEffect(() => subscribeNoteLinkTargets(() => bump((n) => n + 1)), [])
  return ids.map((id) => ({ id, target: requestNoteLinkTarget(id), unread: noteLinkTargetUnread(id) }))
}
