// app/src/components/chart/engine/jsLane/optionsNow.js
//
// ⭐⭐ (2026-12-30) WHAT `bar.options()` READS, AS A COLUMN. The options picture is one reading of now, a list, and a run is handed
// columns, one value a bar, cut to the window it computes on. So it rides at the END of a column as long as the bars, newest bar
// first: asOf (ms), spot, call wall, put wall, zero gamma, how many strikes, then strike, call OI, put OI, call GEX, put GEX of each.
// Read back by `prelude.js::options`; the server's own lane writes the same column (`script_server_lane.options_now_column`).

/** The data read a program lists for it, and the key its column is handed under. */
export const OPTIONS_READ = 'EV-FOS-D0'
export const OPTIONS_NOW_KEY = `${OPTIONS_READ}|now`
/** The answer's field (`pine_financial_uct.options_now`). */
export const OPTIONS_FIELD = 'UCT_OPTIONS_NOW:D'

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** `now` ({asOf, spot, callWall, putWall, zeroGamma, strikes: [[5 numbers]]}) as a column of `n` values. A chart too short for every
 *  strike keeps the ones with the most open interest. */
export function optionsNowColumn(now, n) {
  const out = new Array(n).fill(null)
  if (!now || !Array.isArray(now.strikes)) return out
  const room = Math.max(0, Math.floor((n - 6) / 5))
  const rows = now.strikes.filter((r) => Array.isArray(r) && r.length === 5 && r.every((v) => num(v) !== null))
  const kept = [...rows].sort((a, b) => b[1] + b[2] - a[1] - a[2]).slice(0, room).sort((a, b) => a[0] - b[0])
  const flat = [num(now.asOf) === null ? null : now.asOf * 1000, num(now.spot), num(now.callWall), num(now.putWall), num(now.zeroGamma),
    kept.length, ...kept.flat()]
  flat.forEach((v, k) => { if (k < n) out[n - 1 - k] = v })
  return out
}
