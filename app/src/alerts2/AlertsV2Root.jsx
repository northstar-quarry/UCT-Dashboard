// app/src/alerts2/AlertsV2Root.jsx — Alerts v2's app-wide surfaces, mounted once at the app root (App.jsx).
// The center alert, the quick alert popup, the Alert settings window and the Create alert window. Signed out: nothing mounts.
import { useContext } from 'react'
import { AuthContext } from '../context/AuthContext'
import AlertPopHost from './AlertPopHost'
import QuickAlertHost from './QuickAlertHost'
import AlertSettingsHost from './AlertSettingsHost'
import CreateAlertHost from './CreateAlertHost'

export default function AlertsV2Root() {
  const auth = useContext(AuthContext)
  if (!auth?.user?.id) return null
  return (
    <>
      <AlertPopHost />
      <QuickAlertHost />
      <AlertSettingsHost />
      <CreateAlertHost />
    </>
  )
}
