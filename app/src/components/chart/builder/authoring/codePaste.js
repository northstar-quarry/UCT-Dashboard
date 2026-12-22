// ⭐ C (2026-11-25) — the browser's mirror of the code-paste import door (`api/services/code_paste.py`). The SERVER
// decides; this only lets the composer count a pasted indicator against the cap it will really meet. Both detectors
// read the same cases (`tests/fixtures/authoring/code_paste_cases.json`), so they cannot drift apart; the cap is the
// engine's own script limit, held equal to the server's by `tests/test_code_paste_door_client.py`.
// ⭐⭐ (2026-12-22) Two things changed, here and in the server's detector alike:
//   * ONE-LINE CODE WAS READ AS CHAT (a minified indicator is one line). A WHOLE JavaScript indicator is code on any
//     number of lines: its registration, a `compute`, and MIN_CODE_STATEMENTS statements (`wholeProgram`).
//   * A JAVASCRIPT PASTE MAY BE AS LONG AS THE JAVASCRIPT ENGINE RUNS (`JS_PASTE_MAX_CHARS`, the engine's own constant)
//     when the door opens it as written. IMPORT_MAX_CHARS stays the most a Pine paste may be and the most of any paste
//     that is rewritten or changed.
// ⛔ Every pattern is linear in the message, and none uses a lookbehind (the server's file says what was measured).
import { SCRIPT_MAX_SOURCE_CHARS } from '../../engine/jsLane/scriptLimits.js'

export const IMPORT_MAX_CHARS = 24000
/** The most a JavaScript paste opened as written may be: the JavaScript engine's own limit, never a second number. */
export const JS_PASTE_MAX_CHARS = Math.max(SCRIPT_MAX_SOURCE_CHARS, IMPORT_MAX_CHARS)
export const PINE = 'pine'
export const DEEPVUE = 'deepvue'
export const UCT_JS = 'uct-js'

// (a line's start is the blanks of that line only: `^\s*` reads on through every blank line below it)
const PINE_MARK = /^[^\S\n\r\u2028\u2029]*\/\/\s*@version\s*=\s*\d|^[^\S\n\r\u2028\u2029]*(?:indicator|study|strategy)\s*\(/m
const DEEPVUE_MARK = /globalThis\.indicator\s*=|\bcompute\s*\(\s*bar\s*\)|\bbar\.ta\./
// (2026-12-19) Deepvue's registration, which no UCT program carries; a UCT program (`indicator({` with its own `compute`)
// carries Deepvue's other marks, so it is read before them (the server's `code_paste.kind_of`)
const DEEPVUE_OWN = /globalThis\s*\.\s*indicator\s*=/
const UCT_JS_MARK = /^[^\S\n\r\u2028\u2029]*indicator\s*\(\s*\{/m
const UCT_JS_COMPUTE = /\bcompute\s*(?:\(\s*bar\s*\)\s*\{|:\s*(?:function\s*)?(?:\(\s*)?bar\s*(?:\)\s*)?(?:=>|\{))/
// a `compute` member or function, whatever its argument is called
const COMPUTE_PART = /\bcompute\s*[(:]/
const CODE_LINE = /[{}[\]();,]\s*$|[^=!<>]=[^=]|=>|:=/
const MIN_CODE_LINES = 5
export const MIN_CODE_STATEMENTS = 4

function codeShaped(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim())
  if (lines.length < MIN_CODE_LINES) return false
  return lines.filter((l) => CODE_LINE.test(l)).length * 2 >= lines.length
}

/** How many statements the text closes: its `;` and `}` (one pass over the text). */
function statements(text) {
  let n = 0
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i)
    if (c === 59 || c === 125) n += 1
  }
  return n
}

/** 'deepvue' | 'uct-js' for a WHOLE JavaScript indicator on fewer than five lines, else null. */
function wholeProgram(text) {
  if (statements(text) < MIN_CODE_STATEMENTS || !COMPUTE_PART.test(text)) return null
  if (DEEPVUE_OWN.test(text)) return DEEPVUE
  if (UCT_JS_MARK.test(text) && UCT_JS_COMPUTE.test(text)) return UCT_JS
  return null
}

/** The most a paste of this kind may be: the JavaScript engine's limit for JavaScript, IMPORT_MAX_CHARS for Pine. */
export function pasteMaxChars(kind) {
  return kind === DEEPVUE || kind === UCT_JS ? JS_PASTE_MAX_CHARS : IMPORT_MAX_CHARS
}

/** 'deepvue' | 'uct-js' | 'pine' when the message IS pasted code of that platform, else null (chat). */
export function codeKindOf(message) {
  if (typeof message !== 'string') return null
  if (!codeShaped(message)) return wholeProgram(message)
  if (DEEPVUE_OWN.test(message)) return DEEPVUE
  if (UCT_JS_MARK.test(message) && UCT_JS_COMPUTE.test(message)) return UCT_JS
  if (DEEPVUE_MARK.test(message)) return DEEPVUE
  if (PINE_MARK.test(message)) return PINE
  return null
}
