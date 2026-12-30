/**
 * Wave D (Internal Links / Backlinks) — micro-batches per-id lookups from
 * every mounted `noteLink` node view into as few `GET
 * /api/j2/notes/link-targets` requests as possible.
 *
 * Each `noteLink` node view is an INDEPENDENT React component instance with
 * no direct knowledge of its siblings, so a naive per-node `useSWR(noteId)`
 * would cost one request per DISTINCT id on the page (directive §37/§65: a
 * note with 20 different links must not fire 20 requests). Rather than
 * plumb a shared id list through editor storage, every node view calls
 * `requestNoteLinkTarget(id)`, which queues the id and fires ONE bulk
 * request per short window (`BATCH_WINDOW_MS`) covering every id that asked
 * within it — in practice, every noteLink on a freshly-opened note resolves
 * in one request.
 *
 * Module-level cache. `invalidateNoteLinkTarget(id)` is called from the
 * note save (useJ2Notes.js) and restore (useJ2NoteVersions.js) success
 * paths for the note whose OWN title/status just changed -- browser E2E
 * (Wave D closure pass) confirmed that without this, a note-link chip
 * elsewhere in the same tab kept showing a renamed/restored target's OLD
 * title until a full page reload, which is exactly the "connected research
 * feels stale after a rename" defect the closure pass was scoped to catch.
 * Any OTHER tab/session still resolves fresh on its own next page load
 * (the cache is per-tab, in-memory only) -- that residual gap is
 * unaffected by this fix and remains accepted.
 */

const BATCH_WINDOW_MS = 30

let pendingIds = new Set()
let timer = null
const cache = new Map() // id -> {title, status} | null (null = resolved-but-unavailable)
const listeners = new Set()
/** How long an id whose lookup failed waits before it is asked for again: longer each time in a row. */
export const RETRY_MS = [2_000, 8_000, 30_000, 60_000]
const failed = new Map() // id -> how many lookups of it failed in a row
const waits = new Set() // the timers of those waits

function notify() {
  for (const fn of listeners) fn()
}

function ask(id) {
  pendingIds.add(id)
  if (!timer) timer = setTimeout(flush, BATCH_WINDOW_MS)
}

/** ⛔ A lookup that failed says nothing about the notes. It was kept as "no such note", so one server restart turned every
 * link of an open note into "Note unavailable" until the page was loaded again (2026-12-28). It is asked for again by
 * itself, and no more once nothing on screen shows a link. */
function askLater(ids) {
  const wait = RETRY_MS[Math.min(Math.max(...ids.map((id) => failed.get(id) || 0)), RETRY_MS.length - 1)]
  for (const id of ids) failed.set(id, (failed.get(id) || 0) + 1)
  const t = setTimeout(() => {
    waits.delete(t)
    for (const id of ids) {
      if (cache.has(id)) continue
      if (listeners.size) ask(id)
      else failed.delete(id)
    }
  }, wait)
  waits.add(t)
}

function flush() {
  const ids = [...pendingIds]
  pendingIds = new Set()
  timer = null
  if (!ids.length) return
  const qs = ids.map(encodeURIComponent).join(',')
  fetch(`/api/j2/notes/link-targets?ids=${qs}`, { credentials: 'include' })
    .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json() })
    .then((body) => {
      const targets = body?.targets || {}
      for (const id of ids) { failed.delete(id); cache.set(id, targets[id] || null) }
    })
    .catch(() => askLater(ids))
    .finally(notify)
}

/** Returns the cached result for `id`: `undefined` (not yet resolved, still
 * loading/queued), `null` (resolved -- unavailable/foreign/nonexistent), or
 * `{title, status}`. Queues a fetch as a side effect on a cache miss --
 * call from render is fine (idempotent: re-queuing an already-pending id is
 * a no-op via the Set). */
export function requestNoteLinkTarget(id) {
  if (!id) return null
  if (cache.has(id)) return cache.get(id)
  if (!failed.has(id)) ask(id)          // one that failed is asked for again by its own timer
  return undefined
}

/** Its last lookup failed: the note may well be there, only its title is not known. */
export const noteLinkTargetUnread = (id) => failed.has(id)

/** Subscribe to "a batch resolved" — returns an unsubscribe fn. */
export function subscribeNoteLinkTargets(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Evict `id` from the cache and notify subscribers -- the next render of
 * any mounted noteLink pointing at this id sees a cache miss and re-queues
 * a fresh fetch (same path as a first-ever lookup). A no-op when `id` was
 * never cached (nothing to evict, nothing subscribed needs to know). */
export function invalidateNoteLinkTarget(id) {
  if (!id || !cache.has(id)) return
  cache.delete(id)
  notify()
}

/** Test-only: reset all module state between test files/cases. */
export function _resetNoteLinkTargetsBatchForTests() {
  pendingIds = new Set()
  if (timer) clearTimeout(timer)
  timer = null
  for (const t of waits) clearTimeout(t)
  waits.clear()
  failed.clear()
  cache.clear()
  listeners.clear()
}
