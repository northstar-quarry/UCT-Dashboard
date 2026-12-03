// app/src/components/chart/builder/studio/scriptLane.js
//
// ⭐ (review of #3762, L11) IS CHANGING A SCRIPT BY ASKING OPEN TO THIS ACCOUNT? Read once per tab from
// `GET /api/user-definitions/script-lane` (`script_conversation.server_open`, the door's own check), so a member whose
// lane is closed is told so beside the composer up front, instead of every follow-up about a script being refused.
// A failed read answers null (unknown): nothing is said, and the door still refuses by name.

import { useEffect, useState } from 'react'

export const SCRIPT_LANE_PATH = '/api/user-definitions/script-lane'
export const SCRIPT_LANE_CLOSED_NOTE = 'Changing a script by asking is not open on this account yet, so a message about '
  + 'the script above will not change it. Open it in its editor to change it by hand, or start a new indicator.'

let _read = null

/** ⛔ (TERM-033) The answer when the lane could not be read (a network error, a refused or unreadable reply): UNKNOWN,
 *  said as such, never `false`. Nothing is told beside the composer, the door still refuses by name, and the next want
 *  asks again (readScriptLane drops an unknown answer). Named so the failure is an outcome, not a swallowed error. */
export const LANE_UNKNOWN = null

/** The server's answer: true, false, or null when it could not be read. One read per tab. */
export function readScriptLane(fetchFn = (typeof fetch === 'function' ? fetch : null)) {
  if (_read) return _read
  if (!fetchFn) return Promise.resolve(null)
  _read = Promise.resolve()
    .then(() => fetchFn(SCRIPT_LANE_PATH, { credentials: 'include', cache: 'no-store' }))
    .then((r) => (r && r.ok ? r.json() : LANE_UNKNOWN))
    .then((d) => (d && typeof d.open === 'boolean' ? d.open : LANE_UNKNOWN))
    .catch(() => LANE_UNKNOWN)
    .then((open) => { if (open === LANE_UNKNOWN) _read = null; return open })   // an unread answer is asked again next time
  return _read
}

/** Tests only. */
export function resetScriptLaneForTests() { _read = null }

/** ⭐ The lane's state while `wanted` (a script is the conversation's working artifact): true, false or null. */
export function useScriptLaneOpen(wanted) {
  const [open, setOpen] = useState(null)
  useEffect(() => {
    if (!wanted) return undefined
    let live = true
    readScriptLane().then((v) => { if (live) setOpen(v) })
    return () => { live = false }
  }, [wanted])
  return wanted ? open : null
}
