// app/src/components/chart/engine/jsLane/scriptStops.js
//
// ⭐⭐ (2026-12-12, lane V) A JAVASCRIPT INDICATOR THAT FAILED SAYS WHY, AND WHAT TO DO. Its refusal sits on its columns'
// error record, which no surface reads, and an answer with no column read as a run still going: the chart said "UCT is
// running this script on this chart; it is drawn when that finishes" for ever over an empty pane, whatever had gone wrong.
// The sentences are this file's; the facts in them (the error, its line, the read) are the run's own.
import { columnErrors } from '../astColumns.js'
import { scriptColumnKeysOf } from './scriptDrawings.js'

const ASK = 'Open it in Create Indicator and ask for a fix'
// ⭐ (2026-12-29) A READ OF A TIMEFRAME THIS CHART'S BARS CANNOT BE MADE INTO, in a member's words. The run's message ends
// on the engine's own clause (`interpret.js::intradayHtfRefusal`, the one decision); each is read here by its fixed
// words and said as a table's column says it (the server's `alert_user_series.script_lower_timeframe_why`).
// ⛔ scriptStops.test.js feeds these the engine's OWN clauses: a reworded clause turns that test red, never this silent.
const SHORTER = 'shorter bars cannot be made out of longer ones'
const reads = (code) => `it reads the ${code}-minute timeframe (\`bar.tf('${code}', ...)\`)`
const TIMEFRAME_CLAUSES = Object.freeze([
  [/'(\d+)' minutes is read from an intraday chart's own bars only/,
    (m) => `${reads(m[1])}, and this chart's bars are a day or longer: ${SHORTER}. It draws on a chart below ${m[1]} minutes`],
  [/'(\d+)' minutes is not above this '(\d+)' minute chart/,
    (m) => (Number(m[1]) < Number(m[2])
      ? `${reads(m[1])}, and this chart's bars are ${m[2]} minutes: ${SHORTER}. It draws on a chart below ${m[1]} minutes` : null)],
  [/'(\d+)' minutes is not a whole number of this chart's '(\d+)' minute bars/,
    (m) => `${reads(m[1])}, and this chart's ${m[2]}-minute bars do not fit into it evenly. It draws on a chart whose minutes divide ${m[1]}`],
])
/** The member's sentence for a timeframe refusal's message, or the message itself where no clause is known. */
export function timeframeStopWords(message) {
  for (const [re, say] of TIMEFRAME_CLAUSES) {
    const m = re.exec(String(message || ''))
    const said = m ? say(m) : null
    if (said) return said
  }
  return message
}
const SAID = Object.freeze({
  'script:deadline': () => 'it was stopped because it ran too long on this computer. Reload the page to try again; if it keeps '
    + 'stopping, open it in Create Indicator and ask for a faster version',
  'script:work-limit': () => 'it was stopped because it does too much work for this many bars, usually a loop that never ends or '
    + `one that walks the whole history on every bar. ${ASK}`,
  'script:memory': () => 'it was stopped because it used more memory than an indicator may. Open it in Create Indicator and ask '
    + 'for a version that keeps less history',
  'script:syntax': (m) => `its code has a mistake and cannot run (${m}). ${ASK}`,
  'script:runtime': (m) => `its code stopped with an error (${m}). ${ASK}`,
  'script:output-missing': (m) => `${m}. ${ASK}`,
  'interpret:timeframe': (m) => timeframeStopWords(m),
  'script:sandbox-unavailable': () => 'UCT could not start the part that runs JavaScript indicators. Reload the page to try again',
})
const clean = (m) => String(m || 'no reason was given').trim().replace(/[.\s]+$/, '')

/** `{guard, sentence}` for a script document that drew none of its columns because it was refused, or null (it drew, it
 *  draws nothing but levels and drawings, or it is still running). */
export function scriptRunStopOf(def, cols) {
  if (!def || !def.compute || def.compute.kind !== 'script' || !cols) return null
  const errors = columnErrors(cols)
  const keys = scriptColumnKeysOf(def)
  if (keys.some((k) => cols[k] && typeof cols[k].length === 'number')) return null
  // (a program of levels and drawings holds no column: its stop is said on its levels, `scriptColumns.js::errorColumns`)
  const first = (keys.length ? keys.map((k) => errors[k]) : Object.values(errors)).find((e) => e && e.guard)
  if (!first) return null
  const say = SAID[first.guard]
  return { guard: first.guard, sentence: `not drawn: ${say ? say(clean(first.message)) : clean(first.message)}` }
}
