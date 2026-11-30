// ⛔ FIRST: starts /api/auth/me (and the member's preferences) as the entry bundle runs (lib/bootFetch.js).
import './lib/bootFetchStart'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { installErrorBeacon } from './lib/errorBeacon'
import { installLayoutShiftDebug } from './lib/clsDebug'
import { legacyRegistrations } from './utils/webPush'

// Wave 6 (controller wiring, lane F's beacon): window error / unhandledrejection
// / pagehide listeners, installed BEFORE the first render so a crash during
// mount is reported too. Scrubbed client-side; POSTs to /api/client-errors.
installErrorBeacon()
// Debug only, off by default: a layout-shift logger behind localStorage `uct.debug.layoutShift` = 1 (lib/clsDebug.js).
installLayoutShiftDebug()
// ⛔ DIAGNOSTIC ONLY (board/page shifts): when the rig's ladder log is armed, for 8 s, every frame: the first watchlist
// row's place and its ancestors' children (name:height) up to the widget, and the nav rail's items (count, first top)
if (typeof window !== 'undefined' && Array.isArray(window.__uctLadderTrace)) {
  window.__uctLadderTraceArmed = 'boardpage-v1'
  const nm = (el) => `${el.tagName.toLowerCase()}.${String(el.className || '').split(' ')[0].replace(/_[A-Za-z0-9-]{5}_\d+/, '')}`
  let lastW = ''
  let lastN = ''
  const push = (rec) => { try { window.__uctLadderTrace.push({ t: Math.round(performance.now()), ...rec }); window.__uctLadderTraceTotal = (window.__uctLadderTraceTotal || 0) + 1 } catch { /* */ } }
  const tick = () => {
    if (performance.now() > 8000) return
    const row = [...document.querySelectorAll('[class*="listRow"]')].find((e) => e.getBoundingClientRect().height > 0)
    if (row) {
      const W = row.closest('[data-widget-id]') || document.body
      const wr = W.getBoundingClientRect()
      const chain = []
      let x = row
      while (x && x !== W && chain.length < 8) {
        const p = x.parentElement
        if (!p) break
        chain.push(`${nm(p)}${p.scrollTop ? `{s${Math.round(p.scrollTop)}}` : ''}[${[...p.children].map((c) => `${nm(c)}:${Math.round(c.getBoundingClientRect().height)}`).join(',')}]`)
        x = p
      }
      const rows = [...row.parentElement.children].slice(0, 6).map((r) => `${r.getAttribute('data-watch-sym') || '?'}@${Math.round(r.getBoundingClientRect().top - wr.top)}`).join(',')
      const rec = { k: 'wl', w: W.getAttribute('data-widget-id'), top: Math.round(row.getBoundingClientRect().top - wr.top), rows, chain: chain.join(' < ').slice(0, 1800) }
      const key = JSON.stringify(rec)
      if (key !== lastW) { lastW = key; push(rec) }
    }
    const nav = document.querySelector('[data-testid="nav-sidebar"]')
    if (nav) {
      const main = nav.querySelector('[class*="mainItems"]')
      const items = main ? [...main.querySelectorAll('a,button')] : []
      const rec = { k: 'nav', n: items.length, tops: items.slice(0, 12).map((e) => Math.round(e.getBoundingClientRect().top)).join(','), mainH: main ? Math.round(main.getBoundingClientRect().height) : null,
        kids: [...nav.children].map((c) => `${nm(c)}:${Math.round(c.getBoundingClientRect().height)}`).join(','), labels: items.map((e) => e.getAttribute('aria-label') || '').join('|').slice(0, 400) }
      const key = JSON.stringify(rec)
      if (key !== lastN) { lastN = key; push(rec) }
    }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  const T = window.__uctLadderTrace
  const P = Array.prototype.push
  T.push = function (...xs) { return performance.now() > 8000 ? this.length : P.apply(this, xs) }
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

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
