// The note a position is about: one the member has, or a new one by its title. Only chosen here; the form makes it and links it
// once the position has an id. `value`: null, { type: 'existing', id, title } or { type: 'new', title }.
import { useEffect, useId, useState } from 'react'
import UIcon from '../../../components/ui/UIcon'
import { PlainButton } from './formParts'
import f from './formParts.module.css'

export default function ThesisNoteField({ value, onChange }) {
  const id = useId()
  const [query, setQuery] = useState('')
  const [found, setFound] = useState(null)   // null: not asked yet, or still asking; 'failed': no answer came
  const words = query.trim()

  useEffect(() => {
    if (value || !words) { setFound(null); return undefined }
    let alive = true
    const t = setTimeout(() => {
      fetch(`/api/j2/notes?q=${encodeURIComponent(words)}&limit=8&sort=updated`, { credentials: 'include' })
        .then((r) => { if (!r.ok) throw new Error(`${r.status}`); return r.json() })
        .then((body) => { if (alive) setFound(body?.notes || []) })
        .catch(() => { if (alive) setFound('failed') })
    }, 300)
    return () => { alive = false; clearTimeout(t) }
  }, [words, value])

  const pick = (next) => { onChange(next); setQuery('') }
  return (
    <div className={f.field}>
      <div className={f.label}>
        {value ? <span className={f.name}>Thesis note</span> : <label className={f.name} htmlFor={id}>Thesis note</label>}
        {value ? (
          <div className={f.picked}>
            <span><UIcon name="document" size={14} gold={false} />{value.title || 'Untitled note'}{value.type === 'new' && <small>new note</small>}</span>
            <PlainButton aria-label="Change the thesis note" onClick={() => onChange(null)}>Change</PlainButton>
          </div>
        ) : (
          <input id={id} type="text" className={f.input} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search your notes, or type a new title" autoComplete="off" />
        )}
      </div>
      {!value && words && (
        <ul className={f.finds}>
          {found === null && <li className={f.findsWait}>Searching…</li>}
          {found === 'failed' && <li className={f.findsWait} role="status">Couldn’t search your notes.</li>}
          {Array.isArray(found) && found.map((n) => (
            <li key={n.id}><button type="button" onClick={() => pick({ type: 'existing', id: n.id, title: n.title })}><UIcon name="document" size={14} gold={false} />{n.title || 'Untitled note'}</button></li>
          ))}
          <li><button type="button" onClick={() => pick({ type: 'new', title: words })}><UIcon name="plus" size={14} gold={false} />Create “{words}”</button></li>
        </ul>
      )}
      {!value && !words && <p className={f.hint}>It stays linked when the position closes.</p>}
    </div>
  )
}
