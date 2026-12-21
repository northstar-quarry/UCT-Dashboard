// Why this device was signed out, when the server says (Lane X12, owner decision D2, 2026-12-20).
//
// One account keeps one session per KIND of device: the desktop app, a web browser, the phone/tablet app. A second
// browser signing in signs the first one out (api/services/session_guard.py), and the first browser's next
// /api/auth/me answers 401 with `{code: 'signed_out_elsewhere', by}`. The sign-in page then says so, instead of the
// member landing on a bare sign-in form with no idea why (and signing back in, which signs the other one out: the loop).
const KEY = 'uct-signed-out-reason'

const PLACE = { web: 'another web browser', desktop_app: 'the desktop app', phone_app: 'the phone or tablet app' }

/** Called with a 401 Response from /api/auth/me. Reads a clone, never the caller's body. Never throws. */
export async function noteSignedOutReason(res) {
  try {
    const body = await res.clone().json()
    const d = body?.detail
    if (!d || typeof d !== 'object' || d.code !== 'signed_out_elsewhere') return
    sessionStorage.setItem(KEY, JSON.stringify({ reason: d.reason || '', by: d.by || '' }))
  } catch { /* no body, no storage: say nothing */ }
}

/** The sentence for the sign-in page, read once. */
export function takeSignedOutReason() {
  let v = null
  try { v = JSON.parse(sessionStorage.getItem(KEY) || 'null'); sessionStorage.removeItem(KEY) } catch { v = null }
  if (!v) return ''
  if (v.reason === 'sharing_alarm') {
    return 'You were signed out on this device because this account signed in from too many places. Sign in again to continue.'
  }
  const where = PLACE[v.by] || 'another device'
  return `You were signed out here because this account signed in on ${where}. One web browser, the desktop app and `
    + 'two phone or tablet apps can be signed in at the same time. Sign in again to use this one; '
    + 'you can see every signed-in device in Settings.'
}
