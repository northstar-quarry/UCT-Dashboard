// Settings → Account & security → "Require Face ID to open UCT" (App Store readiness, audit rank 1c).
//
// The iOS app's own Face ID / passcode lock, switched by the member. The lock itself lives in the shell
// (uct-ios UCTShell: asked at launch and after 60 s in the background, only for a signed-in member);
// this card only reads and sets it through lib/nativeBridge.js (capability `biometric`:
// biometric.isAvailable / getLock / setLock). Face ID runs on the device: the site never sees it.
//
// ⛔ Renders NOTHING outside a shell that declares `biometric` (every browser and the desktop app), so the
// web and desktop Settings are unchanged; the search entry is filtered the same way (Settings.jsx).
// ⛔ Turning the lock OFF asks for Face ID first (the shell does that); a cancelled prompt leaves it on.
import { useEffect, useState } from 'react'
import TileCard from '../../components/TileCard'
import { CheckRow, Note } from './SettingsKit'
import { getBiometricAvailability, getBiometricLock, hasNativeCapability, setBiometricLock } from '../../lib/nativeBridge'
import { nativeDeviceWords } from '../../lib/nativeDeviceWords'

export const TITLE = 'App lock'

// @capgo/capacitor-native-biometric BiometryType: 1 Touch ID, 2 Face ID (iOS); 3 fingerprint, 4 face,
// 5 iris, 6 several (Android); anything else = the passcode / screen lock. The type number alone says
// which phone it is, so no platform is read here.
export function lockMethodName(biometryType) {
  if (biometryType === 2) return 'Face ID'
  if (biometryType === 1) return 'Touch ID'
  if (biometryType === 3) return 'your fingerprint'
  if (biometryType === 4) return 'face unlock'
  if (biometryType === 5) return 'iris unlock'
  if (biometryType === 6) return 'your fingerprint or face'
  return 'your passcode'
}

export default function AppLockCard() {
  const supported = hasNativeCapability('biometric')
  const [state, setState] = useState(null) // null = loading; { available, method, on }
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  useEffect(() => {
    if (!supported) return undefined
    let live = true
    ;(async () => {
      const [avail, lock] = await Promise.all([getBiometricAvailability(), getBiometricLock()])
      if (!live) return
      setState({
        available: !!avail?.available,
        method: lockMethodName(avail?.biometryType),
        on: !!lock?.on,
      })
    })()
    return () => { live = false }
  }, [supported])

  if (!state) return null   // outside a `biometric` shell the effect never runs, so state stays null

  const onChange = async (next) => {
    if (busy) return
    setBusy(true)
    setMsg('')
    const res = await setBiometricLock(next)
    if (res && typeof res.on === 'boolean') {
      setState((s) => ({ ...s, on: res.on }))
      if (res.on !== next) setMsg('Not changed.')
    } else {
      setMsg('Could not change the app lock. Try again.')
    }
    setBusy(false)
  }

  const label = `Require ${state.method === 'your passcode' ? 'your passcode' : state.method} to open UCT`
  const hint = state.available
    ? `Asks for ${state.method} when you open the app and after a minute in the background. ${state.method.charAt(0).toUpperCase()}${state.method.slice(1)} stays on this device: UCT never receives it.`
    : nativeDeviceWords().lockSetup

  return (
    <TileCard icon="lock" title={TITLE}>
      <CheckRow
        checked={state.on}
        onChange={onChange}
        label={label}
        hint={hint}
        disabled={!state.available && !state.on}
        busy={busy}
        testId="app-lock-row"
      />
      <Note tone="bad">{msg}</Note>
    </TileCard>
  )
}
