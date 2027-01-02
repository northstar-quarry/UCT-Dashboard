/** The Notebook's note for one ET day as a card shows it: `{id, title, lines, updatedAt}`. null: the day has none. undefined: not read, or it
 *  could not be. This only reads: a note is made on a press (lib/dailyNote.js, components/calendar/DayNote.jsx). No date, no request. */
import useSWR from 'swr'

const fetcher = (url) =>
  fetch(url, { credentials: 'include' }).then((r) => {
    if (!r.ok) throw new Error(`${r.status}`)
    return r.json()
  })

/** The same with the words of the day's old boxes that are not in the note yet (`old`: a list of parts, only while some wait). `full`: every
 *  line of the note, and whether it is locked, shared or named. That one reads again when the member comes back to the tab: what was written
 *  on the phone meanwhile stands on a page left open at the desk. `refresh` with nothing reads again (it is SWR's own mutate). */
export function useDayNote(date, full = false) {
  const { data, error, isLoading, mutate } = useSWR(
    date ? `/api/j2/notes/daily?date=${date}${full ? '&full=1' : ''}` : null, fetcher, { shouldRetryOnError: false, revalidateOnFocus: full },
  )
  return { note: data?.note, old: data?.old, error, isLoading, refresh: mutate }
}

export default function useDailyNote(date) {
  return useDayNote(date).note
}
