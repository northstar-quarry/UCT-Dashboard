// "Notice to members" (MemberNotice.jsx): its route and the one sentence it works out. Apart from the card so the
// card's file exports the card only.
import { parseServerTime } from '../../lib/serverTime'

export const NOTICE_URL = '/api/auth/admin/support/notice'

/** When a notice clears itself, in words: "in 22 hours", "in 40 minutes", "in a moment". */
export function clearsIn(expiresAt, now = Date.now()) {
  const at = parseServerTime(expiresAt)
  const ms = at ? at.getTime() - now : NaN
  if (!Number.isFinite(ms) || ms <= 60_000) return 'in a moment'
  const minutes = Math.round(ms / 60_000)
  if (minutes < 90) return `in ${minutes} minutes`
  const hours = Math.round(minutes / 60)
  return `in ${hours} hours`
}
