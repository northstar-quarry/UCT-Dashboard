// The edge-window shadow's switch, ALONE (review of #3179, F1): barStore/index.js imports only this, and loads
// ewShadow.js (and what it imports) with a dynamic import() the first time a page has the shadow switched on, so a
// member with it off ships and runs none of it. No imports here, on purpose.
export const EW_SHADOW_KEY = 'uct.ewShadow'

/** ON only by this browser's localStorage key: no build flag (review of #3179: a VITE_ flag needs a Dockerfile.web ARG
 *  and a build_flags row, and a per-browser switch is all the shadow week needs). The rig turns it on by setting the key
 *  in the page before the first chart (its own browser profile, never a member's). */
export function ewShadowEnabled() {
  try { return globalThis.localStorage?.getItem(EW_SHADOW_KEY) === '1' } catch { return false }
}

let _mod = null
let _loading = null
/** barStore's hook: nothing unless switched on; then the module is loaded once and every later answer forwarded
 *  (the answers that land while it loads are simply not observed). `load` is injectable for the rails. */
export function ewShadowHook(key, answer, { load = () => import('./ewShadow'), enabled = ewShadowEnabled } = {}) {
  if (!enabled()) return
  if (_mod) { _mod.ewShadowObserve(key, answer); return }
  if (!_loading) {
    _loading = Promise.resolve().then(load).then((m) => { _mod = m }).catch(() => { _loading = null })
  }
}

/** Test hook. */
export function _resetEwShadowHook() { _mod = null; _loading = null }
