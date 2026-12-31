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
/** Then, while a read it named is still late, once every this long (ms), so the note goes when the read arrives. */
export const READ_NOTES_LATE_MS = 10_000

export const CODE_WORDS = Object.freeze({
  same: 'This is the program drawn on your chart. Change it here; nothing changes on the chart until you apply.',
  broken: 'This program did not run on your chart. Fix it here, then apply.',
  checking: 'Checking…',
  valid: 'No errors on this chart’s newest bars. Apply runs it on every bar and draws it.',
  applying: 'Running it on every bar of this chart…',
  applied: 'Applied. It is drawn on your chart now. It is not saved until you save it in Chat.',
  // (2026-12-29) the chart ran it and drew nothing: said in place of "drawn", with the chart's reason under it
  appliedNotDrawn: 'Applied, but this chart does not draw it: the reason is below. It is not saved until you save it in Chat.',
  sameNotDrawn: 'This is the program on your chart, but this chart does not draw it: the reason is below. Change it here, then apply.',
  hint: 'Type bar. or bar.ta. to see what a program can read and call. Ctrl+Enter (or ⌘ Enter) applies.',
})
/** (2026-12-29) The chart's own stop of a program, as the note the Code tab and the Chat's card show: "It is not drawn:
 *  it reads the 60-minute timeframe ...". `isNotDrawnNote` knows it again, so the status above it never says "drawn". */
const NOT_DRAWN_LEAD = 'It is not drawn: '
/** (2026-12-30) the engine's sentence for a symbol with no bars says it twice, and in a formula's spelling */
const NO_BARS = /This indicator reads `([^`]+)` \(`sym\([^)]*\)`\), and `[^`]+`'s bars for this timeframe are not in hand/
export function notDrawnNote(sentence) {
  const said = String(sentence || '').replace(/^not drawn:\s*/i, '').trim().replace(/[.\s]+$/, '')
  const none = NO_BARS.exec(said)
  const why = none ? `it reads ${none[1]}, which has no bars on this timeframe here` : said
  return `${NOT_DRAWN_LEAD}${why}.`
}
export const isNotDrawnNote = (note) => typeof note === 'string' && note.startsWith(NOT_DRAWN_LEAD)
/** The Chat card's line for a program this chart did not draw: the card's own line with its first sentence ("It is drawn
 *  on your chart now ...") replaced, and what follows it (what is saved, what Undo does) kept. */
export const CARD_NOT_DRAWN = 'This chart does not draw it: the reason is below.'
export function cardLineNotDrawn(line) {
  const text = String(line || '')
  const end = text.indexOf('. ')
  return end < 0 ? CARD_NOT_DRAWN : `${CARD_NOT_DRAWN} ${text.slice(end + 2)}`
}

/** A file name for the program: the indicator's name, as letters, digits and dashes. */
export function fileNameOf(name) {
  const base = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
  return `${base || 'indicator'}.js`
}
