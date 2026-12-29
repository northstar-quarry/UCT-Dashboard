// app/src/data/deviceStore/ethFirst.js — when a browser may START its FIRST download of the extended-hours packs.
//
// Ten files (119 MB + 204 MB as built 2026-12-25; less since the junk floor, api/services/ffseed_eth.py), wanted by nearly every
// desktop member from the moment the server's switch goes on (ethSwitch.js), and the leader's own jitter does not cover it (the
// main packs are held already, so nothing of theirs is due: workerCore). So each browser draws ONE moment, 0 to 10 minutes
// after its first page that wants them has settled, and keeps it ({@link ETH_FIRST_KEY}): a reload goes on waiting for that same
// moment, which passes whether a page is open or not. From then on the page waits only for the member to pause (client.js).
// Once a pack of them is held the word 'done' stands there and nothing waits again: nightly updates ride the main ask.
//
// ⛔ A browser that switched them on BY HAND (`uct.deviceStore.eth` = '1': the ticker sweep, a tester) never waits. One the
// SERVER switched on always does: it has no such key (rail: ethSwitch.test.js).
// Read by client.js only: nothing here is in first-open bytes.
import { ETH_PACKS_KEY } from './ethSwitch'

export const ETH_FIRST_KEY = 'uct.deviceStore.ethFirst'
export const ETH_FIRST_SPREAD_MS = 10 * 60_000
const DONE = 'done'

let _page = null             // this page load's moment, where storage keeps none

/** null: nothing to wait for (a first pack is held, or switched on by hand); else the ms left (0: now). Draws and records the
 *  moment the first time it is asked: ask only while the packs are wanted. Never throws. */
export function ethFirstWait(now = Date.now(), random = Math.random) {
  let at = _page
  try {
    if (localStorage.getItem(ETH_PACKS_KEY) === '1') return null
    const kept = localStorage.getItem(ETH_FIRST_KEY)
    if (kept === DONE) return null
    if (kept !== null && kept !== '') at = Number(kept)
  } catch { /* storage blocked: this page load's own moment */ }
  // none yet, or one no draw could have given (a clock set back since)
  if (typeof at !== 'number' || !Number.isFinite(at) || at - now > ETH_FIRST_SPREAD_MS) {
    at = now + Math.floor(Math.min(1, Math.max(0, random())) * ETH_FIRST_SPREAD_MS)
    try { localStorage.setItem(ETH_FIRST_KEY, String(at)) } catch { /* as above */ }
  }
  _page = at
  return Math.max(0, at - now)
}

/** A pack of them is held here: no first download is owed any more. */
export function noteEthHeld() {
  try { if (localStorage.getItem(ETH_FIRST_KEY) !== DONE) localStorage.setItem(ETH_FIRST_KEY, DONE) } catch { /* the next page load finds it held again */ }
}

/** (tests) a new page load */
export function _resetEthFirst() { _page = null }
