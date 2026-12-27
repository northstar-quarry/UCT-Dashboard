// A time in the Help area or the support inbox: the short word, with the exact date and time as its title, kept
// current once a minute (lib/supportTime.js). Draws nothing for a missing or unreadable stamp.
import { exactTime, friendlyTime, stampDate, useMinuteTick } from '../../lib/supportTime'

export default function SupportTime({ value, className, prefix = '' }) {
  useMinuteTick()
  const d = stampDate(value)
  if (!d) return null
  return (
    <time className={className} dateTime={d.toISOString()} title={exactTime(value)} data-support-time="">
      {prefix}{friendlyTime(value)}
    </time>
  )
}
