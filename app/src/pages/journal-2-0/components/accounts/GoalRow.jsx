import s from './GoalRow.module.css'

/**
 * How far something is: its name, a bar, and the figure in words ("+$250 of $500"). `done` is the part of the way, 0 to 1.
 * `note` stands small under the name, `end` and `children` close the row (a percentage, a button); without them the figure does.
 */
export default function GoalRow({ name, done = 0, amount, note = null, end = null, children = null }) {
  const last = !end && !children
  return (
    <li className={s.row}>
      <span className={s.name}>{name}{note && <span className={s.note}>{note}</span>}</span>
      <span className={s.bar} aria-hidden="true"><span className={s.fill} style={{ width: `${Math.max(0, Math.min(1, done || 0)) * 100}%` }} /></span>
      <span className={`${s.amount} ${last ? s.last : ''}`}>{amount}</span>
      {!last && <><span className={s.end}>{end}</span><span>{children}</span></>}
    </li>
  )
}
