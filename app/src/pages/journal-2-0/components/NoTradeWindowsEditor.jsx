/**
 * The hours a member does not trade in: from, to and a name for each, Eastern time.
 *
 * Fully controlled: the parent owns `value`, and `onChange(nextArray)` runs on any keystroke or press. `problems[i]` is what is
 * wrong with row i, said under it.
 */
import { useEffect, useRef } from 'react'
import UIcon from '../../../components/ui/UIcon'
import f from './formParts.module.css'
import s from './NoTradeWindowsEditor.module.css'

export default function NoTradeWindowsEditor({ value = [], onChange, problems = [] }) {
  const box = useRef(null)
  const was = useRef(value.length)
  // A new row is written in at once; after one was taken away the keyboard stands on the button that adds one.
  useEffect(() => {
    if (value.length > was.current) box.current?.querySelector('[data-row]:last-of-type input')?.focus()
    if (value.length < was.current) box.current?.querySelector('[data-add]')?.focus()
    was.current = value.length
  }, [value.length])

  const put = (i, patch) => onChange(value.map((row, at) => (at === i ? { ...row, ...patch } : row)))
  const time = (row, i, key, name) => (
    <input
      type="time" className={f.input} aria-label={`No-trade time ${i + 1}, ${name}`} aria-invalid={problems[i] ? true : undefined}
      value={row[key]} onChange={(e) => put(i, { [key]: e.target.value })}
    />
  )

  return (
    <div ref={box} className={s.times}>
      {value.map((row, i) => (
        <div key={i} data-row="">
          <div className={s.row}>
            {time(row, i, 'start', 'from')}
            <span className={s.to}>to</span>
            {time(row, i, 'end', 'to')}
            <input
              type="text" className={`${f.input} ${s.name}`} aria-label={`No-trade time ${i + 1}, name`} placeholder="Name, e.g. Lunch"
              value={row.label || ''} onChange={(e) => put(i, { label: e.target.value })}
            />
            <button type="button" className={f.tool} aria-label={`Remove no-trade time ${i + 1}`} title="Remove" onClick={() => onChange(value.filter((_, at) => at !== i))}>
              <UIcon name="x" size={14} gold={false} />
            </button>
          </div>
          {problems[i] && <p className={s.wrong} role="alert">{problems[i]}</p>}
        </div>
      ))}
      <button type="button" className={s.add} data-add="" onClick={() => onChange([...value, { start: '', end: '', label: '' }])}>
        <UIcon name="plus" size={14} gold={false} />Add a time
      </button>
    </div>
  )
}
