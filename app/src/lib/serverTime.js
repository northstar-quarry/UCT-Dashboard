// Server timestamps, read the way the server wrote them.
//
// The server sends SQLite UTC stamps with no zone ("2026-12-09 23:09:28"). `new Date()` reads those as the BROWSER's
// local time, so in a US time zone a ticket written a minute ago sat four to five hours in the future: an "updated"
// line read "just now" for hours, and an evening sign-up showed tomorrow's date. Anything carrying its own zone (an ISO
// "…Z" or "…-04:00") is read as written.
const NAIVE_STAMP = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/

/** A Date for a server stamp: a zone-less one is UTC. */
export function parseServerTime(v) {
  if (typeof v === 'string' && NAIVE_STAMP.test(v.trim())) return new Date(v.trim().replace(' ', 'T') + 'Z')
  return new Date(v)
}

/** "just now", "5m ago", "3h ago", "2d ago", "4mo ago"; an em dash for nothing or nonsense. `now` is for tests. */
export function timeAgo(v, now = Date.now()) {
  if (!v) return '\u2014'
  const then = parseServerTime(v).getTime()
  if (Number.isNaN(then)) return '\u2014'
  const seconds = Math.floor(Math.max(0, now - then) / 1000)
  if (seconds < 60) return 'just now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d ago`
  return `${Math.floor(days / 30)}mo ago`
}
