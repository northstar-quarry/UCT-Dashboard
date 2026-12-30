import { useEffect, useMemo, useState } from 'react'
import Sheet from '../../../../components/mobile/Sheet'
import UIcon from '../../../../components/ui/UIcon'
import { PanelTabs } from '../../board/panelKit'
import ConfirmModal from '../ConfirmModal'
import LoadFailed from '../LoadFailed'
import { MainButton, PlainButton } from '../formParts'
import plainReason from '../../lib/plainReason'
import { timeAgo, formatET } from '../../../../utils/timeAgo'
import { useJ2NoteVersions, useJ2NoteVersion, restoreNoteVersion } from '../../hooks/useJ2NoteVersions'
import { diffNoteBodies, diffHasChanges } from '../../lib/noteVersionDiff'
import NoteVersionPreview from './NoteVersionPreview'
import AiChangeSetHistory from './AiChangeSetHistory'
import { SkeletonLine } from '../../../../components/Skeleton'
import styles from './NoteHistoryPanel.module.css'

/**
 * Wave C (Version History) — the trust surface: "what did this used to say,
 * and can I get it back." A `Sheet` (auto: centered modal on desktop, a
 * fullscreen sheet on touch — never forced side-by-side on a narrow screen,
 * directive §79) holding a version LIST on one side and the selected
 * version's read-only preview/diff + Restore on the other.
 *
 * Deliberately NOT a new nav surface (§27) — it opens from a header button
 * on the note itself and closes back into it. Deliberately NOT Trash (§6):
 * every row here is a content CHECKPOINT the note passed through, not a
 * deleted note.
 */
/** After an AI change set's undo: the editor adopts the server's copy, the same
 *  hand-off a version restore makes (`onRestored` is the editor's adoptServerCopy). */
async function adoptAfterUndo(noteId, onRestored) {
  if (!onRestored) return
  try {
    const res = await fetch(`/api/j2/notes/${noteId}`, { credentials: 'include' })
    if (res.ok) onRestored((await res.json()).note)
  } catch { /* the note reloads on its next open */ }
}

const TABS = [['preview', 'Preview'], ['diff', 'What changed']]
/** How much of an unchanged stretch stays beside a change. */
const AROUND = 160

/** The unchanged part of a comparison: a long one shows only its ends, so the changes stand close together. */
function Unchanged({ text, first, last, whole }) {
  if (whole || text.length < 3 * AROUND) return <span>{text}</span>
  return (
    <span>
      {!first && text.slice(0, AROUND)}
      <span className={styles.cut} title="A part that did not change">…</span>
      {!last && text.slice(-AROUND)}
    </span>
  )
}

