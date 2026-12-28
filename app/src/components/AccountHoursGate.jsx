// components/AccountHoursGate.jsx — WHERE the shell loads the code that tells the device store the account's hours
// (2026-12-28, review of #6708). In the entry (Layout imports it), so it imports React and the switch, and nothing else.
//
// ⛔ AccountHours IS NOT A SHELL CHUNK. It reads the member's chart settings, and those imports reach the chart engine
// (./chart/pane/ownChartSettings -> chartDefaults -> engine: 789 KB compressed). Layout used to mount it for every browser
// whose extended-hours switch was on, so with the switch on for members every page of the app, a phone's included, would
// have fetched and parsed the chart engine. It is mounted here only when BOTH hold:
//   1. a device client on this page has asked for the account's word AND a chart has painted here (data/deviceStore/
//      ethSwitch.js `accountHoursAsked`, raised by extHours.onEthPacksWanted once lib/firstChartPaint says so): the device
//      store runs here and the chart code, StockChart's, is already loaded;
//   2. the switch is on for this browser (`ethSwitchOn`).
// That never happens on a page with no chart, on a phone or tablet, or where the store is off or killed: nothing is fetched there,
// and that page's bytes are what they were. Rails: AccountHoursGate.test.jsx.
import { lazy, useSyncExternalStore } from 'react'
import { ethSwitchOn, accountHoursAsked, onAccountHoursAsked } from '../data/deviceStore/ethSwitch'

// Plain lazy with a null fallback (Layout's Suspense): a chunk that fails to load must never reach an error screen.
const AccountHours = lazy(() => import('./AccountHours').catch(() => ({ default: () => null })))
const never = () => false

/** Renders nothing; mounts AccountHours (which renders nothing either) once a device client waits for it and the switch is on. */
export default function AccountHoursGate() {
  const asked = useSyncExternalStore(onAccountHoursAsked, accountHoursAsked, never)
  return asked && ethSwitchOn() ? <AccountHours /> : null
}
