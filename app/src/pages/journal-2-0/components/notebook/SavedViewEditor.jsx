import { useId, useState } from 'react'
import Window from './library/Window'
import p from './library/parts.module.css'

/**
 * Wave E — the "Save current view" prompt. Deliberately just a name field:
 * the filter/sort state to save is already fully determined by the caller
 * (NotebookTab's current propertyFilter/propertySort + chosen viewType) --
 * this component's only job is naming it, matching the small-footprint
 * "saving a view" affordance the checkpoint calls for, not a second
 * filter-builder UI.
 */
export default function SavedViewEditor({ open, onClose, onSave }) {
  const id = useId()
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)

  const handleSave = async () => {
    const trimmed = name.trim()
    if (!trimmed || saving) return
    setSaving(true)
    setError(null)
    try {
      await onSave(trimmed)
      setName('')
    } catch {
      setError("Couldn't save the view. Try again.")
    } finally {
      setSaving(false)
    }
  }

  return (
    // Wave 8 (8A): a save that fails is announced.
    <Window open={open} onClose={onClose} title="Save view" maxWidth={420}
      footer={(
        <button type="button" className={`${p.btn} ${p.main}`} onClick={handleSave} disabled={saving || !name.trim()}>
          {saving ? 'Saving…' : 'Save view'}
        </button>
      )}>
      <div className={p.stack}>
        <label className={p.field} htmlFor={id}>
          Name
          <input id={id} type="text" className={p.input} value={name} placeholder="Active ideas" autoFocus maxLength={80}
            onChange={(e) => { setName(e.target.value); setError(null) }}
            onKeyDown={(e) => { if (e.key === 'Enter') handleSave() }} />
        </label>
        {error && <p className={p.error} role="alert">{error}</p>}
        <p className={p.note}>It keeps this layout, its filters and its order, and opens from the View menu.</p>
      </div>
    </Window>
  )
}
