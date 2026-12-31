// app/src/data/barStore/copyStartSwitch.js — the switch of "the server's rows start where the device's whole copy starts"
// (2026-12-30).
//
// WHAT IT SWITCHES. A D / W / M chart that cannot fill its view waited for its older history even where nothing older exists.
// On, that wait ends on the server's own answer when the answer holds every row the server has and starts on exactly the day
// the device's copy names as the start of the WHOLE series (network `_askCopyStart`, persist `wholeStart`). Off, the wait is
// as it was before.
//
// ON by default. Per browser: localStorage 'uct.copyStart' = '0' turns it off, from the next page load. The server's chart speed
// kill (lib/chartSpeed, CHART_SPEED_ENABLED=0) turns it off in every browser, over a member's '1', from its next page load.
import { chartSpeedKilled } from '../../lib/chartSpeed'

export const COPY_START_KEY = 'uct.copyStart'

let _on = null       // this page's answer (null: not read yet)

/** May the device's copy say that a D / W / M answer holds the series' first row? Never throws. */
export function copyStartOn() {
  if (_on === null) {
    _on = !chartSpeedKilled()
    if (_on) { try { _on = globalThis.localStorage?.getItem(COPY_START_KEY) !== '0' } catch { /* storage refused: on */ } }
  }
  return _on
}

/** Tests: a new page load. */
export function __resetCopyStartForTests() { _on = null }
