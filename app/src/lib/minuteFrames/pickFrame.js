// app/src/lib/minuteFrames/pickFrame.js — one decoded minute frame, cut down to the symbols a reader holds.
//
// WHY (2026-12-09, #4424). The page's minute feed (data/barStore/minuteFeed.js) reads the universe minute file once a minute
// to keep the copies the bar store HOLDS current: a hundred symbols or so out of ~8,500. Decoding the whole frame on the
// page's main thread measured 0.9 ms (median; 6 ms worst) and applying it 0.3 ms more, every minute, beside the device
// store worker's own decode of the same file. So the page decodes it in a small worker (data/barStore/minuteFrameDecode
// .worker.js) and is handed back only the records of the symbols it asked for: a few hundred numbers.
//
// THE SAME FRAME, FEWER ROWS. `pickSymbols` keeps the header exactly (seq, prev_seq, epoch, minute, flags, complete: the
// consumer's chain, INCOMPLETE and epoch rules read those), every block (minute, kind) in order with only its kept rows,
// and the DAILY section's kept rows. A symbol not asked for is absent, exactly as if it had not traded: the reader's rule
// for a symbol it did not hold when the frame was applied (minuteFeed.js: not kept, so never walked over). Pure.

import { decodeFrame } from './codec'

/** `f` (codec.decodeFrame's shape) with only the records of the symbols in `keep` (a Set or an array of names). */
export function pickSymbols(f, keep) {
  const want = keep instanceof Set ? keep : new Set(keep)
  const map = new Int32Array(f.symbols.length).fill(-1)
  const symbols = []
  for (let i = 0; i < f.symbols.length; i++) if (want.has(f.symbols[i])) { map[i] = symbols.length; symbols.push(f.symbols[i]) }
  const cut = (src, rows) => {
    const n = rows.length
    const out = { n, sym: new Uint32Array(n), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n),
      c: new Float64Array(n), v: new Float64Array(n) }
    const extra = src.av ? 'av' : (src.pc ? 'pc' : null)
    if (extra) out[extra] = new Float64Array(n)
    rows.forEach((r, j) => {
      out.sym[j] = map[src.sym[r]]
      out.o[j] = src.o[r]; out.h[j] = src.h[r]; out.l[j] = src.l[r]; out.c[j] = src.c[r]; out.v[j] = src.v[r]
      if (extra) out[extra][j] = src[extra][r]
    })
    return out
  }
  const kept = []
  const blocks = f.blocks.map((b) => {
    const start = kept.length
    for (let r = b.start; r < b.end; r++) if (map[f.sym[r]] >= 0) kept.push(r)
    return { minute: b.minute, kind: b.kind, start, end: kept.length }
  })
  const rows = cut(f, kept)
  let daily = null
  if (f.daily) {
    const d = []
    for (let r = 0; r < f.daily.n; r++) if (map[f.daily.sym[r]] >= 0) d.push(r)
    daily = cut(f.daily, d)
    if (!('pc' in daily)) daily.pc = null
  }
  return { ...f, symbols, blocks, n: rows.n, sym: rows.sym, o: rows.o, h: rows.h, l: rows.l, c: rows.c, v: rows.v,
    av: f.av ? rows.av : null, daily }
}

/** Decode the RAW frame `u8` and keep only `keep`'s records (what the decode worker runs). Throws what decodeFrame throws. */
export function decodePicked(u8, keep) {
  return pickSymbols(decodeFrame(u8), keep)
}
