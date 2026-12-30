import useSWR from 'swr'
import styles from './NoteBacklinksSection.module.css'

/**
 * Unlinked mentions (wave 6, Phase 2) — the member's other notes that NAME
 * this note in their text without linking to it: the read, and its rows in the
 * note's "Links" fold (NoteBacklinksSection.jsx, which owns the conventions:
 * nothing while loading, one sentence on a failed read, nothing at zero).
 *
 * ⛔ DECISION, v1: THERE IS NO "LINK IT" BUTTON — A ROW ONLY OPENS ITS NOTE.
 * Linking from here would write into ANOTHER note from outside that note's
 * editor. That is a second writer: the other note may be open in another tab,
 * or have unsent words queued in its outbox, and the offline layer resolves a
 * write it did not originate by FORKING the note. A convenience that can fork
 * a member's note is not a convenience. The member opens the note and links it
 * there, where the editor owns the write. Revisit only with a server-side
 * merge that the offline layer can see as its own.
 *
 * Server: GET /api/j2/notes/{id}/unlinked-mentions
 * (api/services/journal_two/note_mentions.py — word-bounded, case-insensitive,
 * titles under 3 characters skipped, notes already linking here excluded).
 */
// ⛔ Wave 10 F7 (Part A, 5d): a failed read THROWS. It used to answer an empty list on any
// non-OK status, so a 500 read as "nothing links here" -- a statement, not a failure.
const fetcher = (url) =>
  fetch(url, { credentials: 'include' }).then((r) => {
    if (!r.ok) throw new Error(String(r.status))
    return r.json()
  })

export function useUnlinkedMentions(noteId) {
  const key = noteId ? `/api/j2/notes/${encodeURIComponent(noteId)}/unlinked-mentions` : null
  const { data, isLoading, error, mutate } = useSWR(key, fetcher, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  })
  return {
    title: data?.title ?? '',
    count: data?.count ?? 0,
    notes: data?.notes ?? [],
    isLoading: !!key && isLoading,
    error,
    refresh: () => mutate(),
  }
}

export function MentionRows({ title, notes, onOpen }) {
  return (
    <>
      <p className={styles.hint}>They name “{title}” without a link. Open one to add it there.</p>
      <ul className={styles.list} aria-label="Notes that mention this one">
        {notes.map((n) => (
          <li key={n.id}>
            <button type="button" className={styles.row} aria-label={`Open ${n.title}`} onClick={(e) => onOpen(n.id, e)}>
              <span className={styles.rowMain}>
                <span className={styles.rowTitle}>{n.title}</span>
                {n.snippet && (
                  <span className={styles.rowContext}>
                    {n.snippet.before}
                    <mark className={styles.match}>{n.snippet.match}</mark>
                    {n.snippet.after}
                  </span>
                )}
              </span>
              {n.occurrences > 1 && <span className={styles.rowMeta}>{n.occurrences} mentions</span>}
            </button>
          </li>
        ))}
      </ul>
    </>
  )
}
