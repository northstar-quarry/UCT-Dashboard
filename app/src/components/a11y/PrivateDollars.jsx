// app/src/components/a11y/PrivateDollars.jsx
//
// A sentence the SERVER wrote about the member's own money ("You're down $1,240 today — past 75% of your daily loss
// limit"): the dollar figures in it carry the privacy mask (lib/privacyMode.js), the words stay. Used for Compass
// interventions and the coach strip's rows, whose text arrives ready-made. Rail: components/a11y/privacyCensus.test.jsx.
import { splitDollars } from '../../lib/privacyMode'

export default function PrivateDollars({ text }) {
  if (typeof text !== 'string') return text ?? null
  return splitDollars(text).map((part, i) => (part.money ? <span key={i} data-private>{part.text}</span> : part.text))
}
