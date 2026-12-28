/**
 * One line above the pages while the account has a day recap that was not read yet.
 *
 * Props:
 *   onClick(): void   // opens Compass (parent supplies)
 *   onDismiss(): void // marks the recap as read (parent supplies)
 *   day: string       // the day the recap is about
 */

import UIcon from '../../../components/ui/UIcon'
import { dateWord } from '../../../lib/journal-2-0'
import { todayET } from '../lib/calendar'
import p from './analytics/parts.module.css'
import w from './CoachWriting.module.css'
import c from './compass/compass.module.css'

export default function EODRecapBanner({ onClick, onDismiss, day }) {
  return (
    <div role="status" className={c.notice}>
      <UIcon name="compass" size={14} gold={false} />
      <span>{`Compass wrote ${day && day !== todayET() ? `the recap of ${dateWord(day)}` : "today's recap"}.`}</span>
      <button type="button" className={w.act} onClick={onClick}>Read it</button>
      <button type="button" className={p.icon} aria-label="Dismiss" title="Dismiss" onClick={onDismiss}><UIcon name="x" size={14} gold={false} /></button>
    </div>
  )
}
