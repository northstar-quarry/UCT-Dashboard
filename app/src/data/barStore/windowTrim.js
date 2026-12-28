// app/src/data/barStore/windowTrim.js — the rows of a dated window's answer the view draws, and no deeper (2026-12-26).
//
// ⚡ R4 of the cloud A/A rig (2026-12-26): a date jump read 18,000-19,000 rows for a view whose regular-hours chart draws
// about 7,100 bars, and the page merged and drew every one of them before the paint (the decode reply's continuation, p50
// 195 ms on the normal device, 338 ms on the slow one). The read's count is the view's drawn rows grossed up by a BUSY
// name's regular-hours share (coverRows windowReadRows); a thin name, and a 60m regular-session grid, hold far more drawn
// rows in that many rows. Only the newest rows holding the view's drawn rows (coverRows windowDrawnRows) are needed: the
// rest lie left of the view's lookback. A pure leaf: the network's landing (`_trimWindow`) is its one caller.
//
// ⛔ NEVER A SHORT VIEW. The rows kept are a SUFFIX of the answer: every row from the `drawn`-th newest drawn row to the
// newest, the rows between them included (an extended-hours row the regular view skips stays where it was). So the
// newest `drawn` drawn rows are the answer's own, bar for bar, and a view that draws at most `drawn` rows draws exactly
// what the whole answer drew. An answer holding fewer drawn rows than that is kept whole (nothing to cut), and `keep`
// whole rows are never cut either (an ask that named rows, not a view: network `plainDepth`).

/**
 * The index of the first row of `bars` (oldest first) to keep: 0 keeps every row.
 * @param {Array<{t:number}>} bars
 * @param {number} drawn  the drawn rows to keep (0 or less: keep all)
 * @param {number} keep   the newest whole rows never cut (0: none)
 * @param {(b: object) => boolean} isDrawn  does the view draw this row (barTime.drawnInRth)
 */
export function windowKeepFrom(bars, drawn, keep, isDrawn) {
  const n = Array.isArray(bars) ? bars.length : 0
  if (!n || !(drawn > 0)) return 0
  let seen = 0
  let i = n - 1
  for (; i >= 0; i--) {
    if (isDrawn(bars[i]) && ++seen >= drawn) break
  }
  if (i <= 0) return 0                        // fewer drawn rows than asked (or exactly all of them): nothing to cut
  const floor = n - Math.max(0, Math.floor(Number(keep) || 0))
  return Math.max(0, Math.min(i, floor))
}

/**
 * ⛔ (review of #6571, F6) Did a trimmed landing come out short? `rows`: the entry as landed; `firstT`: the first kept row's
 * time; `count(rows, cap)`: the drawn rows in `rows`, up to `cap` (barTime.rthRowCount). Counted on the KEPT SUFFIX only
 * (rows at or after `firstT`): rows the entry held older than it (a staged deeper join) would hide a suffix the reducer cut.
 */
export function keptFellShort(rows, firstT, drawn, count) {
  if (!Array.isArray(rows)) return false
  let i = rows.length
  while (i > 0 && rows[i - 1]?.t >= firstT) i--
  return count(i > 0 ? rows.slice(i) : rows, drawn) < drawn
}
