// The extended-hours device packs' switch, alone (extHours.js has the rest): the page's shell asks it on every page load,
// so it is all that reaches the first open's bytes.
//
// WHO IS ON, asked in this order and read ONCE per page load, like every switch of the device store:
//   1. THIS BROWSER'S OWN WORD: localStorage `uct.deviceStore.eth` '1' on, '0' off (a tester; the ticker sweep's --eth / --no-eth).
//   2. THE SERVER'S WORD (2026-12-28): the cookie `uct_eth_packs=<share>` that web writes beside every sign-in answer while
//      ETH_PACKS_ENABLED is on (api/routers/auth.py `_set_eth_packs_cookie`: the channel of the chart-speed kill,
//      lib/chartSpeed.js). `100`: every browser. `1` to `99`: that share of browsers, each by its own draw
//      (lib/persistence/rolloutBucket: a number 0 to 99 this browser draws once and keeps in its own localStorage; nothing
//      of it is sent anywhere, and a browser that is in at 10 is in at 50). Anything else, or no cookie: not on.
//      ⚠️ The draw is kept only where localStorage can keep it: a browser whose storage is full or blocked draws again on
//      each page load (rolloutBucket's rule: a failed write never means OUT), so under a share it is in on some loads.
//   3. ETH_PACKS_DEFAULT (false).
// So the packs go on for every member, or a share of them, and off again, with no deploy. Until this they were a constant in
// the bundle. The shell renders only after the page's own /api/auth/me has answered (AuthGuard), and that answer carries the
// cookie, so the server's word holds from a browser's NEXT page load (the load after that, if a page is ever started from a
// kept auth answer: VITE_BOARD_SNAPSHOT). ON, or another share, reaches no open tab.
// ⛔ OFF SAID OUT LOUD DOES (2026-12-30): ETH_PACKS_ENABLED=0 on web sends `uct_eth_packs=0`, on the price poll too (as
// DEVICE_STORE_ENABLED's kill, lib/chartSpeed.js), and an open tab reads the jar fresh on its device client's visible beat,
// once a minute (`ethSwitchOffNow`). From then on no extended copy is asked for, read or painted there; every other device
// copy goes on. Wrong candles in the ORDINARY copies are DEVICE_STORE_ENABLED's job: it stops the whole device store.
// With the store off (either kill, a phone, a metered line) nothing here downloads or reads anything, whatever this says:
// the device client is never started.
import { rolloutBucket } from '../../lib/persistence/rolloutBucket'

export const ETH_PACKS_KEY = 'uct.deviceStore.eth'
export const ETH_PACKS_DEFAULT = false
/** The server's cookie. api/routers/auth.py ETH_PACKS_COOKIE is the other half; tests/test_eth_packs_switch.py reads both
 *  files and pins them equal. */
export const ETH_PACKS_COOKIE = 'uct_eth_packs'
/** This browser's stable draw for a share under 100 (rolloutBucket: 0 to 99, kept in localStorage, never sent). */
export const ETH_PACKS_BUCKET_KEY = 'uct.deviceStore.ethBucket'

/** What this cookie string holds under the switch's name, or null: no such cookie. Pure. */
function _word(jar) {
  for (const part of String(jar || '').split(';')) {
    const eq = part.indexOf('=')
    if (eq > 0 && part.slice(0, eq).trim() === ETH_PACKS_COOKIE) return part.slice(eq + 1).trim()
  }
  return null
}

/** The share of browsers this cookie string switches on: 100 every browser, 1 to 99 a share, 0 none (no such cookie, or a
 *  value that is not a whole number 1 to 100). Pure. */
export function cookieEthShare(jar) {
  const v = _word(jar) ?? ''
  const n = /^\d{1,3}$/.test(v) ? Number(v) : 0
  return n >= 1 && n <= 100 ? n : 0
}

/** Does this cookie string carry the server's OFF, said out loud (`uct_eth_packs=0`)? No cookie at all is not that word: a
 *  jar that was cleared, or a browser that was never in, says nothing. Pure. */
export function cookieEthOff(jar) { return _word(jar) === '0' }

/** Does the server's cookie switch THIS browser on? No document (a worker) or an unreadable jar: no. Never throws. */
function _serverOn() {
  let share = 0
  try { share = typeof document !== 'undefined' ? cookieEthShare(document.cookie) : 0 } catch { share = 0 }
  if (share >= 100) return true          // every browser: no draw, nothing stored
  if (share < 1) return false
  try { return rolloutBucket(ETH_PACKS_BUCKET_KEY) < share } catch { return false }
}

