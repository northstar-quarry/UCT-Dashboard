// app/src/components/chart/builder/studio/scriptCodeWords.js
//
// What the Code tab of a JavaScript indicator says (`ScriptCodeView.jsx`), and its two constants: apart from the
// component so a test reads the same words the member does.

/** How long after the last keystroke the sandbox looks at the text. A run is real work on the page's own thread, so it
 *  waits for a pause, never a keystroke. */
export const JS_CHECK_MS = 400

/** (2026-12-28) How often, and how many times, the Code tab asks what the chart could not hand the program it draws
 *  while a read is still on its way (`ScriptCodeView`, `inspect/jsInspection.js::readNotesOf`): about 12 seconds. */
export const READ_NOTES_MS = 800
export const READ_NOTES_TRIES = 15

export const CODE_WORDS = Object.freeze({
  same: 'This is the program drawn on your chart. Change it here; nothing changes on the chart until you apply.',
  broken: 'This program did not run on your chart. Fix it here, then apply.',
  checking: 'Checking…',
  valid: 'No errors on this chart’s newest bars. Apply runs it on every bar and draws it.',
  applying: 'Running it on every bar of this chart…',
  applied: 'Applied. It is drawn on your chart now. It is not saved until you save it in Chat.',
  hint: 'Type bar. or bar.ta. to see what a program can read and call. Ctrl+Enter (or ⌘ Enter) applies.',
})
/** A file name for the program: the indicator's name, as letters, digits and dashes. */
export function fileNameOf(name) {
  const base = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
  return `${base || 'indicator'}.js`
}
