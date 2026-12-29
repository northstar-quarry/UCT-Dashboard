import { useId } from 'react'
import { useNavigate } from 'react-router-dom'
import useSWR from 'swr'
import UIcon from '../../../../components/ui/UIcon'
import LoadFailed from '../LoadFailed'
import p from '../pageParts.module.css'
import styles from './LinkedNotesPanel.module.css'

const _fetcher = (url) => fetch(url, { credentials: 'include' }).then((r) => {
  if (!r.ok) throw new Error(`${r.status}`)
  return r.json()
})

// Wave 3 (Thesis-Trade Link): reverse lookup -- Notebook notes linked to THIS
// trade/strategy. The server scopes the lookup to user_id + trade_ref +
// trade_ref_type together (never trade_ref alone) -- see
// note_trade_links.py::notes_linked_to_trade. A trade may legitimately have
// zero, one, or several linked notes; this never forces a 1:1 relationship.
// `quiet`: another one on the page already says that they could not be read (a stock bought in several goes has one per lot).
export default function LinkedNotesPanel({ tradeRef, tradeRefType, quiet = false }) {
  const navigate = useNavigate()
  const headingId = useId()
  const key = tradeRef && tradeRefType
    ? `/api/j2/notes/by-trade-ref?tradeRef=${encodeURIComponent(tradeRef)}&tradeRefType=${encodeURIComponent(tradeRefType)}`
    : null
  const { data, error, mutate } = useSWR(key, _fetcher, { revalidateOnFocus: false, dedupingInterval: 15000, shouldRetryOnError: false })
  const notes = data?.notes || []
  if (error && !data && !quiet) return <LoadFailed compact what="the notes linked here" error={error} onRetry={() => mutate()} />
  if (!notes.length) return null

  const openNote = (noteId) => navigate(`/journal?j2tab=notebook&note=${noteId}`)

  return (
    <section className={`${p.card} ${p.line}`} aria-labelledby={headingId} data-testid="linked-notes-panel">
      {/* Wave 8 (8A): the list is named by its heading. */}
      <h2 className={p.title} id={headingId}>Linked notes</h2>
      <ul className={styles.notes} aria-labelledby={headingId}>
        {notes.map((n) => (
          <li key={n.id}>
            <button type="button" className={`${p.btn} ${styles.note}`} onClick={() => openNote(n.id)}>
              <UIcon name="journal" size={16} gold={false} /><span className={styles.name}>{n.title || 'Untitled note'}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
