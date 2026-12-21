// The phone app's push registration, from the page's side (iOS PR-8/PR-9). Server: /api/app/push/*.
import { getPushToken } from './nativeBridge'

/**
 * Sign-out on a phone: this iPhone stops receiving the member's alerts (uct-ios
 * docs/server-endpoints.md: the page unregisters on sign-out, while the cookie still works). A
 * no-op in a browser, on a shell without `native-push`, before Apple gave a token, and while the
 * server channel is dark (404). Never throws. (getPushToken is itself `native-push`-gated: one guard.)
 */
export async function unregisterThisDevice(fetchImpl = fetch) {
  try {
    const tok = await getPushToken()
    if (!tok?.value) return false
    const r = await fetchImpl('/api/app/push/unregister', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: tok.value }),
    })
    return !!r?.ok
  } catch {
    return false
  }
}
