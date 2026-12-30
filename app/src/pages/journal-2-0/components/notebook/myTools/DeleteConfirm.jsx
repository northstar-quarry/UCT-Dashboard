import { useEffect, useId, useRef, useState } from 'react'
import PanelHead from './PanelHead'
import { postJson } from '../../../lib/builtWidgets'
import { RECENTLY_DELETED_DAYS, actionFailure, notesWord } from './myToolsLib'
import p from '../library/parts.module.css'
import styles from './myTools.module.css'

/**
 * "Delete" (spec 5.8): offered only from Archived, and it needs the widget's name typed exactly. The
 * server checks both again (`soft_delete`: "Archive this widget before deleting it." / "Type the widget's name
 * exactly to delete it."), and its sentence is the one shown. A deleted widget stays in Recently deleted for
 * RECENTLY_DELETED_DAYS days; its notes keep their snapshots.
 *
 * Accessible: the field is labelled by what to type; the field AND the Delete button are described by what deleting
 * does and by why the button is off; a refusal is an alert; Enter in the field deletes once the name matches.
 *
 * Wave 11 (Task 11.19): the template manager uses the same panel for a template. `remove(typedName)` is its request
 * (lib/templateLibrary's `deleteTemplate`, the same `{ok, data} | {ok: false, code, message}` answer), `what` its own
 * sentence for what deleting does, `deletedText` what the list says after. Without them it is the widget's panel.
 */
export default function DeleteConfirm({ d, onBack, onDeleted, onGone, remove = null, what = null, deletedText = null, backLabel }) {
  const id = useId()
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const input = useRef(null)
  useEffect(() => { input.current?.focus() }, [])
  const name = String(d.name || '')
  const matches = typed === name && name !== ''
  const used = Number.isInteger(d.usedIn) ? d.usedIn : 0
  const described = `${id}-what ${id}-gate${error ? ` ${id}-err` : ''}`

  const submit = async (e) => {
    e.preventDefault()
    if (!matches || busy) return
    setBusy(true)
    setError('')
    const got = typeof remove === 'function' ? await remove(typed)
      : await postJson(`/${encodeURIComponent(String(d.id))}/delete`, { typedName: typed })
    setBusy(false)
    if (got.ok) onDeleted(got.data, deletedText || `“${name}” moved to Recently deleted. It's kept for ${RECENTLY_DELETED_DAYS} days.`)
    else if (got.code === 'unavailable') onGone?.(actionFailure(got))
    else setError(actionFailure(got))
  }

  return (
    <div className={styles.pushPanel} data-testid="my-tools-delete">
      <PanelHead title={`Delete “${name}”?`} onBack={onBack} focusHeading={false} {...(backLabel ? { backLabel } : {})} />
      <form className={p.stack} onSubmit={submit}>
        <p className={p.factsLead} id={`${id}-what`}>
          {what || (
            <>
              {`It moves to Recently deleted for ${RECENTLY_DELETED_DAYS} days, then it is gone for good.`}
              {used > 0 ? ` Your ${notesWord(used)} keep${used === 1 ? 's' : ''} the widget as a snapshot.` : ''}
            </>
          )}
        </p>
        <label className={p.note} htmlFor={id}>
          {'Type '}<strong className={styles.typeName}>{name}</strong>{' to confirm'}
        </label>
        <input ref={input} id={id} className={p.input} value={typed} autoComplete="off" spellCheck={false}
          aria-describedby={described} aria-invalid={error ? true : undefined}
          onChange={(e) => { setTyped(e.target.value); setError('') }} data-testid="delete-typed-name" />
        <p className={p.note} id={`${id}-gate`}>
          {matches ? 'The name matches.' : 'Delete turns on when the name matches exactly.'}
        </p>
        {error && <p className={p.error} role="alert" id={`${id}-err`}>{error}</p>}
        <div className={p.foot}>
          <button type="button" className={p.btn} onClick={onBack}>Cancel</button>
          <button type="submit" className={`${p.btn} ${p.danger}`} aria-disabled={!matches || busy || undefined} aria-busy={busy || undefined}
            aria-describedby={described}>{busy ? 'Deleting…' : 'Delete'}</button>
        </div>
      </form>
    </div>
  )
}
