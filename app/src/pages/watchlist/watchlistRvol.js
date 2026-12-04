// The Watchlist's RVOL column: "volume vs usual by this time of day", the SAME number the
// screener's live `rvol_live`, the chart header and the terminal headline show.
//
//     rvol = today's volume / (30-session average × the share of a normal day this stock —
//            or, without its own curve, the market — has usually traded by this minute)
//
// ⚰️ It was today's volume over the 20-session FULL-day average, which reads ~0.8x at
// 10:00 for a name trading three times its usual pace, so the column and the chart header
// disagreed all morning.
//
// Blank (null) before 09:45 ET, outside the session, or without a stored curve — the same
// as the header. A caller that ALREADY knows the ratio supplies `meta.rvol` directly (the
// breadth drill's payload carries `vr` but no raw volume); that stays as-is.
//
// The value is a PERCENT (2.0x = 200), the column's sort-compatible convention; the cell
// divides by 100.
// RVOL ONE DEFINITION (2026-11-30): regular-hours volume through the last closed 5m bucket (`quote.rth_vol`)
// over the name's usual regular-hours total by that same minute (lib/volumeCurve.js `rvolLive`). A name off
// the live feed keeps the old formula and is APPROXIMATE: `watchlistRvolInfo` says so, the cell shows "≈".
import { rvolLive } from '../../lib/volumeCurve'

/** `{ value (a percent), approx, reason }`, or `{ value: null }` for a blank. */
export function watchlistRvolInfo(sym, meta, quote, volCurve, now = new Date()) {
  if (Number.isFinite(meta?.rvol)) return { value: meta.rvol, approx: false, reason: null }
  const r = rvolLive(volCurve, sym, quote, meta?.avg_vol_30d, now)
  return r.value == null ? { value: null, approx: false, reason: null } : { ...r, value: r.value * 100 }
}

export function watchlistRvol(sym, meta, quote, volCurve, now = new Date()) {
  return watchlistRvolInfo(sym, meta, quote, volCurve, now).value
}
