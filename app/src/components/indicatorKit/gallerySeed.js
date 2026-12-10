// ⭐⭐ (2026-12-10) WHICH HOUSE GALLERY ENTRY THE BOX HOLDS. The library's "Open in Create Indicator" places an entry's
// prompt in the Create Indicator box and remembers the entry's id here (this tab only). When the member sends that
// prompt UNEDITED on a fresh conversation, the request names the entry (`gallery_id`) and the door answers with the
// entry's verified build (`api/services/house_gallery_builds.py`) instead of a fresh model sample. The id is the
// library's own, never inferred from the text: an edited ask, or any other ask, carries none and is built live.
const KEY = 'uct.house-gallery-seed'
export const GALLERY_SEED_TTL_MS = 30 * 60 * 1000
const ID = /^[a-z0-9][a-z0-9-]{1,47}$/

function store() {
  try { return typeof sessionStorage !== 'undefined' ? sessionStorage : null } catch { return null }
}

/** Remember the entry whose prompt the library just placed in the box. */
export function rememberGallerySeed(id, prompt, { now = Date.now() } = {}) {
  if (typeof id !== 'string' || !ID.test(id) || typeof prompt !== 'string' || !prompt.trim()) return false
  try { store()?.setItem(KEY, JSON.stringify({ id, prompt, at: now })); return true } catch { return false }
}

/** The entry id to send with ``message``: only when it is the placed prompt, unedited, on a fresh conversation
 *  (no working definition, no carried script), within the TTL. Else null. */
export function galleryIdFor(message, state, { now = Date.now(), script = null } = {}) {
  let held = null
  try { held = JSON.parse(store()?.getItem(KEY) || 'null') } catch { held = null }
  if (!held || typeof held.id !== 'string' || !ID.test(held.id) || typeof held.prompt !== 'string') return null
  if (!Number.isFinite(held.at) || now - held.at < 0 || now - held.at > GALLERY_SEED_TTL_MS) return null
  if (String(message || '').trim() !== held.prompt.trim()) return null
  if ((state && state.working) || script) return null
  return held.id
}
