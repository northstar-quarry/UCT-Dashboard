import { useEffect, useSyncExternalStore } from 'react'
import { hasHardwareKeyboard, installHardwareKeyboardDetect, subscribeHardwareKeyboard } from '../lib/hardwareKeyboard'

/** True once this session has seen a key only a hardware keyboard sends (lib/hardwareKeyboard.js). Mounting it starts
 *  the (idempotent) detector: it is installed by the surfaces that show key hints, never by the app's first-open code. */
export default function useHardwareKeyboard() {
  useEffect(() => { installHardwareKeyboardDetect() }, [])
  return useSyncExternalStore(subscribeHardwareKeyboard, hasHardwareKeyboard, () => false)
}
