/**
 * Whether Compass is turned off for this account ("Compass, the trading coach" in the account's settings). The server then
 * refuses every question and every new review; what it wrote before can still be read.
 *
 *   off: true only when the settings of this account say so: not while they are read, and not for All accounts, whose
 *     settings are those of the first account.
 *   openSettings: opens the account's settings, or null where the frame does not hand that down (the cards of a board).
 */
import { useOutletContext } from 'react-router-dom'
import useJ2Settings from './useJ2Settings'

export default function useCompassOff(accountId) {
  const { settings, accountId: settingsOf } = useJ2Settings()
  const { openSettings = null } = useOutletContext() || {}
  return { off: accountId != null && accountId === settingsOf && settings?.compassEnabled === false, openSettings }
}
