/**
 * Day attachments: chart links and pictures (5 at most), one row each. They are saved with the day's notes, and only they
 * are sent (the server keeps the rest).
 */

import { useEffect, useId, useRef, useState } from 'react'
import UIcon from '../../../../components/ui/UIcon'
import Input from '../../../../components/ui/Input'
import RemovedLine from './RemovedLine'
import p from '../pageParts.module.css'
import styles from './DayAttachments.module.css'

const MAX_ATTACHMENTS = 5
const PICTURES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
const TOO_BIG = 'That picture is larger than 5 MB.'

/** What was typed as an address a browser can open ("tradingview.com/x/1" gets its https), or null. */
function webAddress(typed) {
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(typed) ? typed : `https://${typed}`)
    return /^https?:$/.test(url.protocol) && url.hostname.includes('.') ? url.href : null
  } catch {
    return null
  }
}

/** What a row is called: its own name, else its address without the part nobody reads. */
const nameOf = (a) => a.label || (a.kind === 'image' ? 'Picture' : String(a.url).replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))

export default function DayAttachments({ date, attachments = [], onSave }) {
  const latest = useRef(attachments)      // an upload takes a while: a link added meanwhile stays
  useEffect(() => { latest.current = attachments })
  const titleId = useId()
  const fileRef = useRef(null)
  const linkBtn = useRef(null)
  const [adding, setAdding] = useState(false)
  const [linkUrl, setLinkUrl] = useState('')
  const [linkLabel, setLinkLabel] = useState('')
  const [uploading, setUploading] = useState(false)
  const [saving, setSaving] = useState(false)    // this list, not a note of the day
  const [removed, setRemoved] = useState(null)   // { at, item }
  const [error, setError] = useState(null)

  const isFull = attachments.length >= MAX_ATTACHMENTS

  const save = async (next) => {
    setSaving(true)
    const ok = await onSave({ attachments: next })
    setSaving(false)
    return ok
  }

  const closeLink = () => {
    setAdding(false)
    setLinkUrl('')
    setLinkLabel('')
    setError(null)
    requestAnimationFrame(() => linkBtn.current?.focus())
  }

  const addLink = async (e) => {
    e.preventDefault()
    const url = webAddress(linkUrl.trim())
    if (!url) { setError('That is not a web address. It looks like tradingview.com/x/abc123.'); return }
    setError(null)
    setRemoved(null)
    const ok = await save([...attachments, { kind: 'link', url, label: linkLabel.trim(), addedAt: new Date().toISOString() }])
    if (ok) closeLink()
    else setError('Couldn’t save the link. Try again.')
  }

  const remove = async (at) => {
    setError(null)
    setRemoved(null)
    const ok = await save(attachments.filter((_, i) => i !== at))
    if (ok) setRemoved({ at, item: attachments[at] })
    else setError('Couldn’t remove it. Try again.')
  }

  const undo = async () => {
    const { at, item } = removed
    setRemoved(null)
    const ok = await save([...attachments.slice(0, at), item, ...attachments.slice(at)])
    if (!ok) setError('Couldn’t put it back. Try again.')
  }

  const onFileChosen = async (e) => {
    const input = e.target
    const file = input.files?.[0]
    if (!file) return
    setRemoved(null)
    const refused = file.size > 5 * 1024 * 1024 ? TOO_BIG
      : !PICTURES.includes(file.type) ? 'That file is not a picture this page can show. Use a PNG, JPG, GIF or WebP.'
      : null
    setError(refused)
    if (refused) { input.value = ''; return }

    const formData = new FormData()
    formData.append('file', file)
    setUploading(true)
    try {
      const res = await fetch(`/api/j2/calendar/day/${date}/attachments`, { method: 'POST', credentials: 'include', body: formData })
      if (!res.ok) throw Object.assign(new Error(`${res.status}`), { status: res.status })
      const uploaded = await res.json() // { kind, url, label, addedAt }
      const ok = await save([...latest.current, uploaded])
      if (!ok) throw new Error('the day was not saved')
    } catch (err) {
      console.error('Failed to upload attachment:', err)
      // Refused for its size: the one failure that trying again cannot fix.
      setError(err?.status === 413 ? `${TOO_BIG} Nothing was added.` : 'Couldn’t upload this picture. Nothing was added: try again.')
    } finally {
      setUploading(false)
      input.value = ''
    }
  }

  return (
    <section className={p.card} aria-labelledby={titleId}>
      <div className={styles.head}>
        <h2 id={titleId} className={p.title}>Attachments</h2>
        {attachments.length > 0 && <span className={styles.count}>{attachments.length} of {MAX_ATTACHMENTS}</span>}
      </div>

      {attachments.length > 0 && (
        <ul className={styles.list}>
          {attachments.map((a, i) => (
            <li key={`${a.url}${i}`} className={styles.item}>
              <a href={a.url} target="_blank" rel="noreferrer" className={styles.open}>
                {a.kind === 'image'
                  ? <img className={styles.thumb} src={a.url} alt="" />
                  : <span className={styles.thumb}><UIcon name="link" size={14} gold={false} /></span>}
                <span className={styles.name}>{nameOf(a)}</span>
              </a>
              <button type="button" className={styles.remove} onClick={() => remove(i)} aria-label={`Remove ${nameOf(a)}`} title="Remove" disabled={saving}>
                <UIcon name="x" size={13} gold={false} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {attachments.length === 0 && !adding && <p className={`${p.quiet} ${styles.empty}`}>A chart link or a picture that belongs to this day.</p>}
      {removed && <RemovedLine what={nameOf(removed.item)} onUndo={undo} onDone={() => setRemoved(null)} />}

      {adding && !isFull && (
        <form className={styles.form} onSubmit={addLink} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); closeLink() } }}>
          <Input aria-label="Link URL" type="text" inputMode="url" value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} placeholder="Paste a chart link" className={styles.input} autoFocus />
          <Input aria-label="Link label" type="text" value={linkLabel} onChange={(e) => setLinkLabel(e.target.value)} placeholder="Name (optional)" className={styles.input} />
          <button type="submit" className={p.btn} disabled={!linkUrl.trim() || saving}>Add link</button>
          <button type="button" className={`${p.btn} ${styles.cancel}`} onClick={closeLink}>Cancel</button>
        </form>
      )}
      {!adding && !isFull && (
        <div className={p.btns}>
          <button type="button" ref={linkBtn} className={p.btn} onClick={() => { setError(null); setAdding(true) }}>
            <UIcon name="link" size={13} gold={false} />Add a link
          </button>
          <button type="button" className={p.btn} onClick={() => fileRef.current?.click()} disabled={uploading || saving} title="PNG, JPG, GIF or WebP, up to 5 MB">
            <UIcon name="camera" size={14} gold={false} />{uploading ? 'Uploading…' : 'Add a picture'}
          </button>
        </div>
      )}
      {isFull && <p className={p.quiet}>A day holds {MAX_ATTACHMENTS} attachments. Remove one to add another.</p>}
      <Input aria-label="Attach an image" ref={fileRef} type="file" accept={PICTURES.join(',')} className={styles.file} onChange={onFileChosen} disabled={isFull} />

      {error && <p className={`${p.wrong} ${styles.wrong}`} role="alert">{error}</p>}
    </section>
  )
}
