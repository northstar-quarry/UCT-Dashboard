// ⭐⭐ (2026-11-28, the speed rig's list-switch pass: a list made after the page loaded opened with "0 stocks" for 3 s and
// more) A WRITE TO A WATCHLIST IS WRITTEN INTO EVERY CACHED /api/watchlists READ AT ONCE, from the server's own answer.
//
// The member's lists are read under several SWR keys: the full read with items ('/api/watchlists', the open list's rows,
// pages/Watchlists.jsx) and the slim reads with counts only ('/api/watchlists?include_items=0...', the library rail and
// pickers). A list created from the rail was in the rail's (revalidated) read but not in the full read the widget draws
// its rows from, which waited for its 60 s refresh: the switch to it showed an empty list. Now a create, an added item and
// a removed item update every one of those reads in the same task, shaped as each read is (items, or a count), with no
// refetch; the revalidation that follows (each caller's own) only confirms it.
import { mutate as swrMutateRaw } from 'swr'

// a cache write never breaks the member's write that triggered it (an SWR build without the global mutate, a test
// double): it is a no-op then, and each caller's own revalidation still reads the list
const swrMutate = (...a) => { try { return Promise.resolve(swrMutateRaw(...a)).catch(() => {}) } catch { return Promise.resolve() } }

/** A cached read of the member's list OF LISTS (not one list, not the public / prebuilt directories). */
export const isListsKey = (k) => typeof k === 'string' && (k === '/api/watchlists' || k.startsWith('/api/watchlists?'))
const slimKey = (k) => /[?&]include_items=(0|false)\b/.test(k)

const shapeFor = (key, list) => {
  if (!slimKey(key)) return { ...list, items: Array.isArray(list.items) ? list.items : [] }
  const { items, ...rest } = list
  return { ...rest, item_count: Array.isArray(items) ? items.length : (rest.item_count ?? 0) }
}

/** A list the server just created (its POST answer): in every cached read at once, shaped as that read is. */
export function writeListIntoCaches(list) {
  if (!list || list.id == null) return Promise.resolve()
  const sid = String(list.id)
  return Promise.all([
    swrMutate((k) => isListsKey(k) && !slimKey(k), (data) => upsert(data, sid, shapeFor('/api/watchlists', list)), { revalidate: false }),
    swrMutate((k) => isListsKey(k) && slimKey(k), (data) => upsert(data, sid, shapeFor('/api/watchlists?include_items=0', list)), { revalidate: false }),
  ]).catch(() => {})
}

function upsert(data, sid, row) {
  if (!Array.isArray(data)) return data
  const i = data.findIndex((w) => w && String(w.id) === sid)
  if (i < 0) return [...data, row]
  const next = data.slice()
  next[i] = { ...data[i], ...row }
  return next
}

/** An item the server just added (its POST answer: {id, sym, notes, duplicate}) to list `listId`, everywhere at once. */
export function addItemInCaches(listId, item) {
  if (listId == null || !item || !item.sym || item.duplicate) return Promise.resolve()
  const row = { id: item.id ?? null, sym: String(item.sym).toUpperCase(), notes: item.notes || '' }
  return Promise.all([
    swrMutate((k) => isListsKey(k) && !slimKey(k), (data) => mapList(data, listId, (w) => {
      const items = Array.isArray(w.items) ? w.items : []
      if (items.some((x) => x && x.sym === row.sym)) return w
      return { ...w, items: [...items, row] }
    }), { revalidate: false }),
    swrMutate((k) => isListsKey(k) && slimKey(k), (data) => mapList(data, listId, (w) => ({ ...w, item_count: (Number(w.item_count) || 0) + 1 })), { revalidate: false }),
  ]).catch(() => {})
}

/** An item removed from list `listId` (by its id), everywhere at once. */
export function removeItemInCaches(listId, itemId) {
  if (listId == null || itemId == null) return Promise.resolve()
  let removed = false
  return Promise.all([
    swrMutate((k) => isListsKey(k) && !slimKey(k), (data) => mapList(data, listId, (w) => {
      const items = Array.isArray(w.items) ? w.items : []
      const next = items.filter((x) => !(x && String(x.id) === String(itemId)))
      if (next.length !== items.length) removed = true
      return next.length === items.length ? w : { ...w, items: next }
    }), { revalidate: false }),
  ]).then(() => (removed ? swrMutate((k) => isListsKey(k) && slimKey(k), (data) => mapList(data, listId, (w) => ({ ...w, item_count: Math.max(0, (Number(w.item_count) || 0) - 1) })), { revalidate: false }) : null)).catch(() => {})
}

function mapList(data, listId, fn) {
  if (!Array.isArray(data)) return data
  const sid = String(listId)
  let changed = false
  const out = data.map((w) => {
    if (!w || String(w.id) !== sid) return w
    const n = fn(w)
    if (n !== w) changed = true
    return n
  })
  return changed ? out : data
}

export const __forTests = { shapeFor, slimKey }
