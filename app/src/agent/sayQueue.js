// A line typed in a page's own box, on its way to the Agent panel (the Terminal's one box, 2026-12-27). Handed over once, in memory:
// never stored, so a reload never asks again. The panel sends it down the same path as typing it there.
// ⛔ Only the Agent panel's chunk and the Terminal import this (never AgentProvider: it is on every page's first open).
let waiting = null
let since = 0
const KEEP_MS = 60_000                 // a panel that never came up must not act much later
const listeners = new Set()

export function sayToAgent(text) {
  const t = String(text || '').trim()
  if (!t) return
  waiting = t
  since = Date.now()
  for (const take of [...listeners]) if (waiting != null) take()
}
/** The waiting line, or null. Taking it empties the slot. */
export function takeSaid() {
  const t = Date.now() - since <= KEEP_MS ? waiting : null
  waiting = null
  return t
}
export function onSaid(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
