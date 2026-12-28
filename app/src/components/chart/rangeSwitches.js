// app/src/components/chart/rangeSwitches.js
// (2026-12-28, the dates-and-ranges build 2) One switch per change to how an intraday range or Origin press gets its rows.
// Each is on unless this browser's localStorage says '0', and is read at the press, so a flip needs no reload.
export const RANGE_SWITCHES = Object.freeze({
  asked: 'uct.chart.rangeAsked',        // the wait is decided on the range ASKED, and rows the store holds are drawn in the press
  ahead: 'uct.chart.rangeReadAhead',    // the pointer's rest on a range button reads (and draws) the rows that range needs
  reads: 'uct.chart.rangeReads',        // a range one older window does not cover asks the next one, inside the same wait
  wait: 'uct.chart.rangeWait',          // the wait says so, and lasts as long as the read runs (RANGE_READ_WAIT_MS)
  origin: 'uct.chart.originWait',       // Origin keeps waiting while its read runs (ORIGIN_READ_WAIT_MS)
  place: 'uct.chart.originPlace',       // Origin moves the render window to the first bar (and the way back moves it back); '0': widens it
})
export const rangeOn = (name) => { try { return globalThis.localStorage?.getItem(RANGE_SWITCHES[name]) !== '0' } catch { return true } }
