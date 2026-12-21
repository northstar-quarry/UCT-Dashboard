// app/src/lib/serverDrafts.js — the member's unsaved words, kept on the server per device (Lane X13, 2026-12-20).
//
// THE GAP. A note's words reach the server through the editor's own autosave. Until that save lands, and whenever it
// cannot (a refused save, a conflict, a tab closed or crashed inside the window), they lived only in this browser's
// crash draft, so a draft started on the desktop could not be continued on the phone. The same for the widget being
// built. This module mirrors those local drafts to `/api/me/drafts` (api/services/member_drafts.py).
//
// THE RULES:
//   * ONE ROW PER DEVICE. This browser names itself by a random id (`DEVICE_KEY`) and only ever writes its own row, so
//     two devices never overwrite each other's words; a reader takes the newest row and the editor OFFERS it through
//     its existing recovery decision (never applied, a Restore is sent on the revision the words were typed on).
//   * The local draft stays the device's own copy: this module never removes a local key.
//   * Only for the account that owns this browser's member data (`ownerIs`, the #5560 vault rule): a page whose live
//     keys belong to nobody, or to another account, mirrors nothing and migrates nothing.
//   * Fire-and-forget: nothing here ever blocks typing or throws. A 404 (kill switch MEMBER_DRAFTS_ENABLED=0, or a note
//     that is not the member's) stops this page from mirroring until it reloads.
//   * ⚡ Lazy: the note editor imports this only when a draft outlives its save window, or a note opens signed in
//     (Notebook first-open byte budget).

import { ownerIs } from './persistence/memberOwner'

export const DEVICE_KEY = 'uct.drafts.device'
const MIGRATED_PREFIX = 'uct.drafts.migrated.v1:'
const NOTE_DRAFT_PREFIX = 'uct.j2.notedraft.'
const BASE = '/api/me/drafts'

let off = false                          // the server said 404 to the whole door: stop until the page reloads
let failures = 0                         // mirror writes that failed in this page (the local draft still holds the words)
const revs = new Map()                   // `${kind}:${key}` -> the rev this device's last write got
const inflight = new Map()               // `${kind}:${key}` -> the write promise (a settle waits for it)

