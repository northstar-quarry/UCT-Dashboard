// The mount of "Send to my phone" (Lane P, roadmap X8). Hosts render THIS, so the control itself (its status read,
// its send, its styles: components/SendToPhoneButton.jsx) is a lazy chunk and costs a page's first paint nothing.
//
// It is not even fetched in an app that receives the member's notifications itself (the phone app is the destination,
// never the sender): by capability, never by platform name. Everything else about when it shows is in the button.
import { lazy, Suspense } from 'react'
import { hasNativeCapability } from '../lib/nativeBridge'

const SendToPhoneButton = lazy(() => import('./SendToPhoneButton').catch(() => ({ default: () => null })))

export default function SendToPhone(props) {
  if (hasNativeCapability('native-push')) return null
  return <Suspense fallback={null}><SendToPhoneButton {...props} /></Suspense>
}
