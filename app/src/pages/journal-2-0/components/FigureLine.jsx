/**
 * One line of figures, each a small name over its value, with nothing around any of them: over the open book and over the trade log,
 * and on a board by itself. In a narrow card they stand three to a row, the `lead` on a row of its own.
 */
import s from './FigureLine.module.css'

export default function FigureLine({ children, ...rest }) {
  return <div className={s.line} {...rest}>{children}</div>
}

export function Stat({ name, lead = false, children, ...rest }) {
  return (
    <div className={lead ? `${s.stat} ${s.lead}` : s.stat} {...rest}>
      <div className={s.name}>{name}</div>
      <div className={s.value}>{children}</div>
    </div>
  )
}

/** What a figure is out of, smaller, beside it. `under`: a few words about it, on a line of their own. */
export function Beside({ children, under = false }) {
  return <span className={under ? `${s.beside} ${s.under}` : s.beside}>{children}</span>
}
