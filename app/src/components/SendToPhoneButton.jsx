// "Send to my phone" (Lane P, roadmap X8): ONE control, drawn wherever a member looks at something worth opening on
// the phone (the chart's Share menu, the ticker hub and the ticker menu, a price alert's row, the Morning Wire, a
// research page, a note's Share sheet). A press sends one notification to the member's own phones; a tap on it opens
// that view in the UCT app. What may be sent and what is stored (nothing): api/services/send_to_phone.py.
//
// ⛔ DRAWS NOTHING unless it can work: signed in, on a device that is not itself the phone (lib/sendToPhone.js
// `isSenderDevice`), and the server says a phone is connected and push is on (GET /api/me/send-to-phone, one read a
// page shares). So while push is not armed, on a phone, or for a member with no phone, every host looks as it did.
// The answer is a toast (lib/appToast.js), never an alert().
//
// A lazy chunk: hosts mount components/SendToPhone.jsx, so none of this is in a page's first paint.
import { useEffect, useState, useSyncExternalStore } from 'react'
import UIcon from './ui/UIcon'
import { showAppToast } from '../lib/appToast'
import { onPrefsUserChange, prefsUser } from '../lib/prefsSession'
import {
  canSend, getSendToPhoneStatus, isSenderDevice, loadSendToPhoneStatus, ownStatus, resolveTarget, sendToPhone,
  subscribeSendToPhone,
} from '../lib/sendToPhone'
import styles from './SendToPhoneButton.module.css'

export const LABEL = 'Send to my phone'

// WHO IS SIGNED IN comes from lib/prefsSession.js (AuthContext publishes the member there once /api/auth/me has
// answered), not from the React context: this control is mounted inside hosts all over the app, and a context read
// would make every one of them depend on an AuthProvider being above it. Null = signed out, or not answered yet.
const subscribeMember = (fn) => onPrefsUserChange(() => fn())
const memberId = () => prefsUser() || null
const useMemberId = () => useSyncExternalStore(subscribeMember, memberId, memberId)

/**
 * The member's Send to my phone state on this device: `{ can, status }`. `status` is the server's answer for THIS
 * member (null before one, on a device that never sends, and signed out). Asks once per page; `fresh` asks again
 * (Settings shows the current truth).
 */
export function useSendToPhone({ fresh = false } = {}) {
  const uid = useMemberId()
  const [sender] = useState(() => isSenderDevice())
  const status = useSyncExternalStore(subscribeSendToPhone, getSendToPhoneStatus, getSendToPhoneStatus)
  useEffect(() => {
    if (uid && sender) loadSendToPhoneStatus(uid, { force: fresh })
  }, [uid, sender, fresh])
  const mine = sender ? ownStatus(status, uid) : null
  return { can: canSend(mine), status: mine }
}

/** True when the control may be drawn for the signed-in member on this device. */
export const useCanSendToPhone = () => useSendToPhone().can

/**
 * Props: WHAT to send is one of `ticker`, `chart` ({ symbol, tf }), `alert` ({ symbol, id }), `path` (+ `title`), or
 * nothing = the place on screen (lib/sendToPhone.js `resolveTarget`). HOW it looks is the host's: `className` replaces
 * the default pill (a menu passes its own row class), `iconClassName` wraps the icon the way the host's rows do,
 * `iconOnly` hides the words (the name stays for a screen reader). `onSent` runs after a send that went.
 */
export default function SendToPhoneButton({
  ticker, chart, alert, path, title, label = LABEL, ariaLabel, className, iconClassName, iconSize, iconStyle,
  iconOnly = false, onSent, testId = 'send-to-phone',
}) {
  const uid = useMemberId()
  const [busy, setBusy] = useState(false)
  const can = useCanSendToPhone()
  if (!can) return null

  const onClick = async () => {
    if (busy) return
    const target = resolveTarget({ ticker, chart, alert, path, title })
    if (!target) return
    setBusy(true)
    try {
      const out = await sendToPhone(target)
      showAppToast(out.message, out.tone)
      // "No phone is connected" (it was removed, or its token died): the next read hides the control.
      if (!out.ok && out.result?.reason) loadSendToPhoneStatus(uid, { force: true })
      if (out.ok) onSent?.(out.result)
    } finally {
      setBusy(false)
    }
  }

  // alone in a list row the glyph is the whole cue, so it is drawn a little larger than beside its words
  const icon = <UIcon name="sendToPhone" size={iconSize || (iconOnly ? 17 : 14)} style={iconStyle} />
  return (
    <button
      type="button"
      className={className || (iconOnly ? `btn btn-ghost btn-sm ${styles.icon}` : `btn btn-secondary btn-sm ${styles.pill}`)}
      onClick={onClick}
      disabled={busy}
      aria-label={ariaLabel || (iconOnly ? label : undefined)}
      title={iconOnly ? (ariaLabel || label) : undefined}
      data-testid={testId}
    >
      {iconClassName ? <span className={iconClassName} aria-hidden="true">{icon}</span> : icon}
      {!iconOnly && <span>{label}</span>}
    </button>
  )
}
