// app/src/components/chart/builder/studio/rangeExamples.js
//
// THE RANGE, ON THE START SCREEN (member-experience audit 2026-12-21, item 18). The goal tiles and the three ideas
// are all "mark the day something happens". Nothing on the first screen said it can also draw lines and zones, put
// a table in a corner, set an alert, take a script the member already has, or rebuild from a picture; the last two
// sat behind "More ways". One row per kind of thing, each one tap from started:
//
//   `ask`     the words sent to the UCT Agent exactly as written (a sentence a trader would say: no indicator
//             names, like every idea in `goals.js`);
//   `action`  a door this screen opens instead: `paste` puts the cursor in the box for a script, `picture` opens
//             the picture picker.
//
// One of each kind, in the order the eye meets them. `kind` is the short label a member reads first.
export const RANGE_EXAMPLES = Object.freeze([
  { id: 'line', kind: 'Lines', ask: 'Draw the 50-day and 200-day averages as two lines, each with its name on it' },
  { id: 'marker', kind: 'Markers', ask: 'Put an arrow under each day that makes a new 20-day high' },
  { id: 'zone', kind: 'A zone', ask: 'Shade the space between the 10-day and 21-day averages, green while the 10-day is on top and red while it is below' },
  { id: 'table', kind: 'A table', ask: 'Show a small table in the top right corner with today’s volume, its 50-day average, and how far price is from its 50-day average in percent' },
  { id: 'alert', kind: 'An alert', ask: 'Mark each day volume is more than twice its 50-day average, and alert me when it happens' },
  { id: 'script', kind: 'A script you have', action: 'paste', line: 'Paste it into the box and send it. It opens here, in this conversation.' },
  { id: 'picture', kind: 'A picture', action: 'picture', line: 'Attach a screenshot of an indicator and it is rebuilt from what the picture shows.' },
])

/** Said in the box (its placeholder) once the member chose to paste a script. */
export const PASTE_SCRIPT_HINT = 'Paste your script here, then press Send'
/** The row's label. */
export const RANGE_LABEL = 'It can also make'
