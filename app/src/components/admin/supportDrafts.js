// The owner's half-written replies in the Support inbox, kept on this device (2026-12-26).
//
// Escape, a click on the dimmed page or the X closes the conversation drawer, and the words in its box used to go
// with it. They are kept here instead, per conversation: the words, whether they are a reply or an internal note,
// and the "Close as" choice. Opening the conversation again puts them back; sending them clears them.
//
// ⛔ ONLY HIS OWN WORDS. Nothing a member wrote is stored here: no message, no picture, no name, no address.
// ⛔ ONE ACCOUNT'S. The store names the account it belongs to. A sign-out drops it (the window event AuthContext
//    fires), and so does a read or a write by any other account: a second admin on this browser never reads the
//    first one's words.
// One key, a module constant read straight off localStorage, so the persistence census can see it.
import { useMemo, useSyncExternalStore } from 'react'

export const DRAFTS_KEY = 'uct.admin.supportDrafts.v1'
/** context/AuthContext.jsx fires this on the window as someone signs out. components/help/reportDraft.js listens to
 *  the same name; supportDrafts.test.js holds the two equal. */
export const SIGNED_OUT_EVENT = 'uct:signed-out'
/** The newest this many are kept, and no draft is longer than this. */
export const MAX_DRAFTS = 40
export const MAX_DRAFT_CHARS = 20000

const CONVERSATION_ID = /^[A-Za-z0-9-]{1,64}$/
const MODES = new Set(['reply', 'note'])
const OUTCOMES = new Set(['', 'fixed', 'answered', 'planned', 'not_planned'])
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key)
const ownerName = (owner) => (owner == null || owner === '' ? '' : String(owner))

// Who is showing a "Draft" mark: told when WHICH conversations have a draft changes, here or in another tab. (Not on
// every letter typed into a draft that is already kept: the list behind the drawer has nothing new to draw.)
let version = 0
const readers = new Set()
function changed() {
  version += 1
  readers.forEach((fn) => { try { fn() } catch { /* one reader never stops the rest */ } })
}
function onStorage(e) { if (e.key === DRAFTS_KEY || e.key == null) changed() }
function subscribe(fn) {
  readers.add(fn)
  if (readers.size === 1 && typeof window !== 'undefined') window.addEventListener('storage', onStorage)
  return () => {
    readers.delete(fn)
    if (readers.size === 0 && typeof window !== 'undefined') window.removeEventListener('storage', onStorage)
  }
}

function readStore() {
  try {
    const raw = localStorage.getItem(DRAFTS_KEY)
    const store = raw ? JSON.parse(raw) : null
    if (store && typeof store === 'object' && typeof store.owner === 'string' && store.owner
      && store.drafts && typeof store.drafts === 'object' && !Array.isArray(store.drafts)) return store
  } catch { /* blocked or unreadable: there are no drafts */ }
  return null
}

function writeStore(store, idsChanged) {
  try {
    if (Object.keys(store.drafts).length === 0) localStorage.removeItem(DRAFTS_KEY)
    else localStorage.setItem(DRAFTS_KEY, JSON.stringify(store))
  } catch { /* blocked or full: the words live only as long as the drawer is open */ }
  if (idsChanged) changed()
}

/** The store as `owner` may use it. One that belongs to another account is removed on the spot (quietly: this can
 *  run while a page is drawing). null when nobody is named. */
function storeFor(owner) {
  const name = ownerName(owner)
  if (!name) return null
  const store = readStore()
  if (store && store.owner === name) return store
  if (store) { try { localStorage.removeItem(DRAFTS_KEY) } catch { /* */ } }
  return { owner: name, drafts: {} }
}

function clean(d) {
  if (!d || typeof d !== 'object' || typeof d.text !== 'string' || !d.text.trim()) return null
  return { text: d.text, mode: MODES.has(d.mode) ? d.mode : 'reply', outcome: OUTCOMES.has(d.outcome) ? d.outcome : '' }
}

/** What `owner` was writing in this conversation: { text, mode, outcome }, or null. */
export function readDraft(owner, conversationId) {
  const id = String(conversationId || '')
  const store = storeFor(owner)
  return store && has(store.drafts, id) ? clean(store.drafts[id]) : null
}

/** Keep what the box holds. A box with no words in it is no draft: any kept one is cleared. True when one is kept. */
export function saveDraft(owner, conversationId, draft) {
  const id = String(conversationId || '')
  const store = storeFor(owner)
  if (!store || !CONVERSATION_ID.test(id)) return false
  const next = clean({ ...draft, text: typeof draft?.text === 'string' ? draft.text.slice(0, MAX_DRAFT_CHARS) : '' })
  const kept = has(store.drafts, id) ? store.drafts[id] : null
  if (!next) {
    if (kept) { delete store.drafts[id]; writeStore(store, true) }
    return false
  }
  // The same words again (a drawer that has just opened on its own draft): nothing to write.
  if (kept && kept.text === next.text && kept.mode === next.mode && kept.outcome === next.outcome) return true
  store.drafts[id] = { ...next, at: Date.now() }
  const ids = Object.keys(store.drafts)
  if (ids.length > MAX_DRAFTS) {
    ids.sort((a, b) => (Number(store.drafts[a]?.at) || 0) - (Number(store.drafts[b]?.at) || 0))
      .slice(0, ids.length - MAX_DRAFTS).forEach((old) => { delete store.drafts[old] })
  }
  writeStore(store, !kept || ids.length > MAX_DRAFTS)
  return true
}

/** It was sent: the draft goes. */
export function clearDraft(owner, conversationId) {
  const id = String(conversationId || '')
  const store = storeFor(owner)
  if (!store || !has(store.drafts, id)) return
  delete store.drafts[id]
  writeStore(store, true)
}

/** Every draft goes: a sign-out. */
export function clearAllDrafts() {
  try { localStorage.removeItem(DRAFTS_KEY) } catch { /* */ }
  changed()
}

/** The conversations `owner` has a draft in. */
export function draftIds(owner) {
  const store = storeFor(owner)
  return store ? Object.keys(store.drafts).filter((id) => clean(store.drafts[id])) : []
}

/** The same, as a Set that is drawn again when a draft is kept or cleared. */
export function useDraftIds(owner) {
  const seen = useSyncExternalStore(subscribe, () => version, () => version)
  return useMemo(() => new Set(draftIds(owner)), [owner, seen])
}

if (typeof window !== 'undefined') window.addEventListener(SIGNED_OUT_EVENT, clearAllDrafts)