const rnd = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`

/** This browser's device id (random, kept; not a member key: it names the device, never the account). */
export function deviceId() {
  try {
    let id = localStorage.getItem(DEVICE_KEY)
    if (!id || !/^[A-Za-z0-9_-]{6,64}$/.test(id)) {
      id = `d${rnd()}`.slice(0, 40)
      localStorage.setItem(DEVICE_KEY, id)
    }
    return id
  } catch {
    return null
  }
}

/** May this page mirror for `uid`? Signed in, and this browser's member data is theirs. */
export function canSync(uid) {
  return !off && uid != null && ownerIs(uid) && typeof fetch === 'function'
}

const url = (kind, key) => `${BASE}/${encodeURIComponent(kind)}/${encodeURIComponent(key)}`

/** Keep this device's draft on the server. `payload` is an object or the JSON string the local draft holds. Resolves
 *  `{stored, rev}` or null (never rejects). */
export function pushDraft(uid, kind, key, payload, clientAt = Date.now()) {
  if (!canSync(uid) || !key) return Promise.resolve(null)
  let body = payload
  if (typeof body === 'string') { try { body = JSON.parse(body) } catch { return Promise.resolve(null) } }
  const device = deviceId()
  if (!device || !body || typeof body !== 'object') return Promise.resolve(null)
  const k = `${kind}:${key}`
  // A failed mirror is not an error to show: the local crash draft is still the record on this device, and the next
  // keystroke mirrors again. So a failure resolves null (counted in `failures` for tests and debugging), never throws.
  const p = (async () => {
    try {
      const r = await fetch(url(kind, key), {
        method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device, payload: body, clientAt }),
      })
      if (!r || !r.ok) {
        // The kill switch answers a bare 404 ("Not found"); a note that is not the member's says so in words.
        if (r && r.status === 404) {
          let e = null
          try { e = await r.json() } catch { e = null }
          if (!e || e.detail === 'Not found') off = true
        }
        return null
      }
      const d = await r.json()
      if (d && Number.isInteger(d.rev)) revs.set(k, d.rev)
      else revs.delete(k)
      return d
    } catch {
      failures += 1
      return null
    }
  })()
  inflight.set(k, p)
  p.finally(() => { if (inflight.get(k) === p) inflight.delete(k) })
  return p
}

/** The draft's words settled (saved into the note, restored, discarded). `device`: whose row; default this one.
 *  Removes this device's row only up to the revision its last write got, so a settle never removes newer words. */
export async function settleDraft(uid, kind, key, device = null) {
  if (!canSync(uid) || !key) return false
  const mine = deviceId()
  const who = device || mine
  if (!who) return false
  const k = `${kind}:${key}`
  if (who === mine) { const w = inflight.get(k); if (w) await w }
  const rev = who === mine ? revs.get(k) : null
  const q = `?device=${encodeURIComponent(who)}${Number.isInteger(rev) ? `&rev=${rev}` : ''}`
  try {
    const r = await fetch(`${url(kind, key)}${q}`, { method: 'DELETE', credentials: 'include' })
    if (who === mine) revs.delete(k)
    return !!(r && r.ok)
  } catch { return false }
}

/** Did this page write a row for (kind, key) that has not settled? */
export const hasPushed = (kind, key) => revs.has(`${kind}:${key}`) || inflight.has(`${kind}:${key}`)

/** The newest draft for (kind, key) from any of the member's devices: `{payload, device, rev, clientAt, src,
 *  updatedAt, mine}` or null. Bounded by `timeoutMs`: a slow server never holds up the editor's decision. */
export async function readDraft(uid, kind, key, { timeoutMs = 1500 } = {}) {
  if (!canSync(uid) || !key) return null
  const ctl = typeof AbortController === 'function' ? new AbortController() : null
  const timer = setTimeout(() => ctl?.abort(), timeoutMs)
  try {
    const r = await fetch(url(kind, key), { credentials: 'include', ...(ctl ? { signal: ctl.signal } : {}) })
    if (!r || !r.ok) return null
    const d = await r.json()
    if (!d || typeof d !== 'object' || !d.payload || typeof d.payload !== 'object') return null
    return { ...d, mine: d.device === deviceId() }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** ONCE per account per device: this browser's existing note crash drafts go up to the server, so the member's
 *  phone can offer them. Only while the account owns this browser's member data (the vault rule), and the server
 *  refuses a note that is not theirs and does not keep words the note already holds. Never removes a local key. */
export async function migrateLocalNoteDrafts(uid) {
  if (!canSync(uid)) return 0
  const mark = `${MIGRATED_PREFIX}${uid}`
  try { if (localStorage.getItem(mark)) return 0 } catch { return 0 }
  const keys = []
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i)
      if (k && k.startsWith(NOTE_DRAFT_PREFIX)) keys.push(k)
    }
  } catch { return 0 }
  let sent = 0
  for (const k of keys.slice(0, 100)) {
    const noteId = k.slice(NOTE_DRAFT_PREFIX.length)
    let raw = null
    try { raw = localStorage.getItem(NOTE_DRAFT_PREFIX + noteId) } catch { raw = null }
    if (!raw) continue
    let at = Date.now()
    try { const d = JSON.parse(raw); if (Number.isFinite(d?.savedAt)) at = d.savedAt } catch { continue }
    const res = await pushDraft(uid, 'note', noteId, raw, at)
    if (res) sent += 1
  }
  if (!off) { try { localStorage.setItem(mark, String(Date.now())) } catch { /* next page tries again */ } }
  return sent
}

/** Tests only. */
export function __resetServerDrafts() { off = false; failures = 0; revs.clear(); inflight.clear() }
export const __serverDraftFailures = () => failures
