// app/src/components/mobile/tickerHubDoor.js
import { lazyDoor } from '../lazyDoor'

// (2026-12-23, first-open bytes) Layout imports TickerHubSheet, so it is in the entry chunk of every page. The panel
// is there, so a tap on a ticker opens it at once; what is inside it (TickerHubBody.jsx, with the quote formatter, the
// alert form and the ticker menu) is its own chunk, fetched when the page is idle. A failed load never reloads the
// page (lazyDoor.jsx): the panel says so and retries on a press.
export const hubDoor = lazyDoor(() => import('./TickerHubBody'))
export function preloadTickerHub() { return hubDoor.preload() }

/** Starts the load once the page is idle; returns the cancel. */
export function preloadWhenIdle() {
  const load = () => { preloadTickerHub().catch(() => {}) }   // offline: the panel's own retry answers
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(load, { timeout: 10000 })
    return () => cancelIdleCallback(id)
  }
  const id = setTimeout(load, 3000)   // Safari has no requestIdleCallback
  return () => clearTimeout(id)
}
