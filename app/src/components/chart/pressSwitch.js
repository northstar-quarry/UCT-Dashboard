// app/src/components/chart/pressSwitch.js
//
// ⚡⚡ (2026-12-28, the chart-speed sprint, lane 2 "Press: one frame": DESIGN A of the press profile) THE PRESS'S SWITCHES.
// A press on a row takes one of two paths: every chart of the group SWAPS to a hidden layer that already drew the row
// (handler 4 ms typical), or the board writes the symbol and React renders the widgets (25 ms, three commits). Design A
// moves presses from the second path to the first. Each of its changes has its own switch here, so one can be measured,
// and taken away, without the others.
//
//   FRESHEN, THEN SWAP   localStorage 'uct.press.freshen'   build VITE_PRESS_FRESHEN
//     A press to a row whose hidden layer DREW the row and is only behind the store (refused 'stale', its re-render
//     waiting) runs that re-render in the press and swaps (hooks/handoffGroups decideGroupShow, chart/useDoubleBuffer).
//   THE SWAP'S CATCH-UP AFTER THE PAINT   localStorage 'uct.press.lateCatchUp'   build VITE_PRESS_LATE_CATCHUP
//     A swap whose shown layer drew the store's bars, and whose snapshot moved since only in the stamps a server answer
//     leaves on a key (data/barStore/useBarSnapshot ANSWER_STAMP_FIELDS), catches that layer up after the paint.
//   THE HEADER'S FIT WHEN THE HIDDEN LAYER DRAWS   localStorage 'uct.press.earlyFit'   build VITE_PRESS_EARLY_FIT
//     A hidden pane on a layer a list row aimed reads its header's fit in the task its chart drew the row in, so the
//     click that shows it reads no layout (chart/pane/earlyFit, chart/pane/useRowLadder `earlyNow`).
//   THE DEVICE'S WHOLE COPY ENDS THE DAILY HOLD   localStorage 'uct.press.wholeCopy'   build VITE_PRESS_WHOLE_COPY
//     (the dates lane) A D / W / M switch held for its bars is shown when a device copy lands that says it is the ticker's
//     WHOLE series, however short of the view, instead of at the hold's 400 ms timer (hooks/useSymbolHandoff `ready`; the
//     mark is readable in the landing's own wake: data/barStore/persist `_deviceHit`).
//   A DAILY CHART OF A TICKER THAT HAS NOT TRADED TODAY   localStorage 'uct.press.quietDaily'   build VITE_PRESS_QUIET_DAILY
//     (the dates lane) The device's daily copy is shown at the press, without a candle of today, when the device says the server
//     holds none and a second witness agrees (data/barStore/quietDaily.js). '1' = that rule; 'word' = the device's word alone.
//   THE BUILD'S MARK ON A DAILY COPY   localStorage 'uct.press.dayMark'   ⭐ ON FOR EVERYONE: '0' turns it off in this browser
//     (the dates lane, 2026-12-29) A device's daily copy that ends before the last session paints at once when the nightly build named
//     it the server's whole daily (data/barStore/status.deviceDayProvenOf). The one switch here that is on by itself: the rule corrects
//     a wait. Its way back for everyone is the server's chart-speed kill (lib/chartSpeed, CHART_SPEED_ENABLED=0); the key lets one
//     browser be compared with the others.
//
// ⛔ OFF UNLESS ASKED FOR (all but the day mark): no member gets a change here until its count test and the scoreboard say so. Per browser:
// localStorage '<key>' = '1' turns it on, '0' turns it off, and either wins over the build. Build time: VITE_... = '1'
// turns it on for every browser that has not set the key. Anything else: off. Read once a page.
// (Each key is read by NAME, never through a parameter: the settings census resolves a storage key from the call that
// names it. lib/persistence/persistenceManifest.test.js; the same shape as conflationSwitch.js.)

import { chartSpeedKilled, deviceStoreKillSeen } from '../../lib/chartSpeed'

export const PRESS_FRESHEN_KEY = 'uct.press.freshen'

/** Pure: a press switch from the browser's stored value and the build's constant. */
export function resolvePressSwitch({ stored = null, buildConst } = {}) {
  if (stored === '1') return true
  if (stored === '0') return false
  return buildConst === '1' || buildConst === 1 || buildConst === true
}

let _buildFreshen
try { _buildFreshen = import.meta.env.VITE_PRESS_FRESHEN } catch { _buildFreshen = undefined }

function _storedFreshen() {
  try { return globalThis.localStorage?.getItem(PRESS_FRESHEN_KEY) ?? null } catch { return null }
}

let _freshen = null
/** Does a press bring a drawn, stale hidden layer current and swap to it (design A, part 1)? */
export function pressFreshenOn() {
  if (_freshen === null) _freshen = resolvePressSwitch({ stored: _storedFreshen(), buildConst: _buildFreshen })
  return _freshen
}
/** Tests: force the switch (null re-reads it). */
export function __setPressFreshenForTests(v) { _freshen = v === null || v === undefined ? null : !!v }

