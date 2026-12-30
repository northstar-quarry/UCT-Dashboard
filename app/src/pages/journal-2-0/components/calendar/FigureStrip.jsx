import s from './FigureStrip.module.css'

/** A strip of figures, each a small name over its value, with hairlines between them. */
export default function FigureStrip({ children }) {
  return <div className={s.box}><div className={s.strip}>{children}</div></div>
}

/** One of them. `sign` colours it as money won or lost, `note` stands small beside it, `money` hides it in privacy mode. */
export function Figure({ label, value, note = null, sign = 0, money = false }) {
  return (
    <div className={s.figure}>
      <span className={s.label}>{label}</span>
      <span className={s.line}>
        <span className={`${s.value} ${sign > 0 ? s.pos : sign < 0 ? s.neg : ''}`} data-private={money || undefined}>{value}</span>
        {note && <span className={s.note}>{note}</span>}
      </span>
    </div>
  )
}
