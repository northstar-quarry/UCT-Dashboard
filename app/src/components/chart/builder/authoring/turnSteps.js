// app/src/components/chart/builder/authoring/turnSteps.js
//
// ⭐⭐ (2026-12-06, coordinator ruling (a) on Deepvue h2h idea 3, "a versioned card per conversational turn")
// EACH TURN THAT CHANGED THE INDICATOR IS A CARD IN THE TRANSCRIPT WITH ITS OWN "GO BACK TO THIS". Stored NOWHERE: the
// 2026-11-17 rule stands (`restoreVersion.js` rule 1: nothing is saved until the member saves). The steps already
// exist in the draft; this names, for one transcript entry, the step it stands for:
//   * a FORMULA turn (`created` / `patched`, carrying the revision it made): the snapshot on `state.history` whose
//     revision is that one is the indicator as that turn left it (`undoTo` takes it back exactly). The turn that made
//     the current revision is the current one: no button.
//   * a SCRIPT turn (Pine `script`, JavaScript `script-js`, or a saved script `opened`): the entry is said again as the
//     newest one, so it is the working script from now on, as "undo" about a script does (`workingScript.
//     scriptUndoEntry`, whose `backOf` chain it keeps). The working script itself: no button.

import { currentScriptOf, scriptOfEntry } from './workingScript'

export const GO_BACK_TO_THIS = 'Go back to this'
export const WENT_BACK_TO_THIS_LINE = 'Went back to this version of the script.'

const FORMULA_KINDS = Object.freeze(['created', 'patched'])

/**
 * What "Go back to this" on transcript entry `index` does, or null (no button):
 *   `{ kind: 'formula', historyIndex }` — `goBackToTurn(state, historyIndex)`;
 *   `{ kind: 'script', entry }` — append `entry` to the transcript.
 */
export function turnStepAction(transcript, index, state) {
  const list = Array.isArray(transcript) ? transcript : []
  const e = list[index]
  if (!e || e.role !== 'uct') return null
  if (FORMULA_KINDS.includes(e.kind) && Number.isInteger(e.revision)) {
    const history = (state && state.history) || []
    if (state && e.revision === state.revision) return null
    const at = history.findIndex((snap) => snap && snap.revision === e.revision && snap.working)
    return at < 0 ? null : { kind: 'formula', historyIndex: at }
  }
  const s = scriptOfEntry(e)
  if (!s) return null
  const now = currentScriptOf(list)
  if (now && now.lane === s.lane && now.source === s.source) return null
  const { id, offer, ...rest } = e        // eslint-disable-line no-unused-vars -- a new entry: the caller numbers it
  const entry = e.kind === 'opened'
    ? { role: 'uct', kind: 'opened', carried: e.carried, wentBack: true, backOf: index, lines: [WENT_BACK_TO_THIS_LINE] }
    : { ...rest, said: WENT_BACK_TO_THIS_LINE, wentBack: true, backOf: index }
  return { kind: 'script', entry }
}