export const PRESS_LATE_CATCHUP_KEY = 'uct.press.lateCatchUp'

let _buildLateCatchUp
try { _buildLateCatchUp = import.meta.env.VITE_PRESS_LATE_CATCHUP } catch { _buildLateCatchUp = undefined }

function _storedLateCatchUp() {
  try { return globalThis.localStorage?.getItem(PRESS_LATE_CATCHUP_KEY) ?? null } catch { return null }
}

let _lateCatchUp = null
/** Does a swap whose shown layer is behind the store only in the answer stamps catch it up after the paint (design A,
 *  part 2)? */
export function pressLateCatchUpOn() {
  if (_lateCatchUp === null) _lateCatchUp = resolvePressSwitch({ stored: _storedLateCatchUp(), buildConst: _buildLateCatchUp })
  return _lateCatchUp
}
/** Tests: force the switch (null re-reads it). */
export function __setPressLateCatchUpForTests(v) { _lateCatchUp = v === null || v === undefined ? null : !!v }

export const PRESS_EARLY_FIT_KEY = 'uct.press.earlyFit'

let _buildEarlyFit
try { _buildEarlyFit = import.meta.env.VITE_PRESS_EARLY_FIT } catch { _buildEarlyFit = undefined }

function _storedEarlyFit() {
  try { return globalThis.localStorage?.getItem(PRESS_EARLY_FIT_KEY) ?? null } catch { return null }
}

let _earlyFit = null
/** Does a row-aimed hidden pane fit its header in the task its chart drew the row in (design A, part 3)? */
export function pressEarlyFitOn() {
  if (_earlyFit === null) _earlyFit = resolvePressSwitch({ stored: _storedEarlyFit(), buildConst: _buildEarlyFit })
  return _earlyFit
}
/** Tests: force the switch (null re-reads it). */
export function __setPressEarlyFitForTests(v) { _earlyFit = v === null || v === undefined ? null : !!v }

export const PRESS_WHOLE_COPY_KEY = 'uct.press.wholeCopy'

let _buildWholeCopy
try { _buildWholeCopy = import.meta.env.VITE_PRESS_WHOLE_COPY } catch { _buildWholeCopy = undefined }

function _storedWholeCopy() {
  try { return globalThis.localStorage?.getItem(PRESS_WHOLE_COPY_KEY) ?? null } catch { return null }
}

let _wholeCopy = null
/** Is a held D / W / M switch shown when the device's whole copy lands, not at the hold's timer? */
export function pressWholeCopyOn() {
  if (_wholeCopy === null) _wholeCopy = resolvePressSwitch({ stored: _storedWholeCopy(), buildConst: _buildWholeCopy })
  return _wholeCopy
}
/** Tests: force the switch (null re-reads it). */
export function __setPressWholeCopyForTests(v) { _wholeCopy = v === null || v === undefined ? null : !!v }

export const PRESS_QUIET_DAILY_KEY = 'uct.press.quietDaily'

let _buildQuietDaily
try { _buildQuietDaily = import.meta.env.VITE_PRESS_QUIET_DAILY } catch { _buildQuietDaily = undefined }

function _storedQuietDaily() {
  try { return globalThis.localStorage?.getItem(PRESS_QUIET_DAILY_KEY) ?? null } catch { return null }
}

let _quietDaily = null
/** Which rule shows a daily chart of a ticker that has not traded today at the press: 'off' (none), 'two' (the device's word and a
 *  second witness) or 'word' (the word alone: this browser only, never the build). */
export function pressQuietDaily() {
  if (_quietDaily === null) {
    const stored = _storedQuietDaily()
    _quietDaily = stored === 'word' ? 'word' : resolvePressSwitch({ stored, buildConst: _buildQuietDaily }) ? 'two' : 'off'
  }
  return _quietDaily
}
/** Tests: force the switch ('off' | 'two' | 'word'; null re-reads it). */
export function __setPressQuietDailyForTests(v) { _quietDaily = v ?? null }

export const PRESS_DAY_MARK_KEY = 'uct.press.dayMark'

function _storedDayMark() {
  try { return globalThis.localStorage?.getItem(PRESS_DAY_MARK_KEY) ?? null } catch { return null }
}

let _dayMark = null
/** Is the build's mark on a device's daily copy believed? Yes, unless this browser says '0', the server's chart-speed kill was in
 *  the cookies at the page's load (both read once a page), or a kill has been seen since (a plain boolean: lib/chartSpeed). */
export function pressDayMarkOn() {
  if (_dayMark === null) _dayMark = _storedDayMark() !== '0' && !chartSpeedKilled()
  return _dayMark && !deviceStoreKillSeen()
}
/** Tests: force the switch (null re-reads it). */
export function __setPressDayMarkForTests(v) { _dayMark = v === null || v === undefined ? null : !!v }
