// app/src/hooks/showCommit.js — THE HANDOFF'S SHOW, RENDERED IN THE TASK THAT DECIDED IT (2026-12-18)
//
// ⭐ The slow-PC rig's traced clicks: a switch decides to show its chart in a device reply's continuation (a promise, a
// timer, a watcher), outside any React event. Its setState there is a DEFAULT-lane update, and React renders it in a
// Scheduler task of its own: a task posted to the back of the page's queue, behind the hidden layers' work, the next frames,
// the other charts' device replies. The member's chart waited for that queue too.
//
// So `commitShown(fn)` runs `fn` (the setState) inside `flushSync`, from a MICROTASK: the chart renders and commits in the
// very task that decided to show it, with nothing queued in between.
//   - Every show of one task goes in ONE flushSync (a group's charts commit together, one render, as React batched them).
//   - Never inside React: a microtask runs only once the JavaScript stack is empty, so never in a render, a layout effect or a
//     commit (flushSync there is refused, with a warning). The test pins it.
//   - Inside a DISCRETE input event (a key, a click) React already renders the update synchronously at the event's end: it
//     is set right there, as before.
//   - Inside the handoff's own run (`inRun`: its effect, its settle timer) it is set right there too, as before: React is
//     already at work on that chart there (an effect), and a group's members shown from it commit in that same pass.
// Nothing here decides WHAT is shown or WHETHER: the caller checks its own generation inside `fn`.
import { flushSync } from 'react-dom'

/** The input events React renders synchronously (its discrete priority): every keyboard event, and these. (The keyboard ones
 *  are told by their class, not named: this module listens to nothing, and key names here would read as listeners to the
 *  key-listener census, TERM-063.) */
const DISCRETE = new Set(['click', 'dblclick', 'auxclick', 'contextmenu', 'mousedown', 'mouseup',
  'pointerdown', 'pointerup', 'touchstart', 'touchend', 'input', 'change', 'submit', 'beforeinput', 'focusin', 'focusout'])

function _inDiscreteEvent() {
  try {
    const e = typeof window !== 'undefined' ? window.event : undefined
    if (!e) return false
    return DISCRETE.has(e.type) || (typeof KeyboardEvent !== 'undefined' && e instanceof KeyboardEvent)
  } catch { return false }
}

const _queue = []
let _runDepth = 0

/** Run `fn` (the handoff's run: its effect body, its settle timer): a show inside it is set at once, as before. */
export function inRun(fn) {
  _runDepth++
  try { return fn() } finally { _runDepth-- }
}

function _flush() {
  const q = _queue.splice(0)
  if (q.length) flushSync(() => { for (const fn of q) fn() })
}

/** Run `fn` (a state update) so React renders it in this task: in one flushSync with every other show of this task, from a
 *  microtask; or at once inside a discrete input event (React renders it synchronously) or the handoff's own run. */
export function commitShown(fn) {
  if (_runDepth > 0 || _inDiscreteEvent()) { fn(); return }
  _queue.push(fn)
  if (_queue.length === 1) queueMicrotask(_flush)
}
