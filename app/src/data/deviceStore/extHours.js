// app/src/data/deviceStore/extHours.js — the extended-hours device packs, as the page decides them (2026-12-10).
//
// The device packs hold the regular session, so an intraday chart showing extended hours waits for the server. The nightly
// build can also publish packs of the newest rows of BOTH sessions (api/services/ffseed_eth.py), which the store keeps under
// their own slots (tfs.ETH_TFS). ⛔ DARK: nothing is asked for or read unless this browser's `uct.deviceStore.eth` is '1'
// (ETH_PACKS_DEFAULT flips it for everyone) AND the ACCOUNT shows extended hours: no other member's device downloads a byte.
import { ETH_TFS, ethSlot, deviceServesTf } from './tfs'
import { viewShowExtended, viewShowOvernight } from '../../utils/viewSession'

export const ETH_PACKS_KEY = 'uct.deviceStore.eth'
export const ETH_PACKS_DEFAULT = false

let _switch = null           // read once per page load
let _account = false         // does the member's own chart show extended hours (components/AccountHours.jsx)?
const _listeners = new Set()

/** Is the switch on in this browser? */
export function ethSwitchOn() {
  if (_switch == null) {
    let v = null
    try { v = localStorage.getItem(ETH_PACKS_KEY) } catch { v = null }
    _switch = v === '1' ? true : v === '0' ? false : ETH_PACKS_DEFAULT
  }
  return _switch
}
/** Does this device keep the extended-hours packs? */
export function ethPacksWanted() { return _account && ethSwitchOn() }
export function setAccountHours(on) {
  const was = ethPacksWanted()
  _account = on === true
  if (!was && ethPacksWanted()) for (const cb of [..._listeners]) { try { cb() } catch { /* a listener is a speed-up only */ } }
}
/** `cb` when they become wanted (the device client asks for them then). */
export function onEthPacksWanted(cb) { _listeners.add(cb); return () => _listeners.delete(cb) }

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
  const tf = String(cacheTf)
  if (ethPacksWanted() && !viewShowOvernight()) {
    if (tf === '60e') return ethSlot('60')
    if (tf !== '60' && ETH_TFS.includes(tf) && (_asker.get(key) ?? viewShowExtended())) return ethSlot(tf)
  }
  return deviceServesTf(tf) ? tf : null
}

/** (tests) */
export function _resetExtHours({ on = null, account = false } = {}) { _switch = on; _account = account; _listeners.clear(); _asker.clear() }
