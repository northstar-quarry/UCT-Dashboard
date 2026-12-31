/** The Notebook's note for one ET day as a card shows it: `{id, title, lines, updatedAt}`. null: the day has none. undefined: not read, or it
 *  could not be. This only reads: a note is made by lib/dailyNote.js alone, on a press. No date, no request. */
import useSWR from 'swr'

const fetcher = (url) =>
  fetch(url, { credentials: 'include' }).then((r) => {
    if (!r.ok) throw new Error(`${r.status}`)
    return r.json()
  })

export default function useDailyNote(date) {
  const { data } = useSWR(date ? `/api/j2/notes/daily?date=${date}` : null, fetcher, { shouldRetryOnError: false })
  return data?.note
}
