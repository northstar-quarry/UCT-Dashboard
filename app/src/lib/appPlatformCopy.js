// Which apps a public page may name (App Store 2.3.10: an app must not name other mobile platforms; top-tier audit
// round 2, R-3). In a browser and the desktop app /help, /delete-account and /privacy name every app UCT has, as they
// always did (Play's data-deletion URL is the public /delete-account page, so its browser copy stays whole). Inside the
// iPhone / iPad app they name only that app, inside the Android app only Android, and an app shell that does not say
// which platform it is names none ("this app").
import { isMobileApp, nativePlatform } from './nativeBridge'

/** 'web' (a browser or the desktop app) | 'ios' | 'android' | 'app' (a phone shell of unknown platform). Never throws. */
export function copyPlatform() {
  try {
    // parity:exempt App Store 2.3.10 copy only: each app names itself; the browser and the desktop app name every app
    if (!isMobileApp()) return 'web'
    const p = nativePlatform() // parity:exempt the same 2.3.10 copy choice: which phone app is reading the page
    return p === 'ios' || p === 'android' ? p : 'app'
  } catch {
    return 'web'
  }
}

/** The phrases a page uses, for the platform it is read on. */
export function platformCopy(p = copyPlatform()) {
  if (p === 'ios') {
    return {
      platform: 'ios',
      inApp: true,
      pushBy: 'Apple',
      where: 'on the web, iPhone and iPad',
      apps: 'the iPhone and iPad app',
      Apps: 'The iPhone and iPad App',
      unlock: 'Face ID, Touch ID or your passcode',
      lockTitle: 'Face ID, Touch ID and passcode',
      keystore: 'the iOS Keychain',
    }
  }
  if (p === 'android') {
    return {
      platform: 'android',
      inApp: true,
      pushBy: 'Google',
      where: 'on the web and Android',
      apps: 'the Android app',
      Apps: 'The Android App',
      unlock: 'your fingerprint, face or screen lock',
      lockTitle: 'Fingerprint, face and screen lock',
      keystore: 'the Android Keystore',
    }
  }
  if (p === 'app') {
    return {
      platform: 'app',
      inApp: true,
      pushBy: "your device's push service",
      where: 'on the web and in this app',
      apps: 'this app',
      Apps: 'This App',
      unlock: 'your device unlock',
      lockTitle: 'Device unlock',
      keystore: "the device's secure storage",
    }
  }
  return {
    platform: 'web',
    inApp: false,
    pushBy: 'Apple (iPhone and iPad) or Google (Android)',
    where: 'on the web, iPhone, iPad and Android',
    apps: 'the iPhone, iPad and Android apps',
    Apps: 'The iPhone, iPad and Android Apps',
    unlock: 'Face ID, your fingerprint or your passcode',
    lockTitle: 'Face ID, fingerprint and passcode',
    keystore: 'the iOS Keychain or the Android Keystore',
  }
}
