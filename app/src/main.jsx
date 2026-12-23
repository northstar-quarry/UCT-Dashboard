// ⛔ FIRST: starts /api/auth/me (and the member's preferences) as the entry bundle runs (lib/bootFetch.js).
import './lib/bootFetchStart'
// The iPad app's touch tier: sets the layout viewport BEFORE any module reads a media query (lib/appViewport.js, D1).
import './lib/appViewport'
// The React profile capture's DevTools-hook stand-in: must exist BEFORE react-dom evaluates. An empty module in every
// build but VITE_REACT_PROFILING=1 (lib/reactProfHook.js).
import './lib/reactProfHook'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { installErrorBeacon } from './lib/errorBeacon'
import { legacyRegistrations } from './utils/webPush'
import { stampInAppMode } from './lib/inAppMode'
import { installAiConsentFetch } from './lib/aiConsent'
import { installSystemTextSize } from './lib/systemTextSize'

// Wave 6 (controller wiring, lane F's beacon): window error / unhandledrejection
// / pagehide listeners, installed BEFORE the first render so a crash during
// mount is reported too. Scrubbed client-side; POSTs to /api/client-errors.
installErrorBeacon()
// App Store 5.1.2(i): a 428 `ai_consent_required` opens the one-time AI consent sheet and, on Allow, sends the same
// request again (lib/aiConsent.js). Before the first render, so the first AI request of a session is covered.
installAiConsentFetch()
// Debug only, off by default: a layout-shift logger behind localStorage `uct.debug.layoutShift` = 1 (lib/clsDebug.js).
// ⚡ Loaded only when that switch is on, so it is not in the entry chunk (the Notebook's first open, ~1 KB); its
// observer is `buffered`, so shifts before it loads are still logged. clsDebug.test.js pins this key to CLS_DEBUG_KEY.
try {
  if (localStorage.getItem('uct.debug.layoutShift') === '1') import('./lib/clsDebug').then((m) => m.installLayoutShiftDebug())
} catch { /* storage unavailable: the logger stays off, as it would anyway */ }
// iOS app program: `html[data-native]` before the first paint, so in-app CSS never flashes its browser variant.
stampInAppMode()
// The phone app's text size (iOS Dynamic Type, Android font size; uct-ios bridge v8 `text-size`): the type tokens scale,
// clamped, before the first paint (lib/systemTextSize.js). A no-op in a browser and the desktop app.
installSystemTextSize()

const renderApp = () => createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// ⛔ DEV-ONLY Breadth demo data (dev/breadthDemo): synthetic answers for every Breadth endpoint,
// installed BEFORE the first render. Both conditions are build-time constants, so a production
// build folds this to `null` and never emits the module. Off for a tab with `?demo=0`.
const breadthDemo = import.meta.env.DEV && import.meta.env.VITE_BREADTH_DEMO === '1'
  ? import('./dev/breadthDemo/installBreadthDemo.js')
    .then((m) => m.installBreadthDemo())
    .catch((err) => console.error('[breadth demo] failed to install', err))
  : null
if (breadthDemo) breadthDemo.finally(renderApp)
else renderApp()

// Real-user speed measurement (desktop speed plan 10.1): loaded only after the page's own load event, so
// it is never part of first-open bytes. One anonymous report per page load (lib/perfBeacon.js).
if (import.meta.env.PROD) {
  // and the deploy ride-through (lib/deployRetryFetch.js): loaded after the load event, so neither is first-open bytes
  const startBeacon = () => setTimeout(() => {
    import('./lib/perfBeacon').then((m) => m.startPerfBeacon()).catch(() => {})
    import('./lib/deployRetryFetch').then((m) => m.installDeployRetryFetch()).catch(() => {})
  }, 0)
  if (document.readyState === 'complete') startBeacon()
  else window.addEventListener('load', startBeacon, { once: true })
}

// Keep the per-ticker localStorage caches bounded (tmeta:/tipo:, lib/persistence/tickerCachePrune.js): expired entries
// out, at most TICKER_CACHE_CAP each, in idle slices. Loaded after the load event: never part of first-open bytes.
{
  const startPrune = () => setTimeout(() => {
    import('./lib/persistence/tickerCachePrune').then((m) => m.pruneTickerCaches()).catch(() => {})
  }, 0)
  if (document.readyState === 'complete') startPrune()
  else window.addEventListener('load', startPrune, { once: true })
}

// We no longer register a service worker — the previous SW used cache-first
// for static assets, making bundle updates invisible until users manually
// cleared site data. Browser HTTP cache + Cache-Control headers handle this
// correctly without an SW.
//
// We DO still fetch /sw.js (now a kill switch) so any browser that has the
// old SW registered receives the update and triggers self-uninstall.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.getRegistrations()
    .then((regs) => {
      // ⛔ BRK-04: the push worker (/push-sw.js, scope /push/) is NOT the
      // legacy caching worker. Counting it here would re-register the kill
      // switch on every page load for every member who enabled push.
      if (legacyRegistrations(regs).length > 0) {
        // Existing SW found — fetch the new (kill-switch) sw.js so the
        // browser updates the registration. The kill switch's activate
        // handler then deletes caches and unregisters itself.
        navigator.serviceWorker.register('/sw.js').catch(() => {})
      }
      // If no SW is registered, do nothing — clean install for new users.
    })
    .catch(() => {})
}
