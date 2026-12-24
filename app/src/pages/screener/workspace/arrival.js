// A link that opens a screen here: a screen in the address (`?s=`, what the page before this one wrote
// there) or a shared one (`?screen=`). It opens in the board's first Results widget as a VISIT: nothing
// the member kept is replaced until they change something in it, and then the address is cleared.
// (`?savedScreen=`, the command bar's `S:<id>`, is the member opening a screen of their own: the page
// opens it as if it were picked from the menu.)
import { SPEC_PARAM, decodeSpec, encodeSpec } from '../shell/specUrl'
import { SHARED_SCREEN_PARAM, sharedScreenReadUrl } from '../screenShareLink'

const PARAMS = [SPEC_PARAM, SHARED_SCREEN_PARAM]

/** null | { state } (ready) | { wait: () => Promise<{ spec, screen } | null> }: null when it was removed; it rejects
 *  when it could not be read, which is not the same thing to say. */
export function readArrival(search = window.location.search) {
  const q = new URLSearchParams(search)
  const state = decodeSpec(q.get(SPEC_PARAM))
  if (state) return { state }
  const token = q.get(SHARED_SCREEN_PARAM)
  return token ? { wait: async () => {
    const r = await fetch(sharedScreenReadUrl(token))
    if (r.status === 404) return null
    if (!r.ok) throw new Error(`shared screen ${r.status}`)
    const rec = await r.json()
    return rec?.spec ? { spec: rec.spec, screen: null } : null
  } } : null
}

/** One of the member's own saved screens, by id. Rejects when it is not there. */
export async function savedScreen(id) {
  const r = await fetch('/api/screener/saved-screens', { credentials: 'include' })
  if (!r.ok) throw new Error(`saved screens ${r.status}`)
  const rec = ((await r.json())?.saved || []).find(x => String(x.id) === String(id))
  if (!rec?.spec) throw new Error(`saved screen ${id} not found`)
  return rec
}

/** Put a screen in the address for the scan builder to open on, and answer what was put there. */
export function handToBuilder(state) {
  const url = new URL(window.location.href)
  PARAMS.forEach(k => url.searchParams.delete(k))
  const sent = state ? encodeSpec(state) : ''
  if (sent) url.searchParams.set(SPEC_PARAM, sent)
  window.history.replaceState(window.history.state, '', url)
  return sent || ''
}

/** What the member brings back from it: a visit, or null when the screen is the one they went in with. */
export function backFromBuilder(sent) {
  const now = new URLSearchParams(window.location.search).get(SPEC_PARAM) || ''
  if (now && now !== sent) return readArrival()
  clearArrivalFromAddress()
  return null
}

export function clearArrivalFromAddress() {
  const url = new URL(window.location.href)
  if (!PARAMS.some(k => url.searchParams.has(k))) return
  PARAMS.forEach(k => url.searchParams.delete(k))
  window.history.replaceState(window.history.state, '', url)
}
