// app/src/components/chart/builder/authoring/readableName.js
//
// ─── WHEN THE DOCK KEEPS THE ASSISTANT'S NAME FOR A NEW INDICATOR ────────────
//
// Measured on production 2026-11-15 over fourteen built indicators: the assistant named each
// well ("Distribution Day Count", "ATR Extension", "Tight Weekly Closes") and the dock showed
// "SUM 25 (1 when Close at or below 0.998 times previous Close and Volume above pr…", because a
// `create` always took the name DERIVED from the formula (`derivedName.js`).
//
// That rule exists for a measured reason and it STAYS for the case it was written for: a
// model-given "EMA 20" stayed "EMA 20" after "make it 50". A short derived name follows the
// maths and is kept. Only when the derived name is not something a person can read (it is long,
// or it reads like a formula) is the assistant's name kept instead, and only when that name IS
// a name: short words, no formula, no sentence.
//
// This is the dock's use of the `keepCreateName` seam in `authoringSession.modelTurn`, the one
// UCT Agent has used since the owner's ruling of 2026-11-04 ("created indicators get human
// names"). A kept name is a CUSTOM name: it is the member's to rename, and a later maths edit
// does not rewrite it. ⚠️ So a kept name that states a number ("50-Day Volume Ratio") can go
// stale after "make it 30"; at most two number words are allowed, the same bound the Agent uses.

/** A derived name longer than this is not kept as the indicator's name. */
export const DERIVED_READABLE_MAX = 28

