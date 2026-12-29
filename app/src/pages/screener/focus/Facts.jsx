// Short facts said one after another with a dot between them: "Sol-Gel Technologies · Biotechnology". The app's type sets a
// typed " · " so tight that two facts read as one, so the dot gets its room here. The text itself stays what it was.
import { Fragment } from 'react'
import css from './Facts.module.css'

/** The dot alone, for a line whose facts are drawn one by one. Its spaces are the line's own, so it is read out as it was. */
export const Dot = () => <> <span className={css.dot}>·</span> </>

/** Facts, or anything as short, on as many lines as they need: each stays whole, and no line starts with a dot. */
export const Parts = ({ parts, tip }) => (
  <span className={css.wrap}>{parts.map((part, i) => <span key={i} className={css.part} title={(!i && tip) || undefined}>{i > 0 && <span className={css.dot}> · </span>}{part}</span>)}</span>
)

/** `text`: the facts, joined by " · ". `wrap`: on as many lines as they need. A line then breaks between two facts, never inside
 *  a short one, and none starts with a dot. `tip`: the first fact's own, when they wrap. */
export default function Facts({ text, wrap = false, tip }) {
  const parts = String(text || '').split(' · ')
  if (wrap) return <Parts parts={parts} tip={tip} />
  if (parts.length < 2) return text || null
  return <span>{parts.map((part, i) => <Fragment key={i}>{i > 0 && <Dot />}{part}</Fragment>)}</span>
}
