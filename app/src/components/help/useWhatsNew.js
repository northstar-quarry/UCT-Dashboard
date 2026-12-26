// The weekly "What's new" for the Help menu (Release 6 spec B6, C3, D4): the published weeks, and whether the member
// has opened the newest one. Mounted by HelpMenu.jsx, so it reads when the menu opens and never polls.
//
//   weeks      [{ week, label, groups }] newest first, at most 26
//   latest     the newest published week ("2026-12-21"), or null
//   unread     latest is newer than the week the member last opened (their `whats_new_seen` preference)
//   state      'loading' | 'failed' | 'ready'
//   markSeen   stores latest as opened: one write, and only while unread
//   retry      reads again after a failure
import { useCallback, useMemo, useRef } from 'react'
import useSWR from 'swr'
import usePreferences from '../../hooks/usePreferences'
import { cleanWeeks } from './whatsNewCopy'

export const WHATS_NEW_KEY = '/api/auth/whats-new'

const YMD = /^\d{4}-\d{2}-\d{2}$/
const asWeek = (v) => (typeof v === 'string' && YMD.test(v.trim()) ? v.trim() : '')

async function read(url) {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`what's new: ${r.status}`)
  return r.json()
}

export default function useWhatsNew(enabled = true) {
  // No timer and no refocus read: a mounted menu reads once (again on its next opening, when the answer is stale).
  const { data, error, isValidating, mutate } = useSWR(enabled ? WHATS_NEW_KEY : null, read, {
    refreshInterval: 0, revalidateOnFocus: false, revalidateOnReconnect: false, shouldRetryOnError: false,
  })
  const { prefs, setPref, loading: prefsLoading, readFailed } = usePreferences(enabled)

  const weeks = useMemo(() => cleanWeeks(data?.weeks), [data])
  const latest = asWeek(data?.latest) || null
  const seen = asWeek(prefs?.whats_new_seen)
  // ⛔ Only once the member's preferences have been read. Before that `seen` is empty for everyone, the dot would
  // flash for a member who has read the week, and a write made then is built without the account's own value.
  const unread = Boolean(enabled && latest && !prefsLoading && !readFailed && latest > seen)

  const wrote = useRef('')
  const markSeen = useCallback(() => {
    if (!unread || !latest || wrote.current === latest) return false
    wrote.current = latest
    setPref('whats_new_seen', latest)
    return true
  }, [unread, latest, setPref])

  const retry = useCallback(() => { mutate() }, [mutate])

  // a read in flight shows as loading, also after a failure ("Try again" pressed): the failure line never just sits there
  const state = data !== undefined ? 'ready' : (error && !isValidating) ? 'failed' : 'loading'
  return { weeks, latest, unread, state, markSeen, retry }
}
