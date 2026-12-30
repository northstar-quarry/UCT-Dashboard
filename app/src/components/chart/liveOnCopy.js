// app/src/components/chart/liveOnCopy.js
//
// ⭐ (2026-12-30) A CHART DRAWN FROM A SAVED COPY TAKES THE STREAM'S CANDLE BEFORE THE SERVER HAS ANSWERED FOR IT. The channel that
// moves a chart's newest candle (useBarSnapshotBars viewDevelopingOf, devFlushTakes) waited for the key's first answer, because a
// forming candle restored from disk is as old as its copy and must not pass for the live one. The live stream's own candle waited
// with it: the page held the current price and the first frame after a switch still showed the copy's. (A market-hours run of the
// live page as a returning member, 2026-12-30: 19 of 84 charts, 0.004 to 0.04 % off, right again after 77 ms in the middle and
// 690 ms at nine in ten.) A render already drew it (adapter legacyBars puts the store's candle into the rows, whatever its source);
// only the channel did not, so a chart drawn before the candle came stood still where one drawn after it did not.
//
// WHICH CANDLE MAY. The one the STREAM delivered for this very key (a frame of another ticker or timeframe never reaches the
// entry), whole as the server sends it: never one a price tick opened or moved, and never a D / W / M candle (its minutes are
// folded into the server's own bar). With nothing missing between the copy and it: the store's own gap marks, and no new history
// on its way. And on the copy's own price scale (COPY_SCALE_BAND).
// Everything else waits for the answer as it always did. ⛔ It decides nothing about what the store holds, nor which copy may be
// shown, nor which hours a view draws (the paint's own rule, StockChart).
//
// ON by default. Per browser: localStorage 'uct.liveOnCopy' = '0' turns it off, from the next page load. The live candle's own
// switch and the server's chart speed kill turn it off too, on an open page within a minute (data/barStore/liveSoonSwitch.js).
import { DEV_SRC, isDateTf } from '../../data/barStore/types'
import { liveSoonOn } from '../../data/barStore/liveSoonSwitch'

export const LIVE_ON_COPY_KEY = 'uct.liveOnCopy'

/**
 * How far the stream's price may be from the copy's last closed candle (a share of it). A split overnight leaves a copy on the old
 * scale until the server's answer replaces it, and the smallest usual one (five for four) moves a price by a fifth. The two candles
 * are next to each other in time, so a real move as large is rare, and then the chart waits for the answer, as it did.
 */
export const COPY_SCALE_BAND = 0.1

let _on = null       // this page's own answer (null: not read yet)
export function liveOnCopyOn() {
  if (_on === null) { try { _on = globalThis.localStorage?.getItem(LIVE_ON_COPY_KEY) !== '0' } catch { _on = true } }
  return _on && liveSoonOn()
}

/** May the forming candle of `s` (a store entry no server answer has reached yet) be drawn onto its copy? */
export function liveOnCopy(s) {
  const d = s?.developing
  if (!d || d.src !== DEV_SRC.PUSH || d.ticked || d.provisional || isDateTf(s.tf)) return false
  if (s.liveGapFrom != null || s.extGapFrom != null || s.localHoleFrom != null || s.pendingHistoryRev != null) return false
  const last = s.bars?.length ? s.bars[s.bars.length - 1].c : NaN   // (no copy: nothing to draw it on)
  return Math.abs(d.c - last) <= last * COPY_SCALE_BAND && liveOnCopyOn()
}

/** Tests: a new page load. */
export function __resetLiveOnCopyForTests() { _on = null }
