// app/src/data/deviceStore/tailWord.js — a device copy's newest candle in a few numbers (the worker's `tails` op).
//
// The bar store asks it of names it already holds from the server, to learn that nothing traded since
// (data/barStore/heldVouch.js). The copy is the one a read would answer, under every rule of a read (the split guard, a
// gap, a late name: engine.js, live.js): a copy the device would not hand out has no word either.
import { etMinuteOfDay } from '../../components/chart/barTime'

/**
 * `cols`: the engine's answer for one name (columns, `through`, `forming`), or null. Returns null, or
 *   through   unix s the copy is complete up to
 *   last      its newest CLOSED candle's time, or null (it holds only the forming one); candle: that candle's {o, h, l, c, v}
 *   n         how many closed candles it holds of the ET day `through` is in
 *   forming   the time of the candle still forming at `through`, or null
 */
export function tailWordOf(cols) {
  const t = cols?.t
  if (!t?.length || !Number.isFinite(cols.through)) return null
  const forming = cols.forming ? t[t.length - 1] : null
  const end = forming == null ? t.length : t.length - 1
  const at = Math.floor(cols.through) - 1
  const day = at - (at % 60) - etMinuteOfDay(at) * 60   // (ET midnight; no session crosses a clock change)
  let n = 0
  while (n < end && t[end - 1 - n] >= day) n++
  const i = end - 1
  const candle = end ? { o: cols.o[i], h: cols.h[i], l: cols.l[i], c: cols.c[i], v: cols.v[i] } : null
  return { through: cols.through, last: end ? t[i] : null, candle, n, forming }
}