export default function NoteHistoryPanel({ open, onClose, noteId, currentNote, onRestored, returnFocusTo }) {
  const { versions, isLoading, error, refresh } = useJ2NoteVersions(noteId, { enabled: open })
  const [selectedId, setSelectedId] = useState(null)
  const [mode, setMode] = useState('preview') // 'preview' | 'diff'
  const [whole, setWhole] = useState(false)
  const [confirmingRestore, setConfirmingRestore] = useState(false)
  const [restoreStatus, setRestoreStatus] = useState('idle') // idle | busy | done | conflict | error
  const [restoreErrorMsg, setRestoreErrorMsg] = useState('')

  // Fresh selection every time the panel (re)opens or the note underneath it
  // changes — an old selected-version id from a previous note/open must
  // never leak into a new session.
  useEffect(() => {
    if (!open) { setSelectedId(null); setMode('preview'); setRestoreStatus('idle'); setRestoreErrorMsg('') }
  }, [open, noteId])

  // Default to the most recent version once the list lands, so opening
  // History always shows something rather than an empty detail pane.
  useEffect(() => {
    if (open && !selectedId && versions.length > 0) setSelectedId(versions[0].id)
  }, [open, selectedId, versions])

  const { version: selected, isLoading: versionLoading } = useJ2NoteVersion(noteId, selectedId)

  const diff = useMemo(() => {
    if (!selected || mode !== 'diff') return null
    return diffNoteBodies(selected.bodyPlain || '', currentNote?.bodyPlain || '')
  }, [selected, mode, currentNote?.bodyPlain])

  const doRestore = async () => {
    if (!selectedId) return
    setRestoreStatus('busy')
    setRestoreErrorMsg('')
    try {
      const restored = await restoreNoteVersion(noteId, selectedId, currentNote?.updatedAt)
      setRestoreStatus('done')
      onRestored?.(restored)
    } catch (err) {
      if (err?.status === 409) {
        setRestoreStatus('conflict')
        setRestoreErrorMsg('This note changed since History opened. Close History, open it again and restore then.')
      } else {
        setRestoreStatus('error')
        setRestoreErrorMsg(plainReason(err, 'That version was not restored, and your note is as it was. Try again.'))
      }
    }
  }

  const changed = diff && !diff.tooLargeToDiff && diffHasChanges(diff.ops)
  const canShorten = changed && diff.ops.some((op) => op.type === 'equal' && op.text.length >= 3 * AROUND)

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="History"
      variant="auto"
      maxWidth={860}
      ariaLabel="Version history"
      returnFocusTo={returnFocusTo}
    >
      <div className={styles.wrap}>
        {/* Wave 11 lane 11C: the AI change sets that changed this note, each
            labelled and undoable (renders nothing while the flag is off). An undo
            hands the editor the server's copy, exactly as a version restore does. */}
        <AiChangeSetHistory noteId={noteId} open={open} onUndone={() => adoptAfterUndo(noteId, onRestored)} />
        {/* G-106 (Wave B lower-frequency sweep): same skeleton-line idiom as
            NoteEditorPage's, instead of bare text. */}
        {isLoading && (
          <div className={styles.quiet} role="status" aria-label="Loading history…">
            <SkeletonLine width="70%" height={13} />
            <SkeletonLine width="55%" height={13} />
            <SkeletonLine width="65%" height={13} />
          </div>
        )}
        {!isLoading && error && <LoadFailed what="history for this note" error={error} onRetry={refresh} />}
        {!isLoading && !error && versions.length === 0 && (
          <p className={styles.quiet} data-testid="history-empty">
            No earlier versions yet. One is kept each time you change the note.
          </p>
        )}
        {!isLoading && !error && versions.length > 0 && (
          <div className={styles.split}>
            {/* Wave 8 (8A): a named LIST of buttons, the chosen one marked
                `aria-current`. It was role="listbox" with each option a <button>
                inside an <li>: the <li> broke the listbox -> option parentage
                (axe aria-required-children/-parent, listitem) and a listbox
                promises arrow-key selection this list never had. Tab reaches
                every version; Enter/Space opens it. */}
            <ul className={styles.list} aria-label="Earlier versions">
              {versions.map((v) => (
                <li key={v.id}>
                  <button
                    type="button"
                    aria-current={v.id === selectedId ? 'true' : undefined}
                    className={styles.item}
                    onClick={() => { setSelectedId(v.id); setRestoreStatus('idle'); setRestoreErrorMsg('') }}
                  >
                    <span className={styles.when}>
                      <span>{formatET(v.createdAt)}</span>
                      <span className={styles.ago}>{timeAgo(v.createdAt)}</span>
                    </span>
                    {/* A title is said only where the note was called something else. */}
                    {(v.title || 'Untitled') !== (currentNote?.title || 'Untitled') && <span className={styles.name}>{v.title || 'Untitled'}</span>}
                  </button>
                </li>
              ))}
            </ul>
            <div className={styles.detail}>
              {versionLoading && (
                <div className={styles.quiet} role="status" aria-label="Loading version…">
                  <SkeletonLine width="45%" height={16} />
                  <SkeletonLine width="90%" height={13} />
                  <SkeletonLine width="80%" height={13} />
                </div>
              )}
              {!versionLoading && !selected && selectedId && <LoadFailed what="this version" error={new Error('no answer')} />}
              {!versionLoading && selected && (
                <>
                  <div className={styles.head}>
                    <PanelTabs tabs={TABS} value={mode} onChange={setMode} label="How to look at this version" />
                    <MainButton onClick={() => setConfirmingRestore(true)} disabled={restoreStatus === 'busy'}>
                      Restore this version
                    </MainButton>
                  </div>

                  {restoreStatus === 'done' && (
                    <p className={styles.done} role="status">
                      <UIcon name="check" size={16} gold={false} />
                      Restored. What this note said a moment ago is still saved right here in History.
                    </p>
                  )}
                  {(restoreStatus === 'conflict' || restoreStatus === 'error') && (
                    <p className={styles.failed} role="alert">{restoreErrorMsg}</p>
                  )}

                  {mode === 'preview' && (
                    <NoteVersionPreview title={selected.title} subtitle={selected.subtitle} bodyJson={selected.bodyJson} />
                  )}
                  {mode === 'diff' && (
                    <div data-testid="history-diff">
                      {diff?.tooLargeToDiff && (
                        <p className={styles.quiet}>
                          This note is too long to compare word by word. Open Preview to read the version.
                        </p>
                      )}
                      {diff && !diff.tooLargeToDiff && !changed && (
                        <p className={styles.quiet}>No text changes between this version and the note as it is now.</p>
                      )}
                      {changed && (
                        <>
                          <div className={styles.legend}>
                            <span>Since then <del>this was taken out</del> and <ins>this was added</ins>.</span>
                            {canShorten && <PlainButton onClick={() => setWhole((w) => !w)}>{whole ? 'Only what changed' : 'Show the whole note'}</PlainButton>}
                          </div>
                          <p className={styles.diff}>
                            {diff.ops.map((op, i) => {
                              if (op.type === 'equal') return <Unchanged key={i} text={op.text} first={i === 0} last={i === diff.ops.length - 1} whole={whole} />
                              if (op.type === 'removed') return <del key={i}>{op.text}</del>
                              return <ins key={i}>{op.text}</ins>
                            })}
                          </p>
                        </>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {confirmingRestore && (
        <ConfirmModal
          title="Restore this version?"
          body="What the note says now is saved to History first, so nothing is lost and you can go back to it."
          confirmLabel="Restore"
          tone="primary"
          onConfirm={doRestore}
          onClose={() => setConfirmingRestore(false)}
        />
      )}
    </Sheet>
  )
}
