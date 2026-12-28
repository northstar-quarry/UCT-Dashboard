// app/src/pages/charts/freshenPress.js
//
// (2026-12-28, the two reviews of #6671) MAY A SYMBOL WRITE FRESHEN A HIDDEN LAYER? ONLY WHEN ITS CALLER SAYS IT IS A PRESS.
// The press's freshener (hooks/handoffGroups decideGroupShow `freshen`; components/chart/useDoubleBuffer) renders a hidden
// chart synchronously with flushSync. React does not flush inside a render or a commit: a write made from an EFFECT would
// run the hidden re-render's callback, see no report, be refused, count a lost freshen and stop every freshen on the page
// for 20 s.
// ⚰️ The first rule was a clock (a key, a pointer press or a typed character within 1 s). An effect that wrote within that
// second after a press (a widget whose effect publishes the selection its own click just changed) still freshened.
// The rule now: the write carries `{ byPress: <kind> }`, handed down by the press's own handler through whatever it
// calls (the list's `setSym` / `publish`, WorkspaceContext; the chart's ticker box; the remote-focus button). A writer
// that says nothing cannot freshen, whatever name it reaches setGroupSym by and whenever it runs: no caller has to
// remember to say it is NOT a press. Every source line that says `byPress` is listed, and proved to sit in a callback, by
// pages/charts/setGroupSym.callers.test.js.
// The kind is also what the freshen is counted under (`window.__uctDoubleBuffer.freshenBy`).

/** The presses that may freshen: a row click, an arrow key over a list, a ticker typed or picked on the chart, a button. */
export const PRESS_KINDS = Object.freeze(['click', 'arrow', 'typed', 'button'])

/** The press a symbol write says it is (`opts.byPress`, one of PRESS_KINDS), or null: it says nothing, says something
 *  else, or says it is made from an effect (`fromEffect: true` wins: the deep link, the alert link). */
export function pressKindOf(opts) {
  if (!opts || typeof opts !== 'object' || opts.fromEffect === true) return null
  return PRESS_KINDS.includes(opts.byPress) ? opts.byPress : null
}
