// app/src/components/chart/engine/jsLane/pictures.js
//
// ⭐⭐ (2026-12-31) THE LISTS A PROGRAM READS AS THEY STAND NOW: trades disclosed by members of Congress (`bar.congress()`), revenue
// by product and region (`bar.segments()`), the last earnings calls (`bar.calls()`). Each is one object, not a value a bar, so it is
// handed to a run as it is under '<read>|now' (`prelude.js::pictureOf`), and the read's own column holds its one number on the newest
// bar. The server's twin is `api/services/chart_pictures.py` READS. (No imports: the registry's graph reads this file.)

/** read id -> the answer's field (`pineDataCatalog.json`). */
export const PICTURE_READS = Object.freeze({
  'EV-FCX-D0': 'UCT_CONGRESS_NOW:D',
  'EV-FSG-D0': 'UCT_SEGMENTS_NOW:D',
  'EV-FCL-D0': 'UCT_CALLS_NOW:D',
  // news headlines, dark-pool blocks, options-flow prints, 13F holders, the options chain (`api/services/chart_lists.py`)
  'EV-FHL-D0': 'UCT_HEADLINES_NOW:D',
  'EV-FDB-D0': 'UCT_BLOCKS_NOW:D',
  'EV-FPR-D0': 'UCT_PRINTS_NOW:D',
  'EV-FTH-D0': 'UCT_HOLDERS_NOW:D',
  'EV-FCH-D0': 'UCT_CHAIN_NOW:D',
})
export const nowKey = (id) => `${id}|now`

const stamps = new WeakMap()
let serial = 0
/** One name per list handed (a newer answer is a new object), so a run's key never reads through a call's every word. */
export function pictureStamp(now) {
  if (!now || typeof now !== 'object') return '-'
  if (!stamps.has(now)) stamps.set(now, ++serial)
  return stamps.get(now)
}
