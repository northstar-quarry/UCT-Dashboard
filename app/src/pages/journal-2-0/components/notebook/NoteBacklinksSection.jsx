import CollapsibleSection from '../CollapsibleSection'
import useNoteBacklinksList from '../../hooks/useNoteBacklinksList'
import useNoteRelatedFrom from '../../hooks/useNoteRelatedFrom'
import { useNoteNavigation } from '../../lib/splitView'
import LoadFailed from '../LoadFailed'
import { MentionRows, useUnlinkedMentions } from './UnlinkedMentions'
import styles from './NoteBacklinksSection.module.css'

/**
 * The foot of a note: one "Links" fold for the notes that link here, the notes whose RELATION property holds this one, and
 * the notes that name it in their text without a link. The closed line carries the counts.
 *
 * Renders NOTHING while loading (directive §71: links are secondary, a failure here must never block the note) and
 * NOTHING when there are none (directive §70/§16: an empty "No notes link here yet" would be permanent clutter on most
 * notes). ⛔ Wave 10 F7: a failed read is one compact sentence, never an empty space that reads as "no links".
 *
 * Open or closed is one preference for every note (`note-links`), not one per note.
 */
export default function NoteBacklinksSection({ noteId }) {
  const linked = useNoteBacklinksList(noteId)
  const related = useNoteRelatedFrom(noteId)
  const mentions = useUnlinkedMentions(noteId)
  // Wave 6 item 7: a row opens its note in THIS pane when the page is split,
  // beside on Ctrl/Cmd+click, and otherwise by the route it always used.
  const go = useNoteNavigation()
  const parts = [
    {
      key: 'linked', name: 'Linked from', what: 'the notes that link here', list: 'Notes that link to this one', ...linked,
      // A snippet of the linking note's own words around the link. Absent when the link stands alone in its block.
      line: (n) => n.context, meta: (n) => (n.refs > 1 ? `${n.refs}×` : null),
    },
    {
      key: 'related', name: 'Related', what: 'the notes related to this one', list: 'Notes whose relation property holds this one', ...related,
      // Which relation holds it: "Peers", "Supply chain".
      line: (n) => (n.properties || []).join(' · '),
    },
    { key: 'mentions', name: 'Unlinked mentions', what: 'the notes that mention this one', ...mentions },
  ]
  const shown = parts.filter((p) => !p.isLoading && !p.error && p.count > 0 && p.notes.length > 0)
  const failures = parts.map(({ what, error, refresh }) => ({ what, error, retry: refresh }))
  if (!shown.length && !failures.some((f) => f.error)) return null

  return (
    <div className={styles.wrap} data-export-exclude data-note-links="">
      <LoadFailed compact failures={failures} />
      {shown.length > 0 && (
        <CollapsibleSection id="note-links" title="Links" meta={shown.map((p) => `${p.name} ${p.count}`).join(' · ')}>
          {shown.map((p) => (
            <section key={p.key} className={styles.part} aria-label={p.name}>
              <h3 className={styles.partName}>{p.name}</h3>
              {p.key === 'mentions' ? <MentionRows title={p.title} notes={p.notes} onOpen={go} /> : (
                <ul className={styles.list} aria-label={p.list}>
                  {p.notes.map((n) => (
                    <li key={n.id}>
                      <button type="button" className={styles.row} onClick={(e) => go(n.id, e)}>
                        <span className={styles.rowMain}>
                          <span className={styles.rowTitle}>{n.title}</span>
                          {p.line(n) && <span className={styles.rowContext}>{p.line(n)}</span>}
                        </span>
                        {p.meta?.(n) && <span className={styles.rowMeta}>{p.meta(n)}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </CollapsibleSection>
      )}
    </div>
  )
}
