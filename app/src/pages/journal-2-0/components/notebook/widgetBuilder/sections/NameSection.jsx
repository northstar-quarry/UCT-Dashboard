import { useId } from 'react'
import Section from './Section'
import p from '../../library/parts.module.css'

/**
 * "Name it": pre-filled from what was picked ("Net P&L by setup, last 90 days", the server's own `defaultName`), and
 * following the picks until the member types in it; from then on it is theirs (spec 5.2). Clearing it hands it back.
 */
export default function NameSection({ name, nameTouched, subtitle, onName, onSubtitle }) {
  const hintId = useId()
  return (
    <Section id="name" title="Name it">
      <input className={p.input} aria-label="Name" value={name} maxLength={200} aria-describedby={hintId}
        autoComplete="off" onChange={(e) => onName(e.target.value)} />
      <p className={p.note} id={hintId}>
        {nameTouched ? 'Your name. Clear it to follow what you pick again.' : 'Follows what you pick until you type your own.'}
      </p>
      <label className={p.field}>
        Subtitle (optional)
        <input className={p.input} value={subtitle} maxLength={200} autoComplete="off"
          onChange={(e) => onSubtitle(e.target.value)} />
      </label>
    </Section>
  )
}
