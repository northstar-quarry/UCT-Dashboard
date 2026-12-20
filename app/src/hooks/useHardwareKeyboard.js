import { useSyncExternalStore } from 'react'
import { hasHardwareKeyboard, subscribeHardwareKeyboard } from '../lib/hardwareKeyboard'

/** True once this session has seen a key only a hardware keyboard sends (lib/hardwareKeyboard.js). */
export default function useHardwareKeyboard() {
  return useSyncExternalStore(subscribeHardwareKeyboard, hasHardwareKeyboard, () => false)
}
