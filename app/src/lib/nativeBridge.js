// The website's ONE door to every native shell: the desktop app (its own global, read only by
// desktopBridge.js) and the phone apps (window.uctNative, injected by the iOS / Android shell).
// In a normal browser neither global exists and everything here answers "no" or does nothing; a
// shell that is older, newer or half-built degrades the same way. Nothing here throws.
//
// Contracts: tests/fixtures/{desktop,ios,android}_bridge.json (vendored from each shell's
// contract/bridge.json). tests/test_native_contract.py fails if this file, or any caller, uses a
// capability or member that no platform's contract carries, and if a capability has no
// docs/native_capabilities.json row saying what a browser member gets instead.
//
// ⛔ isDesktopApp() stays DESKTOP-ONLY. It picks the persistent device store, the double-buffered
// frame loop, light packs and the Faster-charts card: phones must never get those by accident.
// Branch on a CAPABILITY (hasNativeCapability with a capability name), never on a platform string.
import { getDesktopBridgeInfo, getDesktopInfo, hasDesktopFeature, isDesktopApp, reportDesktopEvent } from './desktopBridge'

export const MOBILE_PLATFORMS = Object.freeze(['ios', 'android'])

// capability -> the methods a shell must have for it to count (the same shape as desktopBridge.js)
const NATIVE_FEATURE_METHODS = {
  'site-events': ['reportEvent'],
  'native-push': ['getPushStatus', 'requestPush', 'onPushToken'],
  'biometric': ['getBiometricStatus', 'enableDeviceLogin', 'disableDeviceLogin'],
  'haptics': ['haptic'],
  'share': ['share'],
  'file-save': ['saveFile'],
  'open-external': ['openExternal'],
  'status-bar': ['setStatusBarStyle'],
}

const noop = () => {}

function getMobileBridge() {
  try {
    const n = typeof window !== 'undefined' ? window.uctNative : null
    if (!n || typeof n !== 'object') return null
    if (!MOBILE_PLATFORMS.includes(n.platform)) return null
    if (!Number.isFinite(n.bridgeVersion) || !Array.isArray(n.capabilities)) return null
    return n
  } catch {
    return null
  }
}

/** 'desktop' | 'ios' | 'android' inside an app shell, null in a browser. */
export function nativePlatform() {
  if (isDesktopApp()) return 'desktop'
  const n = getMobileBridge()
  return n ? n.platform : null
}

/** True inside ANY app shell (desktop, iOS, Android). Not a speed signal: see the header. */
export function isNativeApp() {
  return nativePlatform() !== null
}

/** True inside the iOS or Android app (never the desktop app). */
export function isMobileApp() {
  return getMobileBridge() !== null && !isDesktopApp()
}

/** { platform, bridgeVersion, capabilities } of the shell this page runs in, or null in a browser. */
export function nativeBridgeInfo() {
  const platform = nativePlatform()
  if (!platform) return null
  try {
    const b = platform === 'desktop' ? getDesktopBridgeInfo() : getMobileBridge()
    return b ? { platform, bridgeVersion: b.bridgeVersion, capabilities: [...b.capabilities] } : null
  } catch {
    return null
  }
}

/** True only when this shell lists the capability and has every method behind it. */
export function hasNativeCapability(name) {
  if (isDesktopApp()) return hasDesktopFeature(name)
  const n = getMobileBridge()
  const methods = Object.hasOwn(NATIVE_FEATURE_METHODS, name) ? NATIVE_FEATURE_METHODS[name] : null
  if (!n || !methods || !n.capabilities.includes(name)) return false
  return methods.every((m) => typeof n[m] === 'function')
}

// --- phone-shell calls: each a no-op (or null) outside a shell that declares the capability ---

async function ask(feature, call, fallback = null) {
  if (isDesktopApp() || !hasNativeCapability(feature)) return fallback
  try {
    const out = await call(getMobileBridge())
    return out ?? fallback
  } catch {
    return fallback
  }
}

function fire(feature, call) {
  if (isDesktopApp() || !hasNativeCapability(feature)) return
  try {
    const out = call(getMobileBridge())
    if (out && typeof out.catch === 'function') out.catch(noop)
  } catch { /* the shell is going away */ }
}

/**
 * Telemetry for an event only the website sees ('signed_in', ...). Desktop: the desktop shell's
 * reportEvent; phones: the phone shell's. A no-op in a browser or on a shell without 'site-events'.
 */
export function reportAppEvent(name) {
  if (isDesktopApp()) { reportDesktopEvent(name); return }
  fire('site-events', (n) => n.reportEvent(name))
}

/** { platform, appVersion, bridgeVersion } of the shell, or null in a browser / on any failure. */
export async function getNativeInfo() {
  if (isDesktopApp()) {
    const d = await getDesktopInfo()
    return d ? { platform: 'desktop', appVersion: d.appVersion ?? null, bridgeVersion: getDesktopBridgeInfo()?.bridgeVersion ?? null } : null
  }
  const n = getMobileBridge()
  if (!n) return null
  let appVersion = typeof n.appVersion === 'string' ? n.appVersion : null
  if (typeof n.getInfo === 'function') {
    try { appVersion = (await n.getInfo())?.appVersion ?? appVersion } catch { /* keep the property */ }
  }
  return { platform: n.platform, appVersion, bridgeVersion: n.bridgeVersion }
}

export const getPushStatus = () => ask('native-push', (n) => n.getPushStatus())
export const requestPush = () => ask('native-push', (n) => n.requestPush())
/** Called with the device's push token; returns an unsubscribe (a no-op outside the app). */
export function onPushToken(cb) {
  if (isDesktopApp() || !hasNativeCapability('native-push')) return noop
  let off
  try { off = getMobileBridge().onPushToken(cb) } catch { return noop }
  if (typeof off !== 'function') return noop
  return () => { try { off() } catch { /* gone */ } }
}

export const getBiometricStatus = () => ask('biometric', (n) => n.getBiometricStatus())
export const enableDeviceLogin = ({ credentialId, secret } = {}) =>
  ask('biometric', (n) => n.enableDeviceLogin({ credentialId, secret }), false)
export const disableDeviceLogin = () => ask('biometric', (n) => n.disableDeviceLogin(), false)

/** 'light' | 'medium' | 'heavy' | 'success' | 'warning' | 'error' | 'selection'. iOS has no navigator.vibrate. */
export const haptic = (kind = 'light') => fire('haptics', (n) => n.haptic(kind))
/** Native share sheet; resolves false when there is none (the caller keeps its web path). */
export const share = (data) => ask('share', async (n) => { await n.share(data); return true }, false)
/** Save a file through the shell ({ name, mime, base64 }); false when there is no native save. */
export const saveFileNative = ({ name, mime, base64 } = {}) =>
  ask('file-save', async (n) => { await n.saveFile({ name, mime, base64 }); return true }, false)
/** Open an outside page in the in-app browser sheet; false when the caller should use window.open. */
export const openExternal = (url) => ask('open-external', async (n) => { await n.openExternal(String(url)); return true }, false)
export const setStatusBarStyle = ({ style, color } = {}) => fire('status-bar', (n) => n.setStatusBarStyle({ style, color }))
