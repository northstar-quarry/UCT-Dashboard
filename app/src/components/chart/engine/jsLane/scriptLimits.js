// app/src/components/chart/engine/jsLane/scriptLimits.js
//
// ⭐⭐ (2026-12-12, lane V) WHAT ONE RUN OF A JAVASCRIPT INDICATOR MAY TAKE, SCALED BY THE BARS IT READS.
//
// Measured on the 94 JavaScript builds of dev set A (AAPL daily, 5,000 and 11,588 bars): a script's work per bar is the
// same at either length. QuickJS calls its interrupt handler once per 10,000 jumps and calls, so the number of those calls
// ("ticks") is the WORK a run did, the same on a fast and a slow computer: 0.04 a bar at the median, 0.83 at the most.
//
//   ticks       the limit a runaway script meets: 5 a bar (6x the heaviest honest script), never under 25,000.
//   deadlineMs  a backstop on the clock, generous because it is met by a slow or busy computer too. It is needed because a
//               tick does not see time spent inside one built-in call (sorting a long list). Met once, the run is tried
//               again (`jsWorkerClient.js`).
//   memoryBytes 64 MiB was enough at 5,000 bars and too little at 11,588: 8 KiB a bar on top.
// (No imports: the page, the worker and the registry's graph all read this file.)

/** The most bars one run reads in the background worker: every depth a chart loads (`barsBackfill.js::fullBarsFor`, 32,000
 *  at most), the same ceiling as a Pine run's (`runtime/limits.js` HISTORY). */
export const SCRIPT_MAX_BARS = 32768
/** The most a run on the PAGE'S OWN thread reads (no worker could be started): the chart is frozen while it runs. */
export const SCRIPT_PAGE_BARS = 5000
export const TICK_STEPS = 10000
/** The longest JavaScript indicator the engine runs (`jsRun.js` MAX_SOURCE_CHARS; the server's `script_definitions.py`
 *  MAX_SOURCE_CHARS, held equal by `tests/test_code_paste_one_line.py`). The composer counts a pasted one against it
 *  (`builder/authoring/codePaste.js`). */
export const SCRIPT_MAX_SOURCE_CHARS = 60000
const STACK_BYTES = 512 * 1024

export function limitsFor(bars, { page = false } = {}) {
  const n = Math.max(1, bars | 0)
  return Object.freeze({
    ticks: Math.max(25000, 5 * n),
    deadlineMs: page ? 4000 : Math.max(15000, 3 * n),
    memoryBytes: 64 * 1024 * 1024 + 8192 * n,
    stackBytes: STACK_BYTES,
  })
}

/** The member's sentence for each stop: which one it was, and what to do. */
export const workSentence = (bars) => `the script was stopped because it did far more work than a script may on ${bars.toLocaleString('en-US')} bars. `
  + 'It usually means a loop that never ends, or one that walks the whole history again on every bar'
export const clockSentence = (ms) => `the script was stopped after ${Math.round(ms / 1000)} s without finishing on this computer. `
  + 'It was still within the work a script may do, so a busy or slow computer can cause this'
