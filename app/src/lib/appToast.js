// lib/appToast.js — ONE in-page toast for code with no screen of its own (2026-12-21).
//
// A helper deep in lib/ (a download that the app refused, an export that failed) has nowhere to show a sentence, and
// the native shells (iOS, Android, desktop) forbid `window.alert()`. This is the store it speaks to: no React, so a
// plain module can call it; `components/AppToast.jsx` (mounted once in Layout) draws it. A message sent before the
// toast's chunk has loaded is held and shown when it mounts. One message at a time: a new one replaces the last.
//
// ⛔ Members read this text. Send a sentence written for them, never a caught exception's own message
// (pages/journal-2-0/rawErrorSurface.test.js scans lib/ for exactly that).

let current = null
let seq = 0
const subs = new Set()

const emit = () => subs.forEach((fn) => fn(current))

/** A toast whose sentence says something FAILED: the toast adds the quiet "Report this" (components/ReportThis.jsx).
 *  Pass it by name. Never for a refusal (a limit, a file too large) or for good news: several callers use the
 *  default tone for those, so the tone cannot decide it. */
export const FAILED_TOAST = Object.freeze({ report: true })

/** Show `message` in the page. `tone`: 'error' (default) | 'info'. `report`: see FAILED_TOAST. Returns the toast's id. */
export function showAppToast(message, tone = 'error', { report = false } = {}) {
  if (!message) return null
  current = { id: ++seq, message: String(message), tone, report: report === true }
  emit()
  return current.id
}

/** Hide the toast (only that one, when `id` is given and a newer one has replaced it, nothing). */
export function dismissAppToast(id = null) {
  if (!current || (id != null && current.id !== id)) return
  current = null
  emit()
}

/** Calls `fn(toast | null)` now and on every change; returns the unsubscribe. */
export function subscribeAppToast(fn) {
  subs.add(fn)
  fn(current)
  return () => { subs.delete(fn) }
}
