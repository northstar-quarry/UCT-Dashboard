// app/src/components/chart/builder/studio/starterScript.js
//
// ─── A JAVASCRIPT INDICATOR STARTED BY HAND (2026-12-28) ────────────────────────────────────────────
//
// THE GAP. The Code tab opened only on a program the UCT Agent had already written, or on a saved one. A builder who
// wanted to write the program themselves had nowhere to begin: no door led to an empty editor.
//
// WHAT THIS IS. The program "Write the code myself" opens the Code tab on. It runs as it stands (the sandbox checks it
// before it is shown, like any hand edit), draws one line on the price chart, and shows the three parts a program has:
// a setting, an output, and `compute`. Every line of it is the member's to change.
//
// ⛔ It must RUN: `starterScript.test.js` puts it through the real sandbox. A starter that fails its own check would
// open the door on an error.

export const STARTER_SCRIPT = `indicator({
  name: 'My indicator',
  pane: 'price',
  inputs: {
    length: { type: 'int', default: 20, min: 1, max: 500, label: 'Length' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    average: { type: 'line', label: 'Average', color: '#2962ff' },
  },
  compute(bar) {
    // runs once for every bar on the chart; return one value for each output
    return { average: bar.ta.sma('close', bar.input.length) }
  },
})`

/** The member's side of the transcript for a program started by hand, and what is said back. */
export const START_CODE_MEMBER_LINE = 'I am writing the code myself.'
// (it never promises a change by asking: that is not open on every account, and the dock says so itself where it is not)
export const START_CODE_SAID = 'Here is a starting program, drawn on your chart. Change it in the Code tab.'
/** The door's words, in the dock's start card and in the Create indicator window. */
export const START_CODE_LABEL = 'Write the code myself (JavaScript)'
/** Said when there is already an indicator in this conversation: one whose code can be opened, and one whose cannot. */
export const START_CODE_KEPT = 'This is the indicator you left here, opened on its code. Discard it to start from a new program.'
export const START_CODE_TAKEN = 'There is already an indicator in this conversation. Finish or discard it, then start from code.'
