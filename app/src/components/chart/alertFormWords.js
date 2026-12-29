// app/src/components/chart/alertFormWords.js
//
// ⭐⭐ (2026-12-21) WHAT THE INDICATOR ALERT FORM SAYS ABOUT ITSELF, and the timeframe it starts on. Apart from the form
// so each sentence is tested as a sentence.
//
// ⛔ `ALERTS_RUN_LINE` STATES WHAT THE SERVER DOES AND NOTHING MORE. Read 2026-12-21:
//   • `api/main.py` starts `indicator_alert_evaluator.start_evaluator(interval_sec=60)` at boot: one server thread that
//     lists every active alert each minute and judges it from the server's own bar store. No browser is involved, so
//     an alert is checked with the page closed.
//   • a triggered alert goes through `watchlist_alert_service.deliver_alert_payload`, whose in-app write (the bell,
//     "Notifications") is the one leg that is never optional. Email and push depend on the member's own settings, so
//     they are NOT promised here.
// If either changes, this sentence changes with it.

/** One plain sentence: where and how often an alert is checked, and where a triggered one shows. */
export const ALERTS_RUN_LINE = 'Alerts are checked on UCT’s servers about once a minute, so they keep working with this page closed. '
  + 'A triggered alert shows in Notifications.'

/** A setting's name as the form writes it: "period" is "Period", "ma_type" is "MA type". */
export function inputWord(key) {
  const words = String(key || '').replace(/_/g, ' ').replace(/\bma\b/g, 'MA')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The timeframe the form starts on: the chart's own when alerts can be checked on it, else Daily (as it always was). */
export function startingAlertTf(chartTf, isNative) {
  return typeof chartTf === 'string' && isNative(chartTf) ? chartTf : 'D'
}

/** Said under the timeframe when the chart's own could not be used, or null. */
export function chartTfNote(chartTf, isNative, labelOf) {
  if (typeof chartTf !== 'string' || !chartTf || isNative(chartTf)) return null
  return `This chart is on ${labelOf(chartTf)}, which alerts cannot be checked on, so this starts on Daily. Pick the timeframe to check.`
}

/**
 * The confirmation after an alert is set: what, on which symbol, on which timeframe.
 * @param {{name: string, condition: string, threshold?: number|null, sym: string, tf: string}} what
 */
export function alertSetLine({ name, condition, threshold = null, sym, tf }) {
  const level = threshold !== null && threshold !== undefined && Number.isFinite(Number(threshold)) ? ` ${Number(threshold)}` : ''
  const rule = [String(name || '').trim(), String(condition || '').trim()].filter(Boolean).join(' ')
  return `Alert set: ${rule}${level} on ${sym}, ${tf} bars.`
}

/**
 * (2026-12-29) What the form calls one of an indicator's settings: the name the catalog serves for it
 * (`input_labels`, a member's own indicator: the settings panel's "Length"), else its key, as every builtin has it.
 * @param {{input_labels?: Record<string, string>}|null|undefined} plotEntry  the served plot
 * @param {string} key
 */
export function settingName(plotEntry, key) {
  const said = plotEntry && plotEntry.input_labels ? plotEntry.input_labels[key] : null
  return typeof said === 'string' && said.trim() ? said.trim() : key
}
