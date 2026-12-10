// (2026-12-09, plan D1) the dock's words for the door's real turn progress (kept out of IndicatorStudio.jsx so that
// file exports components only: react-refresh/only-export-components)

/** (plan D1) The step the door's stage stands for: reading -> 0, matching -> 1, writing/improving -> 2, checking -> 3. */
export function stepOfStage(stage) {
  const s = stage && stage.stage
  return s === 'checking' ? 3 : s === 'writing' || s === 'improving' ? 2 : s === 'matching' ? 1 : 0
}

const LANE_WORDS = { js: 'a JavaScript indicator', pine: 'a Pine script', formula: 'the formula' }

/** (plan D1) One plain line under the steps: what is being written and how far along, or that a check is being
 *  answered. Never a seconds counter. */
export function stageNote(stage) {
  if (!stage) return ''
  const what = LANE_WORDS[stage.lane] || 'it'
  const size = typeof stage.written === 'number' && stage.written > 0
    ? ` · ${stage.written >= 1000 ? `${(stage.written / 1000).toFixed(1)}k` : stage.written} characters so far` : ''
  if (stage.stage === 'improving') return `Improving ${what} after a check${size}`
  if (stage.stage === 'writing') return `Writing ${what}${size}`
  if (stage.stage === 'checking') return 'Running it on your chart’s bars'
  return ''
}
