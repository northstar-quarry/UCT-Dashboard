// app/src/lib/nativeDeviceWords.js — the words a phone-app Settings control uses for THIS device
// ("this iPhone" / "this phone", Apple / Google, where the system setting lives). Wording, never
// behaviour: what a control does is still decided by capability (lib/nativeBridge.js
// hasNativeCapability). A lookup by nativePlatform(), never a comparison, and its own module so the
// table rides the lazy Settings chunk, not every page's first open (tools/notebook_perf_budgets.py).
// Unknown platform, desktop app or browser: neutral words.
import { nativePlatform } from './nativeBridge'

const DEVICE_WORDS = Object.freeze({
  ios: Object.freeze({
    device: 'iPhone',
    pushSource: 'Apple',
    notificationsOff: 'Notifications are off for UCT in the iPhone Settings app. Turn them on there (Settings, UCT, Notifications).',
    lockSetup: 'Set up Face ID or a passcode in the iPhone Settings app to use this.',
    // Time Sensitive / Focus exist only on iOS
    focus: true,
  }),
  android: Object.freeze({
    device: 'phone',
    pushSource: 'Google',
    notificationsOff: "Notifications are off for UCT in your phone's settings. Turn them on there (Settings, Apps, UCT Intelligence, Notifications).",
    lockSetup: "Set up a fingerprint, face unlock or a screen lock in your phone's settings to use this.",
    focus: false,
  }),
})
const NEUTRAL_WORDS = Object.freeze({
  device: 'device',
  pushSource: 'the notification service',
  notificationsOff: "Notifications are off for UCT in this device's settings. Turn them on there.",
  lockSetup: "Set up a screen lock in this device's settings to use this.",
  focus: false,
})

/** { device, pushSource, notificationsOff, lockSetup, focus } for the phone shell this page runs in. */
export function nativeDeviceWords() {
  const p = nativePlatform()
  return Object.hasOwn(DEVICE_WORDS, p) ? DEVICE_WORDS[p] : NEUTRAL_WORDS
}
