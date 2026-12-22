// app/src/components/chart/alertStillWatching.js
//
// AN ALERT WHOSE INDICATOR WAS TAKEN OFF THE CHART IS STILL RUNNING, AND IS SAID THAT WAY
// (member-experience audit 2026-12-21, item 17).
//
// An indicator alert is checked on the server from the settings it recorded when it was set. Taking the indicator off
// the chart does not stop it (`instance_missing` on the served row). Both alert lists said so in the red they keep for
// an alert that can NEVER fire, and one of them said only that the indicator "was removed": a working alert read as a
// broken one. One sentence for both lists, leading with what is true of the alert; each list styles it as plain text.

/**
 * What the row says under an alert whose chart indicator is gone.
 * @param {string} [label]  what the alert watches, as the row already names it ("RSI(7)"); omitted where the row's own
 *                          first line has just said it
 */
export function stillWatchingWords(label = '') {
  const what = typeof label === 'string' ? label.trim() : ''
  return `Still watching${what ? ` ${what}` : ''}. The indicator it was set from was removed from the chart, and the alert runs without it.`
}
