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
//   - a genuine network error while the page is shown is not a pagehide either: handled as before.
// The listener is added when this module first loads (each stream manager imports it), in the capture phase.

let _unloading = false
let _installed = false

function onPagehide(e) {
  if (e && e.persisted) return
  _unloading = true
}

/** Install the pagehide listener (idempotent; done on import). */
export function installPageUnloading(target = typeof window !== 'undefined' ? window : null) {
  if (_installed || !target?.addEventListener) return
  _installed = true
  target.addEventListener('pagehide', onPagehide, { capture: true })
}

/** True once a non-persisted pagehide was seen: this document is being replaced or closed. */
export function isPageUnloading() { return _unloading }

/** Tests only. */
export function __resetPageUnloadingForTests() { _unloading = false }

installPageUnloading()
