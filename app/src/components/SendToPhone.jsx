// The mounts of "Send to my phone" (Lane P, roadmap X8). Hosts render THESE, so the control itself (its status read,
// its send, its styles: components/SendToPhoneButton.jsx) and the Morning Wire's per-segment buttons
// (components/wire/WireSectionSend.jsx) are lazy chunks and cost a page's first paint nothing.
//
// ONE gate here decides that neither chunk is even FETCHED in an app that receives the member's notifications itself
// (the phone app is the destination, never the sender): by capability, never by platform name. It is a saving, not
// the rule: whether the control may be drawn is decided in one place, lib/sendToPhone.js `isSenderDevice`.
import { lazy, Suspense } from 'react'
import { hasNativeCapability } from '../lib/nativeBridge'

const SendToPhoneButton = lazy(() => import('./SendToPhoneButton').catch(() => ({ default: () => null })))
const WireSectionSend = lazy(() => import('./wire/WireSectionSend').catch(() => ({ default: () => null })))

const isTheDestination = () => hasNativeCapability('native-push')

export default function SendToPhone(props) {
  if (isTheDestination()) return null
  return <Suspense fallback={null}><SendToPhoneButton {...props} /></Suspense>
}

/** The Morning Wire's mount: `rootRef` = the element the brief is written into, `html` = the brief (re-run on change). */
export function SendToPhoneWire(props) {
  if (isTheDestination()) return null
  return <Suspense fallback={null}><WireSectionSend {...props} /></Suspense>
}
