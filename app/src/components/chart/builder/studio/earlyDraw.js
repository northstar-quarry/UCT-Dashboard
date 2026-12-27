// app/src/components/chart/builder/studio/earlyDraw.js
//
// (2026-12-25, speed census) CHART FIRST. The door says the JavaScript program a turn will answer with as soon as it is
// final (`door_turn_events.program_ready`: after its self-check and any repair, before its words are checked, about a
// fifth of a first build). The dock draws it then, as a PROVISIONAL preview: the same preview the turn's answer draws
// (`IndicatorStudio`'s stand-in), never added to the chart and never saved. When the turn ends, the provisional drawing
// always goes and the answer is taken exactly as before: the same program is then drawn from the answer; another
// program, an error, a Stop or a closed dock leave only what the answer (if any) draws.
//
// ⛔ ONLY WHERE THE ANSWER WOULD DRAW IT THE SAME WAY: a turn with nothing built (no formula on the bench, no working
// script), no picture (the door may still rewrite a picture's build) and not "make this a separate indicator". Anywhere
// else the turn waits for its answer as it always did.
import { turnStreamEnabled } from '../authoring/converseClient'

/** Does this turn draw the program early when the door says it (see above)? */
export function drawsEarly({ before, script = null, picture = null, asNew = false, chartOf = null, env } = {}) {
  return !!(turnStreamEnabled(env) && typeof chartOf === 'function' && before && !before.working && !script && !picture && !asNew)
}

/** The provisional preview's definition for a `program_ready` script, run on this chart first (the sandbox's own check,
 *  as the answer's is): null when it does not run here, so nothing is drawn that the answer would not draw. */
export async function earlyDefinition(script, chart) {
  if (!script || typeof script.source !== 'string' || !script.source.trim()) return null
  const { checkJs, definitionFromScript } = await import('../authoring/jsScriptAnswer')
  const check = await checkJs(script.source, chart)
  if (!check || !check.ok) return null
  return definitionFromScript({ source: script.source, data: script.data, name: script.name, reply: '' }, check.meta)
}
