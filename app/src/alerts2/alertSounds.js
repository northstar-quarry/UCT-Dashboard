// app/src/alerts2/alertSounds.js — Alerts v2: every sound an alert can play, built-in or the member's own.
//
// Built-ins are the ten synthesized tones (utils/alertSound.js). A member's own sounds — recorded with the
// microphone or uploaded — are audio blobs kept in this browser's IndexedDB (`uct-alert-sounds`), keyed
// `mine:<id>`. ⚠️ They live on this device only for now: a server copy (so a recording follows the member to the
// desktop app and the phone) is the step before this ships.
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

/** The member's own sounds on this device: [{ id: 'mine:…', name, kind: 'recorded'|'uploaded', blob, created }]. */
export async function listMySounds() {
  try { return ((await tx('readonly', (s) => s.getAll())) || []).sort((a, b) => a.created - b.created) } catch { return [] }
}
export async function saveMySound({ name, kind, blob }) {
  const id = `mine:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  await tx('readwrite', (s) => s.put({ id, name: String(name || 'My sound').slice(0, 40), kind, blob, created: Date.now() }))
  cache.delete(id)
  notify()
  return id
}
export async function renameMySound(id, name) {
  const all = await listMySounds()
  const row = all.find((r) => r.id === id)
  if (!row) return
  await tx('readwrite', (s) => s.put({ ...row, name: String(name || row.name).slice(0, 40) }))
  notify()
}
export async function deleteMySound(id) {
  await tx('readwrite', (s) => s.delete(id))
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
        const row = (await listMySounds()).find((r) => r.id === key)
        if (!row) { playAlertSound('chime'); return }
        url = URL.createObjectURL(row.blob)
        cache.set(key, url)
      }
      if (playing) { try { playing.pause() } catch { /* gone */ } }
      const a = new Audio(url)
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
