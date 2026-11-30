// app/src/lib/pageUnloading.js
//
// ⚡ THE DOCUMENT IS GOING AWAY (2026-11-29, the same-tab repeat visit's CommitNavigation; run 46342861210).
// When a /charts document is replaced, its frame detach aborts every open EventSource, and each stream's `onerror` ran
// INSIDE the next document's navigation commit. The live-prices one (priceStreamManager) then re-rendered every
// useSyncExternalStore subscriber synchronously: 15-24 ms of every commit, and 73-112 ms when V8's incremental
// mark-compact was running (the render's allocations drove its marking steps): the 118-158 ms commits.
//
// `isPageUnloading()` is true from a `pagehide` that is NOT persisted: the document will never be shown again. Each
// stream's error handler returns at once then: no state change, no notify, no reconnect timer.
//   - a PERSISTED pagehide (the back/forward cache) never sets it: that page comes back as it was, and its streams'
//     errors after the restore are handled as before;
//   - a route change inside the app (pushState / popstate) fires no pagehide and never sets it;
//   - a genuine network error while the page is shown is not a pagehide either: handled as before;
//   - (review of #3400) the belt: a pageshow (any) or the page becoming visible clears it.
// ⛔ (review of #3400) NO LOAD-TIME EFFECT: importing this module does nothing (a worker graph that imports a stream
// module must not gain listeners). The capture-phase listeners are added on first use: every stream installs them when
// it opens its connection (before any pagehide can matter), and isPageUnloading / notifySoon install them too.

let _unloading = false
let _installed = false

function onPagehide(e) {
  if (e && e.persisted) return
  _unloading = true
}
// (review of #3400) the belt: a document shown again is not unloading, whatever came before (a pageshow of any kind, or
// the page becoming visible)
function onShown() { _unloading = false }
function onVisibility() { try { if (document.visibilityState === 'visible') _unloading = false } catch { /* no document */ } }

/** Install the pagehide listener (idempotent; done on import). */
export function installPageUnloading(target = typeof window !== 'undefined' ? window : null) {
  if (_installed || !target?.addEventListener) return
  _installed = true
  target.addEventListener('pagehide', onPagehide, { capture: true })
  target.addEventListener('pageshow', onShown, { capture: true })
  try { target.document?.addEventListener('visibilitychange', onVisibility, { capture: true }) } catch { /* no document */ }
}

/** True once a non-persisted pagehide was seen: this document is being replaced or closed. */
export function isPageUnloading() { installPageUnloading(); return _unloading }

// ─── ⚡ A STREAM'S ERROR TELLS ITS SUBSCRIBERS IN A TASK OF THEIR OWN (2026-11-30, #3400's A/B 46355100045) ──────────────────
// Chrome aborts a replaced document's streams inside its frame detach BEFORE that document's pagehide (trace: onerror at
// +1 ms, pagehide at +122 ms of the CommitNavigation): the flag above cannot see that abort. So every stream error / close
// handler changes its state at once and hands the TELLING (a store notify, a React setState) to `notifySoon`: one 0 ms
// timer for all of them, which a detached document never runs. A network error while shown is told one task later.
const _soon = new Map()   // key -> the latest fn for it
let _soonTimer = null
function _flushSoon() {
  _soonTimer = null
  const fns = [..._soon.values()]
  _soon.clear()
  for (const fn of fns) { try { fn() } catch { /* one subscriber's failure never stops the others */ } }
}
/** Run `fn` in a task of its own (a 0 ms timer shared by every caller; the latest `fn` per `key` runs once). */
export function notifySoon(key, fn) {
  installPageUnloading()
  _soon.set(key, fn)
  if (_soonTimer == null) _soonTimer = setTimeout(_flushSoon, 0)
}

/** Tests only: run the pending `notifySoon` work now (the task it waits for). */
export function __flushNotifySoonForTests() {
  if (_soonTimer != null) { clearTimeout(_soonTimer); _flushSoon() }
}

/** Tests only. */
export function __resetPageUnloadingForTests() {
  _unloading = false
  if (_soonTimer != null) { clearTimeout(_soonTimer); _soonTimer = null }
  _soon.clear()
}

