// app/src/pages/charts/freshenPress.js
//
// (2026-12-28, the review of #6671, finding 6) MAY A SYMBOL WRITE FRESHEN A HIDDEN LAYER? The press's freshener
// (hooks/handoffGroups decideGroupShow `freshen`; components/chart/useDoubleBuffer) renders a hidden chart synchronously
// with flushSync. React does not flush inside a render or a commit: a write made from an EFFECT would run the hidden
// re-render's callback, see no report, be refused, count a lost freshen and stop every freshen on the page for 20 s.
// Two rules, either one enough to say no:
//   - the caller says it writes from an effect (`fromEffect: true`: the deep link, the alert link);
//   - the member has not pressed a key, a pointer or typed in the last FRESHEN_PRESS_WINDOW_MS (lib/pressClock): a write
//     nobody pressed for is no press. This one needs no caller to remember anything: a restore, a link, an agent action
//     or any later write made from an effect at a quiet moment is covered by it.
// A press is a key (the handler runs in the keydown's own task) or a click (its pointerdown is ~100 ms earlier).

/** How long after the member's last key, pointer press or typed character a symbol write counts as that press. */
export const FRESHEN_PRESS_WINDOW_MS = 1000

/** `fromEffect`: the caller's own word; `lastInput` / `now`: ms on one clock (lib/pressClock's: Date.now). */
export function freshenForWrite({ fromEffect = false, lastInput = -Infinity, now = Date.now() } = {}) {
  if (fromEffect === true) return false
  if (!Number.isFinite(lastInput) || !Number.isFinite(now)) return false
  const since = now - lastInput
  return since >= 0 && since <= FRESHEN_PRESS_WINDOW_MS
}
