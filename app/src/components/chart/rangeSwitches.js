// app/src/components/chart/rangeSwitches.js
// (2026-12-28, the dates-and-ranges build 2) One switch per change to how an intraday range or Origin press gets its rows.
// Each is on unless this browser's localStorage says '0' (`place` is off unless it says '1'), and is read at the press, so a flip
// needs no reload.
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
  // '1': Origin moves the render window to the first bar (and the way back moves it back); anything else widens it, as before.
  // ⛔ (2026-12-29, the slow machine's pair: 4 of 10 Origin presses on 5m, SMH XLK ARKK TSLA) OFF UNTIL THE WINDOW KEEPS ITS CUT: the
  // chart reads ahead at the first bar, and when 6,000 older rows joined a moved window the whole history was handed to the library,
  // which then reported a view on other months for 110 to 240 ms (reported between two draws; whether one was painted is not
  // known). A widened window reports one view (StockChart.originWindow.test.jsx O8).
  place: () => globalThis.localStorage?.getItem('uct.chart.originPlace'),
})
// On only where the browser asks for it; no storage: off.
const ASKED_ONLY = new Set(['place'])
/** Is the switch `name` on in this browser? (No storage, or a name that is none: on, but for ASKED_ONLY.) */
export const rangeOn = (name) => {
  const askedOnly = ASKED_ONLY.has(name)
  try { const v = READ[name](); return askedOnly ? v === '1' : v !== '0' } catch { return !askedOnly }
}
