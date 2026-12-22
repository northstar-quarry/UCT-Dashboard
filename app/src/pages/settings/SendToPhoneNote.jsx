// Settings > Privacy & data > "Pick up where you left off": two lines about Send to my phone (Lane P, roadmap X8).
//
// The control itself is drawn only once a phone is connected, so a member without one never meets it. THIS is the
// place that says the feature exists and how to connect a phone: a sentence in a card they opened, never a prompt on
// a page they are working in. It says nothing while the feature cannot work at all (push not armed, the switch off,
// no paid plan) and nothing on a phone (the phone is where it arrives).
import { useSendToPhone } from '../../components/SendToPhoneButton'

/** "iPhone", "iPhone and Android phone": each kind of connected phone once. Pure. */
export function phoneNames(phones) {
  const names = [...new Set((Array.isArray(phones) ? phones : []).map((p) => p?.label).filter(Boolean))]
  if (names.length <= 1) return names[0] || 'phone'
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

// The card's paragraphs have no space of their own; this one starts a second subject.
const APART = { marginTop: 12 }

export default function SendToPhoneNote() {
  const { can, status } = useSendToPhone({ fresh: true })
  if (can) {
    return (
      <p data-testid="send-to-phone-note" style={APART}>
        <strong>Send to my phone</strong> is connected to your {phoneNames(status.phones)}. Use it from a chart&rsquo;s
        Share menu, a ticker&rsquo;s menu, a price alert, a Morning Wire section, a research page or a note&rsquo;s
        Share sheet: your phone gets a notification that opens it in the UCT app. Nothing about what you send is kept.
      </p>
    )
  }
  if (status?.reason === 'no_phone') {
    return (
      <p data-testid="send-to-phone-note" style={APART}>
        <strong>Send to my phone</strong> opens what you are looking at here in the UCT app on your phone.{' '}
        {status.message}
      </p>
    )
  }
  return null
}
