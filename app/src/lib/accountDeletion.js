// Self-serve account deletion, client side (iOS app program PR-7b; App Store Guideline 5.1.1(v)).
// One status read for the page, Settings, the no-access screen and the site banner.

export const SENTENCE = 'delete my account'

/** "January 18, 2027" for an ISO time, in UTC (the day the server and the email name). */
export function deletionDate(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

/** The sentence every surface shows once a deletion is scheduled. */
export function scheduledCopy(iso) {
  return `Your account and data will be permanently deleted on ${deletionDate(iso)}. ` +
    'Your subscription is cancelled now and won\u2019t renew. You can cancel the deletion until then by signing in.'
}

/** GET /api/auth/delete-account/status -> {enabled, grace_days, totp_enabled, request} | null. */
export async function fetchDeletionStatus() {
  try {
    const r = await fetch('/api/auth/delete-account/status', { credentials: 'include' })
    return r.ok ? await r.json() : null
  } catch {
    return null
  }
}

async function post(url, body) {
  const r = await fetch(url, {
    method: 'POST', credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) {
    const e = new Error(typeof data.detail === 'string' ? data.detail : 'Something went wrong. Nothing was deleted.')
    e.status = r.status
    throw e
  }
  return data
}

/** Self-serve when the flag is on; the support-ticket request otherwise (the server forwards). */
export function requestDeletion({ selfServe, password, totpCode, reason }) {
  const body = { password, reason: (reason || '').trim(), confirmation: SENTENCE }
  if (selfServe) return post('/api/auth/delete-account', { ...body, totp_code: totpCode || null })
  return post('/api/auth/request-deletion', body)
}

export function cancelDeletion() {
  return post('/api/auth/delete-account/cancel')
}
