import { useEffect } from 'react'
import usePreferences from '../hooks/usePreferences'
import { resolveOwnChartMergedSettings } from './chart/pane/ownChartSettings'
import { resolveShowExtended } from '../utils/viewSession'
import { setAccountHours } from '../data/deviceStore/extHours'

const KEYS = ['chart_settings', 'charts_workspace_layout', 'charts_default_chart_widget']

/** Tells the device store whether the member's own chart shows extended hours (data/deviceStore/extHours.js). Mounted
 *  only while that switch is on (Layout). Renders nothing. */
export default function AccountHours() {
  const { prefs, loading, provisional, readFailed } = usePreferences(true, { keys: KEYS })
  // (until the preferences are really read the defaults stand in, and theirs is ON: not the account's word)
  const known = !loading && !provisional && !readFailed
  const on = known && resolveShowExtended(resolveOwnChartMergedSettings(prefs))
  useEffect(() => { setAccountHours(on, known) }, [on, known])
  return null
}
