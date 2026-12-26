// app/src/data/deviceStore/jitterKeep.js — the leader's download jitter (workerCore DOWNLOAD_JITTER_MS), KEPT across page loads.
//
// ⭐ (2026-12-26) ONE MOMENT PER BUILD, NOT ONE PER PAGE LOAD. The start of a download the manifest makes due waits a random
// 0..DOWNLOAD_JITTER_MS. It used to be drawn again on every page load, so a member who reloaded (or a page the browser
// discarded and reopened) kept pushing the wait back: in the c-d5t rig run each reopen drew a new one and a pack missed
// its window three times running (PR #6536). Now the leader draws the moment ONCE for a manifest build and keeps it in the
// store's own directory ({@link JITTER_FILE}); a reload waits only for what is left of it, and once it has passed nothing
// of that build waits again (a download cut short resumes at once). The next build draws a new one: the herd at the bell
// is spread exactly as the 11-28 ruling asks. The pattern of ethFirst.js (which keeps its moment in localStorage: a
// worker has none, so this one is a file beside the packs, written by the leader only).
//
// Never throws: a file that cannot be read or written (storage blocked, a busy handle) means this page load's own draw.

export const JITTER_FILE = 'jitter.json'

const _enc = new TextEncoder()
const _dec = new TextDecoder()

async function _read(io) {
  const h = await io.open(JITTER_FILE)
  try {
    const b = new Uint8Array(h.size())
    h.read(b, 0)
    return JSON.parse(_dec.decode(b))
  } finally { h.close() }
}

async function _write(io, obj) {
  const h = await io.open(JITTER_FILE, { create: true })
  try {
    const b = _enc.encode(JSON.stringify(obj))
    h.truncate(0)
    h.write(b, 0)
    h.flush()
  } finally { h.close() }
}

/**
 * The moment (wall ms) the downloads of manifest build `build` may start: the one kept for that build, or (none kept, another
 * build's, or one no draw could have given: a clock set back since) a new draw of `nowMs` + random 0..`spreadMs`, kept.
 * Resolves {at, kept}: `kept` true when it was read from an earlier page load.
 */
export async function jitterMoment(io, { build, nowMs, spreadMs, random = Math.random }) {
  if (io && typeof build === 'string' && build) {
    try {
      const k = await _read(io)
      if (k && k.v === 1 && k.build === build && Number.isFinite(k.at) && k.at - nowMs <= spreadMs) return { at: k.at, kept: true }
    } catch { /* none, or unreadable: draw */ }
  }
  let r = 0
  try { r = Number(random()) } catch { r = 0 }
  const at = nowMs + Math.floor(Math.min(1, Math.max(0, Number.isFinite(r) ? r : 0)) * spreadMs)
  if (io && typeof build === 'string' && build) {
    try { await _write(io, { v: 1, build, at }) } catch { /* this page load's own draw */ }
  }
  return { at, kept: false }
}
