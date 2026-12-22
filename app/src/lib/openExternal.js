// Open a page in the system browser (iOS app program PR-11). In the iOS app the shell opens it
// (SFSafariViewController); everywhere else a new tab, with no opener. For code that must leave the
// app: ordinary links need nothing (the shell already sends other origins and target=_blank out).
import { openExternal as nativeOpen, hasNativeCapability } from './nativeBridge'

export async function openExternal(url) {
  if (hasNativeCapability('openExternal') && await nativeOpen(url)) return 'native'
  window.open(url, '_blank', 'noopener,noreferrer')
  return 'tab'
}
