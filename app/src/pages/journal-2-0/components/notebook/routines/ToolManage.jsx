import { useCallback, useEffect, useId, useRef, useState } from 'react'
import UIcon from '../../../../../components/ui/UIcon'
import { usedIn as readUsedIn } from '../../../lib/toolsCrud'
import {
  BACK_LABEL, COPY, editedText, noteHref, openNoteInPlace, RECENTLY_DELETED_DAYS, archiveSentence, deletedSentence, notesWord,
  usedCount, usedInHeading, usedInText,
} from './toolEditorLib'
import p from '../library/parts.module.css'
import styles from './routines.module.css'

/**
 * A routine's or tracker's own management inside its editor (spec 5.8, the My tools actions, Task 9.16): Used in,
 * Duplicate and Archive while it is live; Restore and Delete once archived; Undo after a delete. The
 * frame (ToolEditor) owns every request and every move between panels; these draw the panels and say what each does.
 *
 * Duplicate, Archive and Used in act on what is SAVED, so they wait for a clean form ("Save or discard your changes
 * first."): aria-disabled with that reason, never `disabled`, and a press does nothing (ONE guard, in the frame's
 * `manage` actions, so it is proved once).
 */
const noun = (kind) => (kind === 'tracker' ? 'tracker' : 'routine')

function PanelHead({ id, title, onBack, kind, focus = true, backLabel }) {
  const ref = useRef(null)
  useEffect(() => { if (focus) ref.current?.focus() }, [focus])
  return (
    <div className={p.pageHead}>
      {onBack && (
        <button type="button" className={`${p.btn} ${p.icon}`} onClick={onBack} aria-label={backLabel || BACK_LABEL.tool(kind)}
          title={backLabel || BACK_LABEL.tool(kind)}>
          <UIcon name="chevronLeft" size={16} gold={false} />
        </button>
      )}
      <h3 ref={ref} id={id} className={p.pageTitle} tabIndex={-1} data-panel-heading="">{title}</h3>
    </div>
  )
}

export function ManageSection({ kind, tool, dirty, busy, manage, archivedText }) {
  const id = useId()
  const used = usedCount(tool)
  const held = dirty ? { 'aria-disabled': true, 'aria-describedby': `${id}-held` } : {}
  return (
    <section className={styles.manage} aria-label={`This ${noun(kind)}`}>
      {tool.archived && <p className={p.factsLead}>{archivedText}</p>}
      <div className={p.actions}>
        {tool.archived ? (
          <>
            <button type="button" className={p.btn} data-manage="restore" aria-disabled={busy || undefined}
              onClick={() => { if (!busy) manage.restore() }}>Restore</button>
            <button type="button" className={`${p.btn} ${p.danger}`} aria-disabled={busy || undefined}
              onClick={(e) => { if (!busy) manage.remove(e.currentTarget) }}>Delete</button>
          </>
        ) : (
          <>
            <button type="button" className={`${p.btn} ${p.ghost}`} {...held} aria-disabled={dirty || busy || undefined}
              onClick={() => { if (!busy) manage.duplicate() }}>Duplicate</button>
            <button type="button" className={`${p.btn} ${p.ghost}`} {...held} aria-disabled={dirty || busy || undefined}
              onClick={(e) => { if (!busy) manage.archive(e.currentTarget) }}>Archive</button>
          </>
        )}
        {used > 0 ? (
          <button type="button" className={`${p.btn} ${p.ghost}`} {...held}
            onClick={(e) => manage.usedIn(e.currentTarget)}>{usedInText(used)}</button>
        ) : (
          <span className={p.note}>{COPY.notInNote}</span>
        )}
      </div>
      {dirty && !tool.archived && <p className={p.note} id={`${id}-held`}>{COPY.cleanFirst}</p>}
    </section>
  )
}

export function ArchivePanel({ kind, tool, busy, onBack, onConfirm, backLabel, error = '' }) {
  const id = useId()
  const used = usedCount(tool)
  const described = `${id}-what${error ? ` ${id}-err` : ''}`
  return (
    <section className={p.stack} aria-labelledby={`${id}-h`}>
      <PanelHead id={`${id}-h`} kind={kind} title={`Archive “${tool.name}”?`} onBack={onBack} backLabel={backLabel} />
      <p className={p.factsLead} id={`${id}-what`}>{archiveSentence(used)}</p>
      <p className={p.note}>{`An archived ${noun(kind)} leaves the / menu. Restore brings it back.`}</p>
      {error && <p className={p.error} id={`${id}-err`}>{error}</p>}
      <div className={p.actions}>
        <button type="button" className={p.btn} onClick={onBack}>Cancel</button>
        <button type="button" className={`${p.btn} ${p.main}`} aria-describedby={described} aria-disabled={busy || undefined}
          aria-busy={busy || undefined} onClick={() => { if (!busy) onConfirm() }}>
          {`Archive ${noun(kind)}`}
        </button>
      </div>
    </section>
  )
}

/**
 * "Delete", the My tools DeleteConfirm pattern: offered only for an archived item, and it needs the name
 * typed exactly. The server checks both again, and its sentence is the one shown. The field is labelled by what to
 * type; the field AND the button are described by what deleting does and by why the button is off; Enter in the field
 * deletes once the name matches.
 */
