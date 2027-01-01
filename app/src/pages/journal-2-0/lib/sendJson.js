// The one way the Journal sends a change to the server. What the server says went wrong travels on the error, for the log and
// for a caller that can act on it (`status`); the sentence a member reads is always the page's own (rawErrorSurface.test.js).
// `notNow`: nothing went wrong, the member was asked whether AI may read it and said "Not now".
import { isNotNow } from '../../../lib/aiConsent'

export async function sendJson(url, method = 'POST', body = undefined, more = undefined) {
  const res = await fetch(url, {
    ...more,
    method,
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) {
    let said = null
    try { said = (await res.json())?.detail } catch { /* not JSON: a proxy's error page */ }
    const error = new Error(typeof said === 'string' && said ? said : String(res.status))
    error.status = res.status
    error.notNow = isNotNow(said)
    throw error
  }
  return res.json()
}
