// What a page about one thing is made of (a trade, a position): the strip of figures it opens with, cards that open, and
// named fields. The look of the whole page, its head included, is in pageParts.module.css, so every card on it matches
// whichever file draws it.
import { useId, useState } from 'react'
import p from './pageParts.module.css'

/** One figure of a strip: a small name over its value. */
export function Figure({ name, title, children }) {
  return (
    <div className={p.figure} title={title}>
      <div className={p.figureName}>{name}</div>
      <div className={p.figureValue}>{children}</div>
    </div>
  )
}

/** A figure that is not there: a dash, with the reason for a mouse and for a screen reader. */
export function NoFigure({ why }) {
  return <span className={p.figureNone} title={why}>—<span className="sr-only"> {why}</span></span>
}

/** A result in the member's own up and down colours. `big`: the one figure the page is about. */
export function Signed({ n, big = false, children, ...rest }) {
  const tone = n > 0 ? p.pos : n < 0 ? p.neg : ''
  return <span className={big ? `${p.big} ${tone}` : tone} {...rest}>{children}</span>
}

/** A card that is folded until asked for: its name is the button, with the one fact most people want beside it (`note`).
 *  What it holds is built when it is first opened (a chart in it loads then, not with the page) and stays built, so
 *  closing and opening it again costs nothing. */
export function Fold({ title, note = null, testId, children }) {
  const [open, setOpen] = useState(false)
  const [built, setBuilt] = useState(false)
  const id = useId()
  return (
    <section className={`${p.card} ${p.fold}`} aria-labelledby={id} data-testid={testId}>
      <h2 className={p.foldHead}>
        <button type="button" id={id} className={p.foldBtn} aria-expanded={open} onClick={() => { setBuilt(true); setOpen(!open) }}>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4.5 3l3 3-3 3" /></svg>
          {title}
          {note && <>{' '}<span className={p.foldNote}>{note}</span></>}
        </button>
      </h2>
      {built && <div className={p.foldBody} hidden={!open}>{children}</div>}
    </section>
  )
}

/** One named thing the member fills in: the name on the left, the control beside it (under it on a phone). */
export function Field({ label, htmlFor, children, ...rest }) {
  return (
    <div className={p.field} {...rest}>
      {htmlFor ? <label className={p.fieldName} htmlFor={htmlFor}>{label}</label> : <span className={p.fieldName}>{label}</span>}
      <div className={p.fieldBody}>{children}</div>
    </div>
  )
}
