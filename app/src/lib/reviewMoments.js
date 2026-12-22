// The two doors into lib/reviewPrompt.js that first-open code uses (the alert and watchlist writers, the error
// boundary). Both are a no-op without the phone app's `store-review` capability, and the prompt module itself is
// fetched only inside that app, so a browser and the desktop app never load it (first-open bytes, CLAUDE.md rule 5).
import { hasNativeCapability } from './nativeBridge'

/** Something went well for the member ('alert_created' | 'watchlist_add'): maybe ask for a store rating. */
export function notePositiveMoment(kind) {
  if (!hasNativeCapability('store-review')) return
  import('./reviewPrompt').then((m) => m.notePositiveMoment(kind)).catch(() => {})
}

/** A crash screen: no rating ask for a few days. */
export function noteAppError() {
  if (!hasNativeCapability('store-review')) return
  const at = Date.now()
  import('./reviewPrompt').then((m) => m.noteAppError(at)).catch(() => {})
}
