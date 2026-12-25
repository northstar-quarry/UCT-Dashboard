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

// ── ⭐⭐ (2026-12-22) A SCRIPT WRITTEN FOR ANOTHER CHARTING PLATFORM IS CODE (the server's `code_paste.FOREIGN`) ──────────
// thinkorswim, TradeStation, AmiBroker, MetaTrader, NinjaTrader, ProRealTime. Read only in a message the three kinds
// above call chat, where TWO OR MORE independent signatures of one language stand in a message shaped like code. The
// table is the server's, pattern for pattern; both read the shared cases. A writer always rewrites such a paste, so its
// cap is IMPORT_MAX_CHARS. ⛔ No lookbehind; a line's blanks are B, never `\s`; an open scan is line-anchored or bounded.
export const FOREIGN = 'foreign'
const MIN_FOREIGN_LINES = 3
const MIN_FOREIGN_SIGNATURES = 2
const B = '[^\\S\\n\\r\\u2028\\u2029]'
const rx = (source, flags) => new RegExp(source, flags)
const FOREIGN_LANGUAGES = [
  ['thinkscript', [
    rx(`^${B}*input${B}+\\w+${B}*=[^;\\n]*;`, 'im'),
    rx(`^${B}*(?:def|rec)${B}+\\w+${B}*(?:=[^;\\n]*)?;`, 'im'),
    rx(`^${B}*plot${B}+\\w+${B}*=`, 'im'),
    rx(`^${B}*declare${B}+\\w+${B}*;`, 'im'),
    /\b(?:AddLabel|AddCloud|AddChartBubble|AddVerticalLine|AssignPriceColor|AssignValueColor|SetPaintingStrategy|SetDefaultColor|SetLineWeight)\s*\(/i,
  ]],
  ['easylanguage', [
    rx(`^${B}*inputs?${B}*:${B}*\\w+${B}*\\(`, 'im'),
    rx(`^${B}*(?:vars?|variables?)${B}*:${B}*(?:intrabarpersist${B}+)?\\w+${B}*\\(`, 'im'),
    /\bplot[1-9]\d?\s*\(/i,
    rx(`\\bthen\\s+begin\\b|^${B}*end${B}*;`, 'im'),
    rx(`\\bnext${B}+bar${B}+at\\b[^;\\n]{0,80}\\b(?:market|stop|limit)\\b`, 'i'),
  ]],
  ['afl', [
    /\b(?:Param|ParamColor|ParamToggle|ParamStyle|ParamList|ParamStr|ParamField|Optimize)\s*\(\s*"/,
    rx(`^${B}*[Pp]lot(?:Shapes|OHLC|Grid|Text)?${B}*\\([^\\n]*\\b(?:style|color|shape)[A-Z]`, 'm'),
    /\b(?:HHV|LLV|IIf|ValueWhen|BarsSince|ExRem|ExRemSpan|AddColumn|AddTextColumn|SetChartOptions|SetPositionSize|SetTradeDelays|SetOption|ApplyStop|_SECTION_BEGIN|WriteIf|SetBarsRequired)\s*\(/,
    rx(`^${B}*(?:Buy|Sell|Short|Cover|Filter|BUY|SELL|SHORT|COVER|FILTER)${B}*=[^=]`, 'm'),
  ]],
  ['mql', [
    rx(`^${B}*#property${B}+(?:indicator_\\w+|strict\\b|copyright\\b|link\\b|version\\b|description\\b)`, 'm'),
    rx(`\\b(?:int|void|double)${B}+(?:OnCalculate|OnInit|OnDeinit|OnTick|OnStart|start|init|deinit)${B}*\\(`, ''),
    /\b(?:SetIndexBuffer|SetIndexStyle|SetIndexLabel|IndicatorBuffers|IndicatorShortName|IndicatorSetString|IndicatorSetInteger|PlotIndexSetInteger|CopyBuffer|ArraySetAsSeries|iMA|iRSI|iATR|iCustom|iMACD|iBands|iStochastic|iCCI|iADX|OrderSend)\s*\(/,
    rx(`^${B}*(?:extern|input|sinput)${B}+(?:int|double|bool|string|color|datetime|ENUM_\\w+)${B}+\\w+${B}*[=;]`, 'm'),
  ]],
  ['ninjascript', [
    rx(`\\bprotected${B}+override${B}+void${B}+(?:OnBarUpdate|OnStateChange|Initialize|OnMarketData|OnRender|OnExecutionUpdate|OnOrderUpdate)${B}*\\(`, ''),
    rx(`\\bclass${B}+\\w+${B}*:${B}*(?:Indicator|Strategy)\\b`, ''),
    rx(`\\busing${B}+NinjaTrader\\b|\\bnamespace${B}+NinjaTrader\\b`, ''),
    rx(`\\bAddPlot${B}*\\(|\\bState${B}*==${B}*State\\.\\w|\\[NinjaScriptProperty\\]|\\bBarsRequiredToPlot\\b|\\bValues${B}*\\[`, ''),
  ]],
  ['probuilder', [
    rx(`^${B}*return\\b[^\\n]*\\bas${B}*"`, 'im'),
    rx(`\\b(?:average|exponentialaverage|weightedaverage|wilderaverage|rsi|averagetruerange|summation|highest|lowest|std|momentum)${B}*\\[[^\\]\\n]{1,40}\\]${B}*\\(`, 'i'),
    rx(`^${B}*(?:endif|wend)\\b|^${B}*once${B}+\\w+${B}*=|\\bdefparam${B}+\\w+${B}*=`, 'im'),
    rx(`\\bdraw(?:arrowup|arrowdown|arrow|text|segment|hline|vline|onlastbaronly|candle|rectangle|line|ellipse)${B}*\\(|\\bcolou?red${B}*\\(`, 'i'),
  ]],
]
// a line that is only a comment counts neither for nor against the shape of code
const FOREIGN_COMMENT = rx(`^${B}*(?://|#(?!property|include|region|endregion|define)|/\\*|\\{[^}\\n]*\\}${B}*$|rem\\b)`, 'i')
// a line that reads as code where CODE_LINE does not: a block word alone, a line ending on then / do / begin, RETURN x AS "name"
const FOREIGN_CODE_LINE = rx(`^${B}*(?:endif|else|begin|end|next|wend)${B}*;?${B}*$|\\b(?:then|do|begin)${B}*$|^${B}*return\\b[^\\n]*\\bas${B}*"`, 'i')

function foreignShaped(text) {
  const lines = text.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/).filter((l) => l.trim() && !FOREIGN_COMMENT.test(l))
  if (lines.length < MIN_FOREIGN_LINES) return false
  return lines.filter((l) => CODE_LINE.test(l) || FOREIGN_CODE_LINE.test(l)).length * 2 >= lines.length
}

function ownKindOf(message) {
  if (typeof message !== 'string') return null
  if (!codeShaped(message)) return wholeProgram(message)
  if (DEEPVUE_OWN.test(message)) return DEEPVUE
  if (UCT_JS_MARK.test(message) && UCT_JS_COMPUTE.test(message)) return UCT_JS
  if (DEEPVUE_MARK.test(message)) return DEEPVUE
  if (PINE_MARK.test(message)) return PINE
  return null
}

/** The other platform's language this message is a script of ('thinkscript' | 'easylanguage' | 'afl' | 'mql' |
 *  'ninjascript' | 'probuilder'), else null. Never a message read as Pine or JavaScript. */
export function foreignLanguageOf(message) {
  if (typeof message !== 'string' || !foreignShaped(message)) return null
  if (ownKindOf(message) !== null) return null
  let best = null
  let most = MIN_FOREIGN_SIGNATURES - 1
  for (const [language, signatures] of FOREIGN_LANGUAGES) {
    const found = signatures.filter((s) => s.test(message)).length
    if (found > most) { best = language; most = found }
  }
  return best
}

/** 'deepvue' | 'uct-js' | 'pine' when the message IS pasted code of that platform, 'foreign' when it is a script
 *  written for another charting platform, else null (chat). */
export function codeKindOf(message) {
  return foreignLanguageOf(message) !== null ? FOREIGN : ownKindOf(message)
}
