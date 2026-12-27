// Times in the Help area and the support inbox, said one way everywhere.
//
// A short relative word while it is fresh ("just now", "5m ago", "3h ago", "2d ago"), a real date once it is a week
// old ("Dec 19", with the year when it is not this year), and the exact date and time on demand (exactTime: the
// title of the <time> element, and what the inbox prints under a message). Server stamps are read through
// parseServerTime, so a zone-less SQLite stamp is UTC.
//
// Why not timeAgo (lib/serverTime.js): it is used across the app, says "2mo ago" for something from October, and
// answers an em dash for nothing. These answer '' for nothing or nonsense, so a caller draws no time at all.
import { useSyncExternalStore } from 'react'
import { parseServerTime } from './serverTime'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const WEEK = 7 * DAY

const EXACT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
const DAY_ONLY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
const DAY_YEAR = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

/** The Date of a server stamp, or null for nothing or nonsense. */
export function stampDate(v) {
  if (!v) return null
  const d = parseServerTime(v)
  return Number.isNaN(d.getTime()) ? null : d
}

/** "Dec 26, 2026, 6:07 PM" in the reader's own time zone; '' for nothing or nonsense. */
export function exactTime(v) {
  const d = stampDate(v)
  return d ? EXACT.format(d) : ''
}

/** "just now", "5m ago", "3h ago", "2d ago", then "Dec 19" (or "Dec 19, 2025" in another year); '' for nothing. */
export function friendlyTime(v, now = Date.now()) {
  const d = stampDate(v)
  if (!d) return ''
  const gone = Math.max(0, now - d.getTime())
  if (gone < MINUTE) return 'just now'
  if (gone < HOUR) return `${Math.floor(gone / MINUTE)}m ago`
  if (gone < DAY) return `${Math.floor(gone / HOUR)}h ago`
  if (gone < WEEK) return `${Math.floor(gone / DAY)}d ago`
  return (d.getFullYear() === new Date(now).getFullYear() ? DAY_ONLY : DAY_YEAR).format(d)
}

// One clock for every time on the screen: it runs only while something is showing a time, and it tells its readers
// once a minute, so "5m ago" does not sit there for an hour in an open conversation.
let minute = Math.floor(Date.now() / MINUTE)
let timer = null
const readers = new Set()

function tick() {
  const next = Math.floor(Date.now() / MINUTE)
  if (next === minute) return
  minute = next
  readers.forEach((fn) => fn())
}

function subscribe(fn) {
  readers.add(fn)
  if (timer == null) { minute = Math.floor(Date.now() / MINUTE); timer = setInterval(tick, 15 * 1000) }
  return () => {
    readers.delete(fn)
    if (readers.size === 0 && timer != null) { clearInterval(timer); timer = null }
  }
}

/** Draws again when the minute changes. Returns the minute number (only useful as a dependency). */
export function useMinuteTick() {
  return useSyncExternalStore(subscribe, () => minute, () => minute)
}
