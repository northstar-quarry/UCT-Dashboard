// app/src/components/chart/YourIndicatorManage.jsx
//
// ⭐⭐ (2026-12-21) RENAME AND DELETE on a row of "Your indicators" (`builder/ownIndicator.js` holds the rules and the
// words). Both are asked IN THE ROW, the house way (`BuilderSheet`'s per-row "Delete? Keep / Delete"): no browser
// dialog, and the member sees WHICH indicator the question is about. One thing is open at a time; a rename or a delete
// that did not happen says so in the row and leaves everything as it was.
//
// ⛔ "Delete" here removes the SAVED indicator. Taking one off this chart is "Remove" (the chip, the inspector).
//
// Every control stops its press from also adding the row to the chart.
import { useEffect, useRef, useState } from 'react'

import { OWN_INDICATOR_WORDS as W, deleteAskLine, renameOwnIndicator, deleteOwnIndicator, isStoredIndicator } from './builder/ownIndicator'
import { NAME_MAX } from './builder/authoring/derivedName'

const quiet = (e) => { e.stopPropagation() }

export default function YourIndicatorManage({ defId, name = '', actionClassName, askClassName, inputClassName, problemClassName,
  rename = renameOwnIndicator, remove = deleteOwnIndicator, onRenamed = null, onDeleted = null }) {
  const [mode, setMode] = useState(null)        // null | 'rename' | 'delete'
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState(null)
  const inputRef = useRef(null)
  useEffect(() => { if (mode === 'rename' && inputRef.current) { inputRef.current.focus(); inputRef.current.select?.() } }, [mode])
  if (!isStoredIndicator(defId)) return null
  const stop = (fn) => (e) => { e.stopPropagation(); fn() }
  const close = () => { setMode(null); setProblem(null) }
  const doRename = async () => {
    if (busy) return
    setBusy(true); setProblem(null)
    const res = await rename(defId, draft)
    setBusy(false)
    if (res && res.ok) { setMode(null); if (!res.unchanged) onRenamed?.(defId, res.name) } else setProblem((res && res.error) || null)
  }
  const doDelete = async () => {
    if (busy) return
    setBusy(true); setProblem(null)
    const res = await remove(defId)
    setBusy(false)
    if (res && res.ok) { setMode(null); onDeleted?.(defId) } else { setMode(null); setProblem((res && res.error) || null) }
  }
  const problemLine = problem
    ? <span role="alert" className={problemClassName} data-testid="your-indicator-problem">{problem}</span> : null
  if (mode === 'rename') {
    return (
      <span data-testid="your-indicator-renaming" style={{ display: 'contents' }} onClick={quiet} onMouseDown={quiet} onPointerDown={quiet}>
        <input ref={inputRef} type="text" className={inputClassName} data-testid="your-indicator-rename-input"
          aria-label={`New name for ${name || 'this indicator'}`} value={draft} maxLength={NAME_MAX} disabled={busy}
          onChange={(e) => { setDraft(e.target.value); setProblem(null) }}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter') { e.preventDefault(); doRename() }
            if (e.key === 'Escape') { e.preventDefault(); close() }
          }} />
        <button type="button" className={actionClassName} data-testid="your-indicator-rename-save" disabled={busy}
          onClick={stop(doRename)}>{W.save}</button>
        <button type="button" className={actionClassName} data-testid="your-indicator-rename-cancel" disabled={busy}
          onClick={stop(close)}>{W.cancel}</button>
        {problemLine}
      </span>
    )
  }
  if (mode === 'delete') {
    return (
      <span data-testid="your-indicator-deleting" style={{ display: 'contents' }} onClick={quiet} onMouseDown={quiet} onPointerDown={quiet}>
        <span className={askClassName} data-testid="your-indicator-delete-ask">{deleteAskLine(name)}</span>
        <button type="button" className={actionClassName} data-testid="your-indicator-delete-keep" disabled={busy}
          onClick={stop(close)}>{W.keep}</button>
        <button type="button" className={actionClassName} data-testid="your-indicator-delete-confirm" disabled={busy}
          aria-label={`Confirm delete ${name || 'this indicator'}`} onClick={stop(doDelete)}>{W.delete}</button>
      </span>
    )
  }
  return (
    <>
      <button type="button" className={actionClassName} data-testid="your-indicator-rename"
        title="Change this indicator’s name everywhere it is used"
        onClick={stop(() => { setDraft(name || ''); setProblem(null); setMode('rename') })}>{W.rename}</button>
      <button type="button" className={actionClassName} data-testid="your-indicator-delete"
        title="Delete this saved indicator (to take it off this chart only, use Remove on the chart)"
        onClick={stop(() => { setProblem(null); setMode('delete') })}>{W.delete}</button>
      {problemLine}
    </>
  )
}
