// app/src/alerts2/alertSounds.js — Alerts v2: every sound an alert can play, built-in or the member's own.
//
// Built-ins are the ten synthesized tones (utils/alertSound.js). A member's own sounds — recorded with the
// microphone or uploaded — are audio blobs keyed `mine:<id>`, kept in TWO places (round 10, 2026-12-28):
//   · the server (`/api/alert-sounds`, api/routers/alert_sounds.py), the member's copy on every device;
//   · this browser's IndexedDB (`uct-alert-sounds`), so a sound plays at once and offline.
// A sound saved before the server kept them is moved up the first time the list is read (same id, so every alert and
// template that names it still does). A sound only the server has (recorded on another device) is listed and played
// from the server. Every server call is best-effort: the local copy is never held up by it.
import { ALERT_SOUNDS, playAlertSound, setAlertVolume } from '../utils/alertSound'

export const NO_SOUND = 'none'
const DB = 'uct-alert-sounds'
const STORE = 'sounds'
export const MAX_SECONDS = 8
export const MAX_BYTES = 2 * 1024 * 1024

export const BUILT_IN_GROUPS = [
  { name: 'Soft', keys: ['chime', 'soft', 'ding'] },
  { name: 'Clear', keys: ['bell', 'double_tap', 'triple_pop', 'major'] },
  { name: 'Urgent', keys: ['urgent', 'pulse', 'radar'] },
]
const LABEL = Object.fromEntries(ALERT_SOUNDS.map((s) => [s.key, s.label]))
export const isMine = (key) => typeof key === 'string' && key.startsWith('mine:')

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('no storage')); return }
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE, { keyPath: 'id' }) }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}
function tx(mode, fn) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode)
    const out = fn(t.objectStore(STORE))
    t.oncomplete = () => { db.close(); resolve(out && 'result' in out ? out.result : undefined) }
    t.onerror = () => { db.close(); reject(t.error) }
  }))
}

const API = '/api/alert-sounds'
const audioUrl = (id) => `${API}/${encodeURIComponent(id)}/audio`
async function serverList() {
  try {
    const r = await fetch(API, { credentials: 'same-origin' })
    const list = r.ok ? await r.json() : null
    return Array.isArray(list) ? list : null      // any other answer is no answer: this device's own sounds still show
  } catch { return null }
}
function serverPut({ id, name, kind, blob }) {
  const q = new URLSearchParams({ name: String(name || 'My sound'), kind: kind || 'uploaded', id })
  return fetch(`${API}?${q}`, { method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': blob?.type || 'audio/webm' }, body: blob }).then((r) => r.ok).catch(() => false)
}
async function localList() {
  try { return ((await tx('readonly', (s) => s.getAll())) || []) } catch { return [] }
}
let moved = false        // the move-up of sounds saved before the server kept them runs once per page

/** The member's own sounds: [{ id: 'mine:…', name, kind: 'recorded'|'uploaded', blob?, created, remote? }]. A row with
 *  `remote: true` has no blob here; it plays from the server. */
export async function listMySounds() {
  const local = await localList()
  const server = await serverList()
  if (!server) return local.sort((a, b) => a.created - b.created)
  const onServer = new Set(server.map((s) => s.id))
  if (!moved) {
    moved = true
    for (const row of local) if (!onServer.has(row.id) && row.blob) serverPut(row)
  }
  const mine = new Set(local.map((r) => r.id))
  const remote = server.filter((s) => !mine.has(s.id))
    .map((s) => ({ id: s.id, name: s.name, kind: s.kind, created: Math.round(Number(s.created) * 1000) || 0, remote: true }))
  // A name changed on another device wins over this device's copy.
  const names = new Map(server.map((s) => [s.id, s.name]))
  return [...local.map((r) => (names.has(r.id) ? { ...r, name: names.get(r.id) } : r)), ...remote]
    .sort((a, b) => a.created - b.created)
}
export async function saveMySound({ name, kind, blob }) {
  const id = `mine:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const clean = String(name || 'My sound').slice(0, 40)
  await tx('readwrite', (s) => s.put({ id, name: clean, kind, blob, created: Date.now() }))
  cache.delete(id)
  notify()
  serverPut({ id, name: clean, kind, blob })
  return id
}
export async function renameMySound(id, name) {
  const clean = String(name || '').slice(0, 40)
  const row = (await localList()).find((r) => r.id === id)
  if (row) await tx('readwrite', (s) => s.put({ ...row, name: clean || row.name }))
  if (clean) {
    await fetch(`${API}/${encodeURIComponent(id)}`, { method: 'PATCH', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: clean }) }).catch(() => {})
  }
  notify()
}
export async function deleteMySound(id) {
  fetch(`${API}/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => {})
  try { await tx('readwrite', (s) => s.delete(id)) } catch { /* no local copy */ }
  const url = cache.get(id); if (url) URL.revokeObjectURL(url)
  cache.delete(id)
  notify()
}

// One listener list so every open picker refreshes when a sound is added, renamed or removed.
const listeners = new Set()
function notify() { listeners.forEach((fn) => { try { fn() } catch { /* a closed picker */ } }) }
export function onMySoundsChange(fn) { listeners.add(fn); return () => listeners.delete(fn) }

const cache = new Map()   // id → object URL
let playing = null

/** Play any sound key at a volume 0..1. Resolves when it has started (never throws). */
export async function playSound(key, volume = 0.8) {
  if (!key || key === NO_SOUND) return
  if (isMine(key)) {
    try {
      let url = cache.get(key)
      if (!url) {
        const row = (await localList()).find((r) => r.id === key)
        // Not on this device: the server's copy (recorded on another device). The browser caches it (private).
        url = row?.blob ? URL.createObjectURL(row.blob) : audioUrl(key)
        if (row?.blob) cache.set(key, url)
      }
      if (playing) { try { playing.pause() } catch { /* gone */ } }
      const a = new Audio(url)
      a.onerror = () => playAlertSound('chime')        // gone everywhere (deleted on another device): still a sound
      a.volume = Math.max(0, Math.min(1, volume))
      playing = a
      await a.play()
    } catch { /* autoplay refused or audio unavailable */ }
    return
  }
  setAlertVolume(volume)
  playAlertSound(key)
}

/** The name a member reads for a key. */
export function soundName(key, mine = []) {
  if (!key) return 'Default'
  if (key === NO_SOUND) return 'No sound'
  if (isMine(key)) return (mine.find((m) => m.id === key) || {}).name || 'My sound'
  return LABEL[key] || 'Chime'
}

/** How long an audio blob runs, in seconds (NaN when it cannot be read). */
export function blobSeconds(blob) {
  return new Promise((resolve) => {
    try {
      const a = new Audio(URL.createObjectURL(blob))
      a.onloadedmetadata = () => { const d = a.duration; URL.revokeObjectURL(a.src); resolve(Number.isFinite(d) ? d : NaN) }
      a.onerror = () => resolve(NaN)
    } catch { resolve(NaN) }
  })
}
