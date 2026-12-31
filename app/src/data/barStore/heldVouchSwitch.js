// app/src/data/barStore/heldVouchSwitch.js — the switch of "nothing traded since" (heldVouch.js), and its loader.
//
// In market hours a switch to a chart whose copy the page already holds from the server waits for the server again once a
// candle has closed since, although nothing traded in it. With this on, a witness's word ends that wait (heldVouch.js: the
// rule, its two witnesses, what each must prove).
//
// localStorage 'uct.press.vouch', build VITE_PRESS_VOUCH (the same values; the browser's own wins):
//   'device'   the device's word alone
//   'server'   the server's own proof alone, whoever asked for it
//   '1'        both
//   '0'        off, over the build too. Any other value counts as not set; neither set: off.
// Read once a page. The server's kill (lib/chartSpeed CHART_SPEED_ENABLED=0) turns it off over any of them.
//
// Tiny on purpose: prefetch.js imports it statically; the rule itself is one lazy chunk, loaded only where the switch is on
// and only after the page's first chart is painted. Off, the whole cost is one localStorage read.
import { chartSpeedKilled } from '../../lib/chartSpeed'
import { afterFirstChartPaint } from '../../lib/firstChartPaint'

/** Entry fields that are empty once a copy is settled: a repair due, a gap, local rows kept, a forming candle. */
const UNSETTLED = ['needsFull', 'error', 'pendingHistoryRev', 'stagedRise', 'liveGapFrom', 'extGapFrom', 'localHoleFrom', 'keptFrom', 'developing']
/** Is something of the held copy `s` still open? Then nobody says that nothing traded since (heldVouch.js, prefetch `quietCopy`). A copy
 *  the server has not answered yet always wants its first full read (`needsFull`): there, only a server's refusal is a doubt. */
export const unsettled = (s) => UNSETTLED.some((f) => s[f] != null && s[f] !== false && (f !== 'needsFull' || s.restSeen === true))
  || (s.restSeen !== true && s.invalidatedFor != null)

export const PRESS_VOUCH_KEY = 'uct.press.vouch'
const MODES = ['device', 'server', '1']

/** Pure: 'device' | 'server' | '1', or null (off), from the browser's stored value and the build's constant. */
export function resolvePressVouch({ stored = null, buildConst } = {}) {
  if (stored === '0') return null
  return [stored, buildConst].find((v) => MODES.includes(v)) ?? null
}

let _build
try { _build = import.meta.env.VITE_PRESS_VOUCH } catch { _build = undefined }

function _stored() {
  try { return globalThis.localStorage?.getItem(PRESS_VOUCH_KEY) ?? null } catch { return null }
}

let _mode
/** This page's mode ('device' | 'server' | '1'), or null: off. */
export function pressVouchMode() {
  if (_mode === undefined) _mode = resolvePressVouch({ stored: _stored(), buildConst: _build })
  return chartSpeedKilled() ? null : _mode
}
/** Tests: force the mode (undefined: read it again). */
export function __setPressVouchForTests(v) { _mode = v }

/**
 * The bar store's handle on the rule, or null while the switch is off. Until its chunk is here nobody vouches: a held copy
 * is judged as without the switch. `deps`: heldVouch.js createHeldVouch.
 */
export function appHeldVouch(deps, { load = () => import('./heldVouch.js') } = {}) {
  const mode = pressVouchMode()
  if (!mode) return null
  let rule = null
  let loadError = null
  afterFirstChartPaint(() => {
    Promise.resolve().then(load).then((m) => { rule = m.createHeldVouch({ ...deps, mode }) }).catch((err) => {
      // Not swallowed (TERM-033): kept and said. Every switch is decided as with the switch off.
      loadError = String(err?.message || err || 'unknown')
      try { console.warn('[heldVouch] did not start:', loadError) } catch { /* none */ }
    })
  })
  // (numbers only, for a measurement harness: the page has it only where the switch is on)
  try { window.__uctHeldVouch = { status: () => ({ mode, loadError, ...rule?.status() }) } } catch { /* no window */ }
  return {
    witness: (key, s, ext) => rule?.witness(key, s, ext) ?? null,
    landed: (key) => { rule?.landed(key) },
  }
}
