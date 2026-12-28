// The ONE form that shares something to the Template library: its title there, what it is for, a category, a trading
// style where the item can carry one, and a sentence saying what leaves and that UCT reviews it first. A plain template
// (GalleryPublishForm.jsx), a template with a note type (styles/ShareStyleForm.jsx) and a page layout
// (layout/ShareLayoutForm.jsx) each hand it their own words, `send(values)` and `explain(error)`.
// The SERVER builds what leaves; this only names it. A submission waits for a reviewer before anyone else sees it.
// ⛔ Lazy-only: every caller is a lazy chunk.
import { useEffect, useId, useRef, useState } from 'react'
import ChoiceMenu from '../../../../../components/chart/ChoiceMenu'
import { GALLERY_CATEGORIES } from '../../../lib/templateGallery'
import { TRADING_STYLES } from '../../../lib/styleLibrary'
import p from './parts.module.css'

const MAX_TITLE = 80          // template_gallery.MAX_TITLE_CHARS
const MAX_DESCRIPTION = 280   // template_gallery.MAX_DESCRIPTION_CHARS
const choices = (first, list) => [{ value: '', label: first }, ...list.map((c) => ({ value: c.key, label: c.label }))]

/**
 * @param label    the form's accessible name
 * @param name     what it is called now: the title's starting value
 * @param note     what is shared, what is left out, and who reviews it
 * @param warning  a sentence about THIS share, above the button
 * @param tradingStyles offer the trading style
 * @param send     `({title, description, category, tradingStyle}) => Promise`; what it does on success is the caller's
 * @param explain  `(error) => sentence`
 * @param onBusy   `(inFlight) => void`
 * @param onCancel draws Cancel: only where the form is not a window of its own
 */
export default function ShareForm({ label, name = '', note, warning = null, tradingStyles = true, send, explain, onBusy, onCancel = null }) {
  const uid = useId()
  const [title, setTitle] = useState(name)
  const [description, setDescription] = useState('')
  const [category, setCategory] = useState('')
  const [tradingStyle, setTradingStyle] = useState('')
  const [working, setWorking] = useState(false)
  const [error, setError] = useState(null)
  const titleRef = useRef(null)
  useEffect(() => { titleRef.current?.focus() }, [])

  const submit = async (e) => {
    e.preventDefault()
    if (working || !title.trim() || !category) return
    setWorking(true)
    onBusy?.(true)
    setError(null)
    try {
      await send({ title, description, category, ...(tradingStyles ? { tradingStyle } : {}) })
    } catch (err) {
      setError(explain(err))
      setWorking(false)
      onBusy?.(false)
    }
  }

  return (
    <form className={p.stack} onSubmit={submit} aria-label={label}>
      <label className={p.field} htmlFor={`${uid}-title`}>
        <span>Title in the library</span>
        <input id={`${uid}-title`} ref={titleRef} type="text" className={p.input} value={title} maxLength={MAX_TITLE} required
          onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className={p.field} htmlFor={`${uid}-desc`}>
        <span>What it&apos;s for (optional)</span>
        <textarea id={`${uid}-desc`} className={p.input} rows={3} maxLength={MAX_DESCRIPTION} value={description}
          onChange={(e) => setDescription(e.target.value)} />
      </label>
      <div>
        <div className={p.setting}>
          <span className={p.settingName}>Category</span>
          <ChoiceMenu value={category} ariaLabel="Category" onChange={setCategory} options={choices('Choose a category', GALLERY_CATEGORIES)} />
        </div>
        {tradingStyles && (
          <div className={p.setting}>
            <span className={p.settingName}>Trading style (optional)</span>
            <ChoiceMenu value={tradingStyle} ariaLabel="Trading style" onChange={setTradingStyle} options={choices('None', TRADING_STYLES)} />
          </div>
        )}
      </div>
      <p className={p.note} id={`${uid}-what`}>{note}</p>
      {warning && <p className={p.warn}>{warning}</p>}
      {error && <p className={p.error} role="alert">{error}</p>}
      <div className={p.actions}>
        <button type="submit" className={`${p.btn} ${p.main}`} aria-describedby={`${uid}-what`}
          disabled={working || !title.trim() || !category}>
          {working ? 'Sending…' : 'Submit for review'}
        </button>
        {onCancel && <button type="button" className={p.btn} onClick={onCancel} disabled={working}>Cancel</button>}
      </div>
    </form>
  )
}