/** This browser's own word, or null: none, or its storage is blocked (the server decides then). Never throws. */
function _ownWord() { try { return localStorage.getItem(ETH_PACKS_KEY) } catch { return null } }

let _switch = null           // read once per page load

/**
 * ARE THE EXTENDED-HOURS COPIES SWITCHED ON FOR THIS DEVICE? The one answer, the share's draw already decided: page code
 * that orders, asks for or reads them asks this (or extHours.ethPacksWanted, which adds the account's own extended-hours
 * setting and is what the device client sends its worker as `eth: true`). Read once per page load.
 * ⛔ PAGE ONLY: a worker has no cookie jar and no localStorage, so there it always answers false. The device worker learns
 * it from the asks (`eth: true`: workerCore `_noteEth`, `ethOn`).
 */
export function ethSwitchOn() {
  if (_switch == null) {
    const v = _ownWord()
    _switch = v === '1' ? true : v === '0' ? false : _serverOn() || ETH_PACKS_DEFAULT
  }
  return _switch
}

let _offSeen = false         // this page had the copies on and has seen the server's OFF; never cleared
const _offWatchers = new Set()

/**
 * ⛔ HAS THE SERVER TAKEN THE COPIES BACK WHILE THIS PAGE IS OPEN (2026-12-30)? The jar is read FRESH: the device client asks
 * on its visible beat and on becoming visible, right after the device store's own kill. Only a page where they are ON looks,
 * and a browser's own '1' wins over the server, as at a page load. The first OFF it sees holds until the page is reloaded:
 * `ethSwitchOn()` answers false from here on (nothing more is asked for or read), `ethOffSeen()` true (what the page holds of
 * them paints no more), and the watchers are told, once. No document or an unreadable jar: not off. Never throws.
 */
export function ethSwitchOffNow() {
  if (_offSeen || _switch !== true) return _offSeen
  let off = false
  try { off = typeof document !== 'undefined' && cookieEthOff(document.cookie) } catch { off = false }
  if (!off || _ownWord() === '1') return false
  _offSeen = true
  _switch = false
  for (const fn of [..._offWatchers]) { try { fn() } catch { /* one watcher never stops the rest */ } }
  return true
}

/** Has this page seen that OFF? A plain boolean, no cookie is read: asked on every switch (barStore/prefetch deviceRefusalOf). */
export function ethOffSeen() { return _offSeen }

/** `fn` once, when this page sees it. Returns the unsubscribe. */
export function onEthOff(fn) { _offWatchers.add(fn); return () => { _offWatchers.delete(fn) } }

/** (tests) a new page whose switch is `on` (null: not asked yet) */
export function _setEthSwitch(on) { _switch = on; _offSeen = false }

// ── WHEN THE ACCOUNT'S HOURS ARE READ FOR THE STORE (2026-12-28, review of #6708) ────────────────────────────────────────
// components/AccountHours.jsx tells the store whether the member's own chart shows extended hours, and it reads the chart
// settings to know: its static imports reach the chart engine (pane/ownChartSettings -> chartDefaults -> engine: 789 KB
// compressed). Mounted by the shell for every browser whose switch is on, it carried that engine onto EVERY page, phones
// included, the moment the switch went on for members (the defect #5818 removed on 2026-12-22, by another door). So the
// shell mounts it (components/AccountHoursGate.jsx) only once a device client on this page has ASKED for the account's
// word (extHours.onEthPacksWanted, called from client.js `start`) AND a chart has painted here (lib/firstChartPaint:
// StockChart's own word; never the client's 15 s fallback): so only where the device store runs and the chart code is
// already loaded. A page with no chart, a phone, a browser whose store is off or killed: nothing is fetched, whatever
// the switch says.
let _asked = false           // a device client on this page has asked (never cleared: that client lives as long as the page)
const _askWatchers = new Set()
/** A device client on this page waits for the account's word (extHours.onEthPacksWanted). Told once. Never throws. */
export function noteAccountHoursAsked() {
  if (_asked) return
  _asked = true
  for (const cb of [..._askWatchers]) { try { cb() } catch { /* one watcher never stops the rest */ } }
}
/** Has one asked on this page? */
export function accountHoursAsked() { return _asked }
/** `cb` when the first one asks. Returns the unsubscribe. */
export function onAccountHoursAsked(cb) { _askWatchers.add(cb); return () => { _askWatchers.delete(cb) } }
/** (tests) a new page */
export function _resetAccountHoursAsked() { _asked = false; _askWatchers.clear() }
