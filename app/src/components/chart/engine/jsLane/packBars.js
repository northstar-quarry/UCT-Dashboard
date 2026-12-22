// app/src/components/chart/engine/jsLane/packBars.js
//
// A chart's bars as the JavaScript lane reads them: a bar's time, and the rows packed for the background worker. (No
// imports: it is on the page, and the prelude and the sandbox are not until an indicator runs.)

/**
 * ⛔⛔ (2026-11-30) A bar's time as the prelude reads it (`bar.time`: ms since 1970, UTC, `script_lane_contract.md`).
 * The chart's bars carry a D/W/M bar as its ISO date (-> UTC midnight of that date) and an intraday bar as unix SECONDS,
 * which this handed over verbatim: every intraday `bar.time` was 1000x small and `bar.session` read January 1970. A
 * number below 1e11 is seconds (1e11 ms is 1973). The server lane (`script_server_lane._ms`) is the twin of this rule.
 */
export function barTimeMs(t) {
  if (typeof t === 'number') return Number.isFinite(t) ? (t < 1e11 ? t * 1000 : t) : null
  if (typeof t === 'string') { const ms = Date.parse(t); return Number.isFinite(ms) ? ms : null }
  return null
}

/** ⭐⭐ (2026-12-21) The chart's symbol as a script reads it (`bar.ticker`): the text, trimmed, upper case; '' for anything
 *  that is not text. ONE spelling for every host of a run (chart, worker, builder's check), so they cannot differ; the
 *  prelude spells what it is handed the same way, and so does the server lane (`script_server_lane.run`). */
export const scriptTicker = (sym) => (typeof sym === 'string' ? sym.trim().toUpperCase() : '')

/** The rows as one typed array (o, h, l, c, v, ms), so a post copies numbers and never objects. NaN is no value. */
export function packBars(bars) {
  const out = new Float64Array(bars.length * 6)
  const num = (v) => (typeof v === 'number' ? v : NaN)
  for (let i = 0, k = 0; i < bars.length; i++, k += 6) {
    const b = bars[i]
    out[k] = num(b.o); out[k + 1] = num(b.h); out[k + 2] = num(b.l); out[k + 3] = num(b.c); out[k + 4] = num(b.v); out[k + 5] = num(barTimeMs(b.t))
  }
  return out
}
