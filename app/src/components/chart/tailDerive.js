// app/src/components/chart/tailDerive.js
//
// ⭐ (2026-12-12, the chart-speed rig: a flip press on eight linked charts re-derived each shown chart's session rows, its
// 52-week volume highs and its highest-volume bar over the WHOLE series, because a live tick gives the rows a new array)
// A TICK RE-DERIVES ONLY THE NEWEST ROWS. Each function here takes the previous rows (`prev`), what was derived from them
// (`prevOut`, and what the derivation noted, `prevNote`) and the new rows (`rows`), and answers the derivation of `rows`
// from that, touching only the rows from the previous newest one on; or null, and the caller derives everything as before.
// Whenever it answers, the answer is the full derivation's, value for value (and the SAME array where the full one hands
// the input back). It answers only when the new rows are the previous ones, the same OBJECTS, up to the previous newest
// row, with at most TAIL_MAX_NEW rows added after it (a tick on the newest row, the next bars): rows are never mutated
// (data/barStore/reducer.js freezeBar), so a row that is the same object is the same values. Anything else (a replaced or
// corrected row, a split, history joined in front, a shrink) answers null.

import { foldOffGridBars } from './offGridBars'
import { keepRthBars } from './barTime'

export const TAIL_MAX_NEW = 64

/** The index of the previous newest row when `rows` are `prev` up to it (the same objects) plus at most TAIL_MAX_NEW
 *  rows after it, else -1. */
export function tailStart(prev, rows) {
  if (!Array.isArray(prev) || !Array.isArray(rows) || !prev.length) return -1
  const s = prev.length - 1
  if (rows.length < prev.length || rows.length - prev.length > TAIL_MAX_NEW) return -1
  // ⛔ (review of #4888, L1) ONLY ROWS PROVABLY FROZEN: the bar store's rows are (reducer freezeBar), the legacy cache's (the
  // bar store off, uct.barStore) are not, and an unfrozen row edited in place would make a reused prefix stale. The oldest
  // row and the newest reused one are checked (rows of one source are frozen alike)
  if (!Object.isFrozen(rows[0]) || (s > 0 && !Object.isFrozen(rows[s - 1]))) return -1
  // (review of #4888) every reused row frozen, checked in the same pass as its identity
  for (let i = 0; i < s; i++) if (rows[i] !== prev[i] || !Object.isFrozen(rows[i])) return -1
  return s
}

/**
 * chartDerived.sessionBarsOf, from the previous rows' result: the off-grid fold and the regular-hours filter of only the
 * rows from the previous newest on. `prevNote`: { fold: the fold handed the rows back (no off-grid row), rth: the filter
 * handed them back (every row regular-hours) }. Answers { out, note } or null.
 */
export function sessionTail(prev, prevOut, prevNote, rows, p) {
  if (!p || !p.intradayLike || !prevNote || !prevNote.fold) return null
  const s = tailStart(prev, rows)
  if (s < 0) return null
  const tail = rows.slice(s)
  // the fold hands the rows back only when no row is off its grid: the prefix had none (prevNote.fold), the tail must not
  if (p.isIntraday && foldOffGridBars(tail, p.tf, { showExtended: p.showExtended }) !== tail) return null
  if (p.showExtended) return { out: rows, note: { fold: true, rth: true } }
  const keptTail = keepRthBars(tail)
  const tailAll = keptTail === tail
  if (prevNote.rth && tailAll) return { out: rows, note: { fold: true, rth: true } }
  if (!Array.isArray(prevOut)) return null
  // the previous output's rows from the prefix: all of it but the previous newest row, when that row was kept
  const k = prevOut.length && prevOut[prevOut.length - 1] === prev[s] ? prevOut.length - 1 : prevOut.length
  return { out: prevOut.slice(0, k).concat(keptTail), note: { fold: true, rth: false } }
}

/**
 * chartDerived.computeHVC (a bar whose volume beats every one of the 252 before it), from the previous rows' set: only the
 * rows from the previous newest on are decided again (each against the 252 rows before it). Only with the full window on
 * both sides (more than 252 rows before and after): the window shrinks for a shorter series and every decision moves.
 */
export function hvcTail(prev, prevSet, rows) {
  const LB = 252
  if (!(prevSet instanceof Set) || !Array.isArray(prev) || prev.length - 1 < LB) return null
  const s = tailStart(prev, rows)
  if (s < 0) return null
  const out = new Set()
  // (insertion order kept: ascending, as the full walk adds them)
  for (const t of prevSet) { if (t === prev[s].t) break; out.add(t) }
  for (let i = s; i < rows.length; i++) {
    const vol = rows[i].v || 0
    let max = -Infinity
    for (let j = Math.max(0, i - LB); j < i; j++) { const v = rows[j].v || 0; if (v > max) max = v }
    if (i >= LB && max !== -Infinity && vol > max) out.add(rows[i].t)
  }
  return out
}

/**
 * chartDerived.volExtremesOf's highest-volume bar, from the previous rows' (`prevHve`: the bar, or null): only the rows
 * from the previous newest on are compared with it (the earliest of equal volumes wins, as the full walk). The previous
 * winner must sit before the previous newest row (a winner that moved is found again by the full walk). Answers
 * { hve } (the bar, or null) or null.
 */
export function hveTail(prev, prevHve, rows) {
  const s = tailStart(prev, rows)
  if (s < 0) return null
  let hve = prevHve || null
  if (hve) {
    let at = -1
    for (let i = s - 1; i >= 0; i--) if (prev[i] === hve) { at = i; break }
    if (at < 0) return null
  } else {
    for (let i = 0; i < s; i++) if (prev[i].v != null) return null   // null with a volume in the prefix: not a walk's answer
  }
  for (let i = s; i < rows.length; i++) { const b = rows[i]; if (b.v != null && (!hve || b.v > hve.v)) hve = b }
  return { hve }
}
