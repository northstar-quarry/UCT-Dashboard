// app/src/data/deviceStore/morningFirst.js — THE MORNING-FIRST SWITCH, as the page reads it (2026-12-29).
//
// A returning browser's held copies are all expired on its first visit of a trading day (the split guard: a copy answers
// for its as-of session and the next), so every chart reads the server until the night's files have landed. Two things
// decide how long that lasts, and this switch turns each on (workerCore.js "MORNING FIRST", client.js start()):
//   'order'  the files taken at once go in SCREEN order: what a chart on screen reads first, D after the intraday packs
//   'start'  ...and the page asks for them when its worker starts, not after its first chart paint and an idle period
//            (that ask starts an ingest only when a held copy no longer serves)
// OFF unless the server says so. The page's copy is a cookie the server writes beside every auth answer while
// DEVICE_MORNING_FIRST_ENABLED is set on web (api/routers/auth.py `_set_morning_first_cookie`; docs/feature_flags.json): in the jar
// before a page load starts, so the worker's first ask can carry it, and set with no deploy. `uct_morning_first=order`,
// `=1` (both parts) or `=0` (off, said out loud: the way to take it back at once; an unset variable writes nothing and
// each browser's copy runs out within a day). Any other value: off.
//
// Read ONCE per page load. ⛔ Zero imports: client.js is its only reader, and this must cost that chunk only itself.

/** The cookie's name. api/routers/auth.py MORNING_FIRST_COOKIE is the other half; tests/test_morning_first_switch.py
 *  reads both files and pins them equal. */
export const MORNING_FIRST_COOKIE = 'uct_morning_first'

/** The switch in this cookie string: 'order', 'start' (the cookie's `1`), or null (off). Pure. */
export function morningFirstOf(jar) {
  for (const part of String(jar || '').split(';')) {
    const eq = part.indexOf('=')
    if (eq <= 0 || part.slice(0, eq).trim() !== MORNING_FIRST_COOKIE) continue
    const v = part.slice(eq + 1).trim()
    return v === '1' ? 'start' : v === 'order' ? 'order' : null
  }
  return null
}

let _read            // this page load's answer (undefined: not read yet)

/** This page load's switch: 'order' | 'start' | null. No document (a worker) or an unreadable jar: off. */
export function morningFirst() {
  if (_read === undefined) {
    try { _read = morningFirstOf(document.cookie) } catch { _read = null }
  }
  return _read
}

/** Tests: forget what this page load read. */
export function __resetMorningFirstForTests() { _read = undefined }
