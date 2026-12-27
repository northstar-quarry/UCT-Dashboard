/**
 * Day notes mutation — upsert notes/attachments/rules for a single ET date.
 *
 * Optimistically updates every cached useJ2DayDetail entry for that date so the editor stays in sync
 * without a re-fetch round trip.
 *
 * ⛔ It sends EVERY field it is given and none it is not. The server keeps a key that is left out
 * (calendar.upsert_day_notes) and writes a key that is present, so a caller passes only the field it owns:
 * a whole day sent from a page left open put its old copy over what another device had written since.
 * (Until 2026-10-17 a missing key was written as "", which is why this file once had to send all six.)
 *
 * ⛔ Saves of one page go one after another, and an answer updates only the fields that save sent: a slower,
 * older answer never puts older words back.
 *
 * ⛔ The day detail's SWR key carries the account and basis query (useJ2DayDetail), so the cache entry the
 * page reads is `/api/j2/calendar/day/<date>?account_id=…&basis=…`, never the bare path. Updates go to
 * every key for this date through a key filter.
 */

import { useCallback, useRef, useState } from 'react'
import { useSWRConfig } from 'swr'

export const DAY_NOTE_FIELDS = Object.freeze(['notes', 'prepNotes', 'midDayNotes', 'recapNotes', 'attachments', 'rules'])

/** The fields the caller passed, and only those (an undefined field is left out, so the server keeps it). */
export function dayNotesBody(input) {
  const body = {}
  for (const k of DAY_NOTE_FIELDS) {
    if (input && input[k] !== undefined) body[k] = input[k]
  }
  return body
}

/** True for the bare day path and for any query-string variant of it. */
export function isDayDetailKey(key, date) {
  if (typeof key !== 'string' || !date) return false
  const base = `/api/j2/calendar/day/${date}`
  return key === base || key.startsWith(`${base}?`)
}

export default function useJ2DayNotesMutation(date) {
  const { mutate } = useSWRConfig()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const lastRef = useRef(Promise.resolve())

  const send = useCallback(
    async (input) => {
      if (!date) return null
      setError(null)
      setSaving(true)
      const body = dayNotesBody(input)
      const matches = (key) => isDayDetailKey(key, date)
      const withNotes = (patch) => (current) => (
        current ? { ...current, notes: { ...(current.notes || {}), ...patch } } : current
      )
      try {
        // Optimistic: every cached view of this day shows the edit at once.
        await mutate(matches, withNotes(body), { revalidate: false })
        const res = await fetch(`/api/j2/calendar/day/${date}/notes`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify(body),
        })
        if (!res.ok) {
          const detail = await res.json().catch(() => ({}))
          throw new Error(detail.detail || `${res.status}`)
        }
        const saved = await res.json()
        const sent = Object.fromEntries(Object.keys(body).filter((k) => saved?.[k] !== undefined).map((k) => [k, saved[k]]))
        await mutate(matches, withNotes(sent), { revalidate: false })
        return true
      } catch (e) {
        setError(e)
        // Roll back by reading the server's copy again for every view of this day.
        await mutate(matches)
        return false
      } finally {
        setSaving(false)
      }
    },
    [date, mutate],
  )
  // `send` never rejects, so one failed save does not stop the next.
  const save = useCallback((input) => (lastRef.current = lastRef.current.then(() => send(input))), [send])

  return { save, saving, error }
}
