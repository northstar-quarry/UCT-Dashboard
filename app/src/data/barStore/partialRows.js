// A COIN'S CANDLES WHILE WEB RESTARTS (2026-12-26). bars-api then answers them, and its live prices begin with the first
// ask: from `partial_from` on (api/crypto_bars.py `_partial_from`) its candles are made of part of what traded. The page has
// watched those candles from their start, so it keeps their open and their range and takes only what is new. The first
// answer of web's own carries no `partial_from` and replaces them all.
// ⛔ The candle under way counts too, on both sides: the store holds it beside its rows (`developing`) and the answer sends
// it beside its rows. Its range only ever widens there (reducer S4), so a vendor's 24-hour range let in once would stay on
// a day candle until the page was loaded again.
import { dateLabelToUnix } from './types'

const num = (v) => typeof v === 'number' && Number.isFinite(v)
const at = (t) => (typeof t === 'string' ? dateLabelToUnix(t) : t)

function joinRow(h, r) {
  if (!r || !h || ![h.o, h.h, h.l, r.h, r.l, r.c].every(num)) return r
  // a day's range in the answer is the vendor's own, for some coins the last 24 hours': only its price is new here
  const [hi, lo] = typeof r.t === 'string' ? [r.c, r.c] : [r.h, r.l]
  return { ...r, o: h.o, h: Math.max(h.h, hi), l: Math.min(h.l, lo), ...(num(h.v) && num(r.v) ? { v: Math.max(h.v, r.v) } : {}) }
}

/** Pure: `json` (an answer: `bars` oldest first, `developing`; a day is its label) with its candles from `partial_from`
 *  on joined to the ones `held` (the store's snapshot: every `t` in unix seconds). The SAME object when none is held. */
export function joinPartial(held, json) {
  const start = at(json?.partial_from)
  if (!num(start) || !Array.isArray(json.bars)) return json
  const byT = new Map()
  const bars = held?.bars || []
  for (let i = bars.length - 1; i >= 0 && bars[i].t >= start; i--) byT.set(bars[i].t, bars[i])
  if (held?.developing && held.developing.t >= start) byT.set(held.developing.t, held.developing)
  if (!byT.size) return json
  const join = (r) => joinRow(r && byT.get(at(r.t)), r)
  return { ...json, bars: json.bars.map(join), ...(json.developing ? { developing: join(json.developing) } : {}) }
}