const FORMULA = /[<>=+*^[\]·−×÷≥≤≠…(]|&&|\|\|/
// ⚠️ WIDER THAN THE AGENT'S RULE IN THREE PLACES, each measured on the assistant's own names
// (house set, 2026-11-16): a slash ("Previous Week High/Low", "EMA 10/21 Trend"), a percent
// sign ("Average Daily Range %"), and a bracketed number ("Up/Down Volume Ratio (50)").
// A bracket holding anything else is a call ("sum(close, 5)") and is still refused.
const BRACKETED_NUMBER = /\(\d{1,4}\)/g
// ⭐⭐ (2026-12-11, dev set A: "RS line (vs SPY)", "Extension (ATRs)", "Day-of-Week Stats (2 Years)") A BRACKETED
// QUALIFIER IS PART OF A NAME. A bracket that follows a space and holds a few plain words or numbers says what the
// line is measured in or against; a call is a word directly followed by its bracket, or holds a comma or an operator
// ("sum(close, 5)"), and is still refused.
const BRACKETED_QUALIFIER = /\s\((?:vs\.? |in )?[A-Za-z0-9%&$/.' -]{1,20}\)/g
// ⛔ …but a bracket holding nothing except a bar field ("Ratio (close)") is an argument written with a space: refused.
const BRACKETED_FIELD = /\((?:open|high|low|close|volume|hl2|hlc3|ohlc4|hlcc4)\)/i
const unqualified = (n) => BRACKETED_FIELD.test(n) ? n : n.replace(BRACKETED_QUALIFIER, ' ').replace(BRACKETED_NUMBER, '')
const NOT_A_NAME = /[<>=+*^\\[\]{}()·−×÷$#@|;:!?"“”]|&&|\bhttps?\b|\b(?:when|where|if|that|which|above|below|crosses?|greater|less|than|times|minus|plus|divided)\b/i

/** Can a person read this derived name as a name? ("EMA 20" yes; a formula or a long one, no.) */
// ⭐ 2026-11-17 — ARITHMETIC SPELLED IN WORDS IS STILL A FORMULA. Measured on production over
// multi-turn conversations: "relative strength line versus SPY" was named "Relative Strength vs
// SPY" by the assistant and shown as "Close divided by SPY Close", because that derived name is
// short and carries no symbol; MACD's main line read "EMA 12 minus EMA 26". The derived name
// spells its operators as words, so the four arithmetic ones are read as what they are.
// ⛔ COMPARISONS ARE LEFT READABLE ON PURPOSE: "Close above SMA 50" is a sentence a member
// checks their request against, and it follows the maths after "make it 100", which a kept
// name would not.
const ARITHMETIC_WORDS = /\b(?:divided by|times|minus|plus)\b/i

// ⭐⭐ (2026-12-11, dev set A: a last-bar label marker read "Islast" in the legend) AN ENGINE FLAG READ AS A WORD IS
// NOT A NAME. A series the engine has no words for is named by its identifier, capitalised ("Islast", "Isfirst",
// "Dayofweek"): short and formula-free, but no member would call a line that.
const ENGINE_IDENTIFIER = /\b(?:Is(?:last|first|new|confirmed|realtime|history|lastconfirmedhistory)|Dayof(?:week|month|year)|Bar_index|Last_bar_index|Timenow)\b/

export function derivedIsReadable(name) {
  const n = typeof name === 'string' ? name.trim() : ''
  return !!n && n.length <= DERIVED_READABLE_MAX && !FORMULA.test(n) && !ARITHMETIC_WORDS.test(n)
    && !ENGINE_IDENTIFIER.test(n)
}

/** `raw` as a name, or null when it is not one: 3 to 40 characters, at most six words, no
 *  formula, no sentence words, at most two words carrying a number. */
export function humanName(raw) {
  const n = String(raw || '').replace(/\s+/g, ' ').trim().replace(/[.]+$/, '')
  if (n.length < 3 || n.length > 40 || NOT_A_NAME.test(unqualified(n))) return null
  const words = n.split(' ')
  if (words.length > 6 || !/[A-Za-z]{2}/.test(n) || words.filter((w) => /\d/.test(w)).length > 2) return null
  return n
}

/** ⭐⭐ (2026-12-31, alerts-004) The longest name kept in the plain-words path, and its most words. */
export const WORDS_NAME_MAX = 56
const WORDS_NAME_WORDS = 10
/** A request ("Show me ...", "Mark when ...") or a clause is not a name, however short. */
const ASKS = /^(?:show|mark|plot|draw|add|make|build|put|create|display|highlight|alert|tell|give)\b|\b(?:when|where|if|that|which|whenever)\b/i

/** `raw` as a name in plain words, or null: no formula syntax, no request, at most WORDS_NAME_MAX characters, three numbers. */
export function wordsName(raw) {
  const n = String(raw || '').replace(/\s+/g, ' ').trim().replace(/[.]+$/, '')
  if (n.length < 3 || n.length > WORDS_NAME_MAX || !/^[A-Z0-9%$]/.test(n) || !/[A-Za-z]{2}/.test(n)) return null
  const words = n.split(' ')
  if (LABEL_FORMULA.test(unqualified(n)) || ARITHMETIC_WORDS.test(n) || BRACKETED_FIELD.test(n) || ASKS.test(n)) return null
  return words.length <= WORDS_NAME_WORDS && words.filter((w) => /\d/.test(w)).length <= 3 ? n : null
}

/**
 * The dock's answer to `keepCreateName(name, { derivedName })`: keep the assistant's name for
 * a new indicator only when it is a name and the derived one is not readable.
 * ⭐⭐ (2026-12-31) …or when it is plain words and SHORTER than that unreadable one. ⚰️ A seven-word name, and one with
 * "above" in it, were refused here, and the legend read "EMA 10 crosses above EMA 21 and ..." cut short instead. A kept
 * name still follows a number an edit moves (`derivedName.withNumberMoved`).
 */
export function keepAssistantName(name, { derivedName = null } = {}) {
  if (derivedIsReadable(derivedName)) return false
  if (humanName(name)) return true
  const words = wordsName(name)
  return !!words && words.length < String(derivedName || '').trim().length
}

// ─── THE SAME QUESTION FOR EACH LINE OF A NEW INDICATOR ──────────────────────
//
// Measured on production 2026-11-17 (fifty requests through the window): the assistant labelled
// its lines well ("Signal", "Histogram", "+DI", "Upper Band", "RS at 52-week high") and the
// window, the chart's legend and the Plots tab showed "EMA 9 (MACD 12,26)",
// "MACD 12,26 minus EMA 9 (MACD 12,26)", "PLUSDI 14 (High, Low)" and
// "Close divided by SPY Close at or above HIGHEST 252 (Close d…". The rule is the name's rule:
// a short derived label follows the maths and is kept ("EMA 21", "SMA 50"); only where the
// derived one is not readable is the assistant's kept, and only when it IS a label. A kept label
// is CUSTOM (an appended `rename_output`): the member's to rename, and a later maths edit does
// not rewrite it, with the same two-number bound against going stale.
//
// ⚠️ A LABEL IS NOT A NAME IN THREE WAYS, each from the assistant's own labels in that run:
// two characters are enough ("%K", "R1"); a leading plus sign is part of it ("+DI"); and
// "above" / "below" are position words in a label ("% Below 52W High"), where in a NAME they
// mark a sentence.
const NOT_A_LABEL = /[<>=+*^\\[\]{}()·−×÷$#@|;:!?"“”]|&&|\bhttps?\b|\b(?:when|where|if|that|which|crosses?|greater|less|than|times|minus|plus|divided)\b/i

/** A line's label longer than this is not kept. */
export const LABEL_MAX = 32

/** `raw` as a line's label, or null when it is not one. */
export function humanLabel(raw) {
  const n = String(raw || '').replace(/\s+/g, ' ').trim().replace(/[.]+$/, '')
  if (n.length < 2 || n.length > LABEL_MAX) return null
  const body = unqualified(n).replace(/^\+(?=[A-Za-z])/, '')   // "+DI": the sign is part of the label
  if (NOT_A_LABEL.test(body)) return null
  const words = n.split(' ')
  if (words.length > 6 || !/[A-Za-z]/.test(n) || words.filter((w) => /\d/.test(w)).length > 2) return null
  return n
}

/**
 * The dock's answer to `keepCreateLabel(label, { derivedLabel })`: keep the assistant's label
 * for a line of a new indicator only when it is a label and the derived one is not readable.
 */
export function keepAssistantLabel(label, { derivedLabel = null } = {}) {
  return !!humanLabel(label) && !derivedIsReadable(derivedLabel)
}

// ─── ⭐⭐ (2026-12-11, dev set A, fix lane U) THE SAME QUESTION, ASKED BY THE ENGINE, FOR EVERY NEW LINE ──────────
//
// The dock's seam above appends a `rename_output` for each kept label, and only on the turn that CREATES the
// indicator, inside the room the door's patch leaves under the op cap. Graded on dev set A, the lines it could not
// reach read as their formula: an alert added in a follow-up ("Pivot trade-through" shown as "High above previous
// Highest 30 (High)"), the 200-day copy of a 50-day tracker ("Value when 500 (Close crosses above SMA 200)"), a
// last-bar label ("Islast"), seven bands from a picture (no room left under the cap), and two lines that both read
// "Daily". So the engine asks it of every line a patch ADDS (`derivedName.applyDerivedNaming`): the assistant's label
// is kept when the derived one is not readable or not distinct, and the kept label is then custom, as before.

/** Formula syntax a label in plain words never carries (an operator, a call's bracket, a symbol). */
const LABEL_FORMULA = /[<>=*^\\[\]{}·−×÷$#@|;!?"“”]|&&|\|\||[A-Za-z_]\(/
/** The longest label kept in the plain-words path. */
export const WORDS_LABEL_MAX = 48

/** `raw` as plain words for a line, or null: no formula syntax, at most eight words, at most WORDS_LABEL_MAX. */
export function wordsLabel(raw) {
  const n = String(raw || '').replace(/\s+/g, ' ').trim().replace(/[.]+$/, '')
  if (n.length < 2 || n.length > WORDS_LABEL_MAX || !/[A-Za-z]/.test(n)) return null
  if (LABEL_FORMULA.test(n) || ARITHMETIC_WORDS.test(n) || BRACKETED_FIELD.test(n) || n.split(' ').length > 8) return null
  return n
}

/**
 * Is the assistant's `label` for a line this patch ADDS kept over `derived`, the label the engine derives for it?
 * Only when the derived one is not readable, or not `distinct` (another line derives or carries the same text). A
 * `humanLabel` is kept; so is a plain-words label up to WORDS_LABEL_MAX ("Close crosses below 50 SMA on volume") when it
 * is shorter than the derived one, since a sentence of the request beats a longer sentence of the formula.
 */
export function keepNewLabel(label, derived, { distinct = true } = {}) {
  if (derivedIsReadable(derived) && distinct) return false
  if (humanLabel(label)) return true
  const words = wordsLabel(label)
  return !!words && (!distinct || words.length < String(derived || '').trim().length)
}
