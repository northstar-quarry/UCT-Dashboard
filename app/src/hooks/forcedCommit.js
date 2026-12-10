// ⭐ (2026-12-09, review of #4483) A SWITCH THE HAND-OFF'S CLOCK FORCED (useSymbolHandoff: 'hang', or a run's 'chain' bound):
// the chart was shown on rows that may be short of its view. The chart (useBarSnapshotBars) reads this: short candles stay
// off the screen until `until`, the end of the hand-off's ONE clock (HANDOFF_HANG_MS after that switch was asked: never a
// second wait after it), and "Loading full history" shows from the first short candle. A leaf module: it imports nothing.
const MAX = 50
const _forced = new Map()   // `${sym}|${tf}` -> wall ms the switch's own clock ends
const idOf = (sym, tf) => `${sym}|${tf}`
export function noteForcedCommit(sym, tf, until) {
  const id = idOf(sym, tf)
  _forced.delete(id)
  _forced.set(id, until)
  if (_forced.size > MAX) _forced.delete(_forced.keys().next().value)
}
/** A new switch to it: whatever an earlier one was forced on is over. */
export function clearForcedCommit(sym, tf) { _forced.delete(idOf(sym, tf)) }
/** The wall ms until which a forced switch's short candles stay off the screen (it may be past), or null: not forced. */
export function forcedCommitUntil(sym, tf) { return _forced.get(idOf(sym, tf)) ?? null }
