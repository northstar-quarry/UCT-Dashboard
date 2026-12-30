// app/src/data/deviceStore/extHours.js — the extended-hours device packs, as the page decides them (2026-12-10).
//
// The device packs hold the regular session, so an intraday chart showing extended hours waits for the server. The nightly
// build can also publish packs of the newest rows of BOTH sessions (api/services/ffseed_eth.py), which the store keeps under
// their own slots (tfs.ETH_TFS). ⛔ DARK: nothing is asked for or read unless this browser's switch is on (ethSwitch.js: its
// own `uct.deviceStore.eth` '1', or the server's word, ETH_PACKS_ENABLED on web, for every browser or a share of them) AND
// the ACCOUNT shows extended hours: no other member's device downloads a byte.
import { ETH_TFS, ethSlot, deviceServesTf } from './tfs'
import { viewShowExtended, viewShowOvernight } from '../../utils/viewSession'
import { ethSwitchOn, _setEthSwitch, noteAccountHoursAsked } from './ethSwitch'
import { FIRST_CHART_PAINT_EVENT, firstChartPainted } from '../../lib/firstChartPaint'

export { ethSwitchOn, ETH_PACKS_KEY, ETH_PACKS_DEFAULT } from './ethSwitch'

let _account = false         // does the member's own chart show extended hours (components/AccountHours.jsx)?
let _known = false           // ...and has it said so, yes or no, on this page?
const _listeners = new Set()

/** Does this device keep the extended-hours packs? */
export function ethPacksWanted() { return _account && ethSwitchOn() }
/** The account's word. `known` false: its settings are not read yet, or could not be (`on` is then no word at all). */
export function setAccountHours(on, known = true) {
  const was = ethPacksWanted()
  _account = on === true
  _known = known === true
  if (!was && ethPacksWanted()) for (const cb of [..._listeners]) { try { cb() } catch { /* a listener is a speed-up only */ } }
}
/** The copies are switched on for this browser and the account's word has not come: this page does not know yet whether it
 *  wants them. (2026-12-29) The word comes only after a chart has painted here (AccountHoursGate), so a page that warms a
 *  list's rows and shows no chart waits for it for as long as it is open. The device client says so on its reports
 *  (`ethWait`), and the leader does not count such a page as one that wants none (workerCore ETH_UNASKED_MS). */
export function accountHoursPending() { return !_known && ethSwitchOn() }
/** `cb` when they become wanted (the device client asks for them then). The call itself says a device client runs on this
 *  page and waits for the account's word: once a chart has painted here too, the shell loads the code that reads it
 *  (ethSwitch.js `noteAccountHoursAsked`, components/AccountHoursGate.jsx). */
export function onEthPacksWanted(cb) { _listeners.add(cb); _onceAChartPainted(noteAccountHoursAsked); return () => _listeners.delete(cb) }
/** `fn` once a chart has painted on this page, now if one has (lib/firstChartPaint: StockChart's own word, so the chart
 *  code is loaded). ⛔ NO TIMER: the device client's own start also runs 15 s into a page where no chart ever paints
 *  (afterFirstChartPaint's bound), and there `fn` must never run. */
function _onceAChartPainted(fn) {
  if (firstChartPainted()) { fn(); return }
  try { window.addEventListener(FIRST_CHART_PAINT_EVENT, () => fn(), { once: true }) } catch { /* no window: never */ }
}

/** Store key -> the session of the chart that last asked for it (true: extended). Bounded, oldest out. */
const _asker = new Map()
const ASKERS_MAX = 500
/** A chart showing `key` in its own session is about to read it. */
export function noteChartSession(key, extended) {
  if (!ethPacksWanted()) return
  _asker.delete(key)
  _asker.set(key, extended === true)
  if (_asker.size > ASKERS_MAX) _asker.delete(_asker.keys().next().value)
}

/**
 * The device timeframe a read of store cache-tf `cacheTf` asks for, or null (the device does not hold that key).
 * 1 / 5 / 15 / 30 share ONE key between the sessions, so which copy is read is the session of the chart that asks for
 * `key` (noteChartSession); a warm no chart has asked for reads the one on screen's (utils/viewSession). The extended
 * 60m has its own key. While a chart shows the 24-hour view (its night bars are in no pack): regular hours.
 */
export function deviceTfOf(cacheTf, key = null) {
  return deviceSlotFor(cacheTf, askerExtended(key))
}

/** Does the chart that asks for store key `key` show extended hours (noteChartSession; none noted: the one on screen's)?
 *  (2026-12-26) persist's two session rules read it: a saved copy's band (decodeEntry) and the regular-hours join (`deeper`).
 *  ⛔ (2026-12-30) A NOTE COUNTS ONLY WHILE THE COPIES ARE WANTED. Nobody writes one otherwise, so after the server's OFF on an
 *  open page (ethSwitch.onEthOff) the last note of a key would have spoken for a chart that has changed its session since. */
export function askerExtended(key = null) {
  return (ethPacksWanted() ? _asker.get(key) : null) ?? viewShowExtended()
}

/** The device timeframe a read of store cache-tf `cacheTf` asks for, by a chart that shows extended hours or not (`extended`),
 *  or null: the one rule behind deviceTfOf. (2026-12-13) The switch diagnostics ask the worker's rule of THIS slot
 *  (hooks/useSymbolHandoff): asked of the regular-hours one, an extended chart's refusal read as that file's rule. */
export function deviceSlotFor(cacheTf, extended) {
  const tf = String(cacheTf)
  if (ethPacksWanted() && !viewShowOvernight()) {
    if (tf === '60e') return ethSlot('60')
    if (tf !== '60' && ETH_TFS.includes(tf) && extended) return ethSlot(tf)
  }
  return deviceServesTf(tf) ? tf : null
}

/** (tests) */
export function _resetExtHours({ on = null, account = false } = {}) { _setEthSwitch(on); _account = account; _known = account; _listeners.clear(); _asker.clear() }
