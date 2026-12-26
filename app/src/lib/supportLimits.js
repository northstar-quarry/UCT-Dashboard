// What a member may send to support in one go, and what to say when the server refuses it.
//
// ⛔ ONE FACT IN TWO FILES. The server's limits are SUPPORT_SUBJECT_MAX and SUPPORT_MESSAGE_MAX in
// api/routers/auth.py, and it refuses anything longer with a sentence instead of cutting it (a cut message reads to
// the member as sent in full). The boxes stop at the same length, so a member never types something the server
// will refuse. tests/test_support_conversation.py reads this file beside the router: change one without the other
// and it fails.
export const SUPPORT_SUBJECT_MAX = 200
export const SUPPORT_MESSAGE_MAX = 5000

export const TOO_MANY_LINE = 'You’ve sent a lot in the last hour. Give it a little while, then try again.'

/** What to tell a member whose message the server refused, or '' when the server gave no reason of its own (the
 *  caller then says it didn't send). A limit is not a connection problem, and saying it is one sends the member to
 *  check the wrong thing. */
export async function refusalLine(res) {
  if (!res) return ''
  if (res.status === 429) return TOO_MANY_LINE
  if (res.status !== 400 && res.status !== 413) return ''
  let body = null
  try { body = await res.json() } catch { /* not JSON: no reason to give */ }
  const detail = typeof body?.detail === 'string' ? body.detail.trim() : ''
  if (!detail) return ''
  return /[.!?]$/.test(detail) ? detail : `${detail}.`
}