export function DeletePanel({ kind, tool, busy, onBack, onConfirm, backLabel, error = '' }) {
  const id = useId()
  const [typed, setTyped] = useState('')
  const input = useRef(null)
  useEffect(() => { input.current?.focus() }, [])
  const name = String(tool.name || '')
  const matches = typed === name && name !== ''
  const used = usedCount(tool)
  const described = `${id}-what ${id}-gate${error ? ` ${id}-err` : ''}`
  const submit = (e) => {
    e.preventDefault()
    if (!matches || busy) return
    onConfirm(typed)
  }
  return (
    <section className={p.stack} aria-labelledby={`${id}-h`}>
      <PanelHead id={`${id}-h`} kind={kind} title={`Delete “${name}”?`} onBack={onBack} focus={false} backLabel={backLabel} />
      <form className={p.stack} onSubmit={submit}>
        <p className={p.factsLead} id={`${id}-what`}>
          {`It moves to Recently deleted for ${RECENTLY_DELETED_DAYS} days, then it is gone for good, with its history.`}
          {used > 0 ? ` Your ${notesWord(used)} will show it as not available.` : ''}
        </p>
        <label className={p.note} htmlFor={id}>
          {'Type '}<strong className={styles.typeName}>{name}</strong>{' to confirm'}
        </label>
        <input ref={input} id={id} className={p.input} value={typed} autoComplete="off" spellCheck={false}
          aria-describedby={described} onChange={(e) => setTyped(e.target.value)} data-testid="delete-typed-name" />
        <p className={p.note} id={`${id}-gate`}>
          {matches ? 'The name matches.' : 'Delete turns on when the name matches exactly.'}
        </p>
        {error && <p className={p.error} id={`${id}-err`}>{error}</p>}
        <div className={p.actions}>
          <button type="button" className={p.btn} onClick={onBack}>Cancel</button>
          <button type="submit" className={`${p.btn} ${p.danger}`} aria-disabled={!matches || busy || undefined}
            aria-busy={busy || undefined} aria-describedby={described}>
            {busy ? 'Deleting…' : 'Delete'}
          </button>
        </div>
      </form>
    </section>
  )
}

export function DeletedPanel({ tool, busy, onUndo, onClose }) {
  const id = useId()
  const undo = useRef(null)
  useEffect(() => { undo.current?.focus() }, [])
  return (
    <section className={p.stack} aria-labelledby={`${id}-h`}>
      <h3 id={`${id}-h`} className={p.pageTitle}>Moved to Recently deleted</h3>
      <p className={p.factsLead} id={`${id}-what`}>{deletedSentence(tool.name)}</p>
      <div className={p.actions}>
        <button ref={undo} type="button" className={p.btn} aria-describedby={`${id}-what`}
          aria-disabled={busy || undefined} onClick={() => { if (!busy) onUndo() }}>Undo</button>
        <button type="button" className={`${p.btn} ${p.main}`} onClick={onClose}>Close</button>
      </div>
    </section>
  )
}

const plainClick = (e) => !(e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)

/** "Used in N notes": the member's notes that place this routine or tracker, each a real link to its note. */
export function UsedInPanel({ kind, tool, onBack, navigate = null, onNavigate }) {
  const [state, setState] = useState({ status: 'loading' })
  const read = useCallback(async () => {
    const got = await readUsedIn(kind, tool.id)
    return got.ok ? { status: 'ok', notes: got.data.filter((n) => n && n.noteId) } : { status: 'error', text: got.message, code: got.code }
  }, [kind, tool.id])
  useEffect(() => {
    let alive = true
    read().then((next) => { if (alive) setState(next) })
    return () => { alive = false }
  }, [read])
  const retry = async () => {
    setState({ status: 'loading' })
    setState(await read())
  }
  const open = (e, noteId) => {
    if (typeof navigate === 'function') {
      if (!plainClick(e)) return
      e.preventDefault()
      navigate(noteHref(noteId))
      onNavigate?.()
      return
    }
    if (openNoteInPlace(e, noteId)) onNavigate?.()
  }
  const hid = useId()
  const notes = state.status === 'ok' ? state.notes : []
  const count = state.status === 'ok' ? notes.length : (usedCount(tool))
  return (
    <section className={p.stack} aria-labelledby={hid}>
      <PanelHead id={hid} kind={kind} title={usedInHeading(tool.name, count)} onBack={onBack} />
      {state.status === 'loading' && <p className={p.note}>{COPY.usedInLoading}</p>}
      {state.status === 'error' && (
        <div className={p.band}>
          <span>{state.text || COPY.usedInFailed}</span>
          {state.code !== 'unavailable' && state.code !== 'paid' && (
            <button type="button" className={p.btn} onClick={retry}>Try again</button>
          )}
        </div>
      )}
      {state.status === 'ok' && notes.length === 0 && <p className={p.factsLead}>{COPY.usedInEmpty}</p>}
      {notes.length > 0 && (
        <ul className={p.list}>
          {notes.map((n) => {
            const title = typeof n.title === 'string' && n.title.trim() ? n.title : 'Untitled note'
            return (
              <li key={n.noteId} className={p.row}>
                <a className={p.rowMain} href={noteHref(n.noteId)} onClick={(e) => open(e, n.noteId)}>
                  <span className={p.rowName}>{title}</span>
                  <span className={p.rowHint}>{editedText(n.updatedAt)}</span>
                </a>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
