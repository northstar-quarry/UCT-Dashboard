/**
 * Wave 6 (lane E, item 5) — a RELATION property's value: the notes it links,
 * as chips that open them, and a picker to link another.
 *
 * ⛔ A DELETED OR TRASHED TARGET RENDERS AS "Missing note", NEVER AS A CRASH.
 * Titles come from the one batched, owner-scoped resolver noteLinks already use
 * (`lib/noteLinkTargetsBatch.js` over `/notes/link-targets`): an id it cannot
 * find — deleted, purged, another member's — resolves to null, and a trashed
 * one to `status: 'trashed'`. Both read "Missing note", and the member can
 * still remove it.
 *
 * ⛔ The picker is `NoteSearchPicker` — the QUICK SWITCHER's search — not a
 * second note search.
 *
 * ⛔ The note chip and its remove (×) are two buttons side by side, never one
 * inside the other.
 */
import { useState } from 'react'
import UIcon from '../../../../components/ui/UIcon'
import { useNoteNavigation } from '../../lib/splitView'
import useLinkTargets from './useLinkTargets'
import NoteSearchPicker from './NoteSearchPicker'
import styles from './RelationPropertyValue.module.css'

export const MISSING_NOTE_LABEL = 'Missing note'

export default function RelationPropertyValue({ value, onChange, labelId, currentNoteId = null }) {
  const ids = Array.isArray(value) ? value : []
  const targets = useLinkTargets(ids)
  // A chip opens its note the Notebook's one way (lib/splitView.js): in this
  // pane when the page is split, beside on Ctrl/Cmd+click.
  const go = useNoteNavigation()
  const [picking, setPicking] = useState(false)

  const link = (note) => {
    onChange([...ids, note.id])
    setPicking(false)
  }
  const unlink = (id) => {
    const next = ids.filter((x) => x !== id)
    onChange(next.length ? next : null)
  }

  return (
    <div className={styles.wrap} role="group" aria-labelledby={labelId}>
      {targets.map(({ id, target, unread }) => {
        const missing = target === null || target?.status === 'trashed'
        const label = target === undefined ? (unread ? 'Linked note' : '…') : missing ? MISSING_NOTE_LABEL : target.title
        return (
          <span key={id} className={styles.chip}>
            <button
              type="button"
              className={`${styles.chipOpen} ${missing ? styles.chipMissing : ''}`}
              onClick={(e) => go(id, e)}
              disabled={missing}
              title={missing ? 'This note was deleted or moved to the Trash' : target ? `Open ${label}` : undefined}
            >
              {label}
            </button>
            <button
              type="button"
              className={styles.chipRemove}
              onClick={() => unlink(id)}
              aria-label={`Unlink ${missing ? 'missing note' : label}`}
            >
              <UIcon name="x" size={16} gold={false} />
            </button>
          </span>
        )
      })}
      {picking ? (
        <NoteSearchPicker
          onPick={link}
          onCancel={() => setPicking(false)}
          exclude={[...(currentNoteId ? [currentNoteId] : []), ...ids]}
          inputLabel="Find a note to link"
          listLabel="Notes to link"
        />
      ) : (
        <button type="button" className={styles.add} onClick={() => setPicking(true)}>
          <UIcon name="plus" size={16} gold={false} />
          Link a note
        </button>
      )}
    </div>
  )
}
