// app/src/components/chart/rangeSwitches.js
// (2026-12-28, the dates-and-ranges build 2) One switch per change to how an intraday range or Origin press gets its rows.
// Each is on unless this browser's localStorage says '0', and is read at the press, so a flip needs no reload.
// (Each key is read by NAME, never through a parameter: the settings census resolves a storage key from the call that names it.
// lib/persistence/persistenceManifest.test.js; the same shape as pressSwitch.js and conflationSwitch.js.)
const READ = Object.freeze({
  // the wait is decided on the range ASKED, and rows the store holds are drawn in the press
  asked: () => globalThis.localStorage?.getItem('uct.chart.rangeAsked'),
  // the pointer's rest on a range button reads (and draws) the rows that range needs
  ahead: () => globalThis.localStorage?.getItem('uct.chart.rangeReadAhead'),
  // a range one older window does not cover asks the next one, inside the same wait
  reads: () => globalThis.localStorage?.getItem('uct.chart.rangeReads'),
  // the wait says so, and lasts as long as the read runs (RANGE_READ_WAIT_MS)
  wait: () => globalThis.localStorage?.getItem('uct.chart.rangeWait'),
  // Origin keeps waiting while its read runs (ORIGIN_READ_WAIT_MS)
  origin: () => globalThis.localStorage?.getItem('uct.chart.originWait'),
  // Origin moves the render window to the first bar (and the way back moves it back); '0': widens it. (Off for a day, 2026-12-29: a
  // join of older rows dropped the moved window's cut, windowedChart.js scrollToPosition. StockChart.originWindow.test.jsx O8.)
  place: () => globalThis.localStorage?.getItem('uct.chart.originPlace'),
  // (2026-12-31) D/W/M: a history the store has settled with nothing older to join is whole (rangeNav.wholeProof `settled`), and a
  // press that waits for older rows looks again when their read ends; '0': the 6 s timer, as before
  young: () => globalThis.localStorage?.getItem('uct.chart.youngRange'),
})
/** Is the switch `name` on in this browser? (No storage, or a name that is none: on.) */
export const rangeOn = (name) => { try { return READ[name]() !== '0' } catch { return true } }
