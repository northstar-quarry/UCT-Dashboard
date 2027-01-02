// app/src/components/chart/builder/authoring/converseClient.js
//
// ─── ⭐ P2 — THE ONE CLIENT CALL INTO THE CONVERSATIONAL ENDPOINT ────────────
//
// ISOLATED ON PURPOSE: this is the only file that knows the route and the wire
// shape of `POST /api/user-definitions/converse` (server slice "p2/server",
// `api/routers/user_definitions.py::converse_definition`). The integrator
// reconciles here and nowhere else.
//
// Request : {message, view: compactView(working, state, gateCtx),
//            authoring: {assumptions, openQuestions}, snippets: [{role, text}]}
//           chart: {sym, tf}  (SLICE 2: the server's deterministic pre-flight)
// Response: {ok: true, disposition, reply, turn, envelope, not_understood, unavailable}
//         | {ok: false, gate, reason, disposition?, preflight?, not_understood?, unavailable?}
//
// ⭐ SLICE 2 — `disposition` (change | answer | clarify | unsupported) is the
// server's EXPLICIT word for what the turn is. A success without one is refused
// here: mutation is never inferred from which optional fields are present.
//
// ⛔ THE ENVELOPE IS RETURNED, NEVER APPLIED HERE. The caller hands it to the
// deterministic engine (`applyTurn`), which validates it atomically. Nothing
// the server sends is shown as a description of the indicator: the readback is
// computed from the resulting definition.

import { compactView } from './compactView'
import { isNamingClause } from './derivedName'
import { codeKindOf, pasteMaxChars, IMPORT_MAX_CHARS, JS_PASTE_MAX_CHARS } from './codePaste'
import { pictureBody } from './picturePick'
import { flipsOf, readingsBody } from './assumptionFlips'
import { scriptCarrierBlock } from './workingScript'
import { galleryIdFor } from '../../../indicatorKit/gallerySeed'
import { shouldRetryResponse } from '../../../../lib/deployRetryFetch'
import { retryAfterMs } from '../../../../lib/retryAfter503'
import { CONSENT_CODE } from '../../../../lib/aiConsent'
/** What a member who has not allowed AI features reads when the agent is asked (428 `ai_consent_required`). */
export const AI_CONSENT_OFF = 'AI features are off for your account, so the UCT Agent cannot read this yet. Send it again and choose Allow, or turn them on in Settings > Privacy & data.'

export const CONVERSE_ENDPOINT = '/api/user-definitions/converse'
/**
 * (2026-12-25, speed census) THE SAME TURN, SAID AS IT GOES (`api/services/door_turn_events.py`): asked for only by a
 * caller that listens (`converseTurn({onEvent})`). Server-sent events: `{event: 'stage', stage}` while the server works,
 * `{event: 'program_ready', turn: 'js', script}` once the program the turn ships is final (before its words are
 * checked), then ONE `{event: 'result', body}` whose body is exactly `/converse`'s answer (or `{event: 'error', status,
 * detail}` where `/converse` would have answered that status). A server that does not stream (its switch off) answers
 * with one JSON body, read as before; one that does not have the door yet (404 / 405) is asked at `/converse`.
 */
export const CONVERSE_STREAM_ENDPOINT = '/api/user-definitions/converse/stream'

/** The browser's own switch for the streamed turn: ON unless the build says `VITE_DOOR_TURN_STREAM=0`. Off: every turn
 *  is the one plain request it always was, and nothing is drawn before the answer. */
export function turnStreamEnabled(env) {
  try {
    const source = env === undefined ? import.meta.env : env
    return ((source && source.VITE_DOOR_TURN_STREAM) ?? '1') !== '0'
  } catch {
    return true
  }
}

const tell = (onEvent, ev) => { try { onEvent(ev) } catch { /* a display hiccup never breaks the turn */ } }
const isEventStream = (r) => {
  try { return String((r && r.headers && typeof r.headers.get === 'function' && r.headers.get('content-type')) || '').includes('text/event-stream') } catch { return false }
}

/** One block of the stream: its parsed `data:` JSON, or null (a comment, a keep-alive, a line that is not JSON). */
function eventOf(block) {
  const line = block.split('\n').find((l) => l.startsWith('data: '))
  if (!line) return null
  try { const ev = JSON.parse(line.slice(6)); return ev && typeof ev === 'object' ? ev : null } catch { return null }
}

/** The end of a stream: `{body}` for its answer, `{error: {status, detail}}` for its error, else null (go on reading). */
function endOf(ev) {
  if (ev.event === 'result') return { body: ev.body }
  if (ev.event === 'error') return { error: { status: Number(ev.status) || 500, detail: typeof ev.detail === 'string' ? ev.detail : '' } }
  return null
}

/**
 * Read a streamed turn to its end. Every event before the answer goes to `onEvent`; the answer is returned as `{body}`
 * or `{error}`. null when the stream ended with no answer (the connection dropped): the caller treats it as a request
 * that failed. Throws when the member stopped (the read is aborted with the request).
 */
export async function readTurnStream(r, onEvent) {
  const reader = r && r.body && typeof r.body.getReader === 'function' ? r.body.getReader() : null
  if (!reader) {                                       // a body that cannot be read in pieces: all of it, then the events
    const text = await r.text()
    for (const block of text.split('\n\n')) {
      const ev = eventOf(block)
      if (!ev) continue
      const end = endOf(ev)
      if (end) return end
      tell(onEvent, ev)
    }
    return null
  }
  const dec = new TextDecoder()
  let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) return null
    buf += dec.decode(value, { stream: true })
    let cut
    while ((cut = buf.indexOf('\n\n')) >= 0) {
      const ev = eventOf(buf.slice(0, cut))
      buf = buf.slice(cut + 2)
      if (!ev) continue
      const end = endOf(ev)
      if (end) { try { reader.cancel() } catch { /* already done */ } return end }
      tell(onEvent, ev)
    }
  }
}
/** The server's bounds (`definition_conversation.py`), mirrored so the client
 *  never sends a body the server must refuse for size. */
export const CONVERSE_LIMITS = Object.freeze({ maxMessage: 2000, maxSnippets: 6, maxSnippetChars: 1200 })
/** ⭐⭐ (2026-12-08) the most JSON characters of the working formula an edit carries (`workingBlock`); the server's
 *  `door_self_verify.WORKING_MAX_CHARS` is the same number. Over it the definition is not sent and the edit is not
 *  run-checked (it is never cut: a cut definition is another one). */
export const WORKING_MAX_CHARS = 48_000

/**
 * ⭐⭐ (2026-12-08) THE FULL WORKING FORMULA, FOR THE DOOR'S SELF-CHECK OF AN EDIT. The view is compact (what the model
 * reads); the door's run (`door_self_verify.verify_formula`) applies the patch to the WHOLE definition, as this window
 * will, on the chart's own bars. Every request path builds its body here (the dock's `useIndicatorConversation`, the
 * builder's `ConverseBox`, the agent's draft `agentAuthoring`), so each carries it. null for a new build (nothing on
 * the bench) and over `WORKING_MAX_CHARS`.
 */
export function workingBlock(working) {
  if (!working || typeof working !== 'object' || Array.isArray(working)) return null
  let text
  try { text = JSON.stringify(working) } catch { return null }
  return typeof text === 'string' && text.length <= WORKING_MAX_CHARS ? JSON.parse(text) : null
}
export const DISPOSITIONS = Object.freeze(['change', 'answer', 'clarify', 'unsupported'])

/** From this share of the limit the composer shows the count. */
export const LENGTH_NOTE_FROM = 0.8

/**
 * ⭐ 2026-11-25 -- the composer's own count of a message against the server's limit, so a member knows before sending.
 * null below `LENGTH_NOTE_FROM` of the limit; `{over, text}` from there. Nothing is ever shortened. Over the limit the
 * text says by how much; a composer that reads `over` holds its Send (the studio does: `IndicatorStudio.jsx`), and one
 * that does not still sends the message whole, for the server to refuse in the member's words.
 */
export function messageLengthNote(message) {
  const text = String(message || '')
  const n = text.length
  const fmt = (x) => x.toLocaleString('en-US')
  // ⭐ C (2026-11-25): PASTED CODE meets the import door's own cap (`codePaste.js`, the server's `code_paste`), and is
  // counted against that from the chat limit up; below it, it is a message like any other
  // ⭐⭐ (2026-12-22) a JAVASCRIPT paste is counted against the JavaScript engine's own limit (`pasteMaxChars`); past
  // IMPORT_MAX_CHARS the door only ever opens it as written, and the count says so before it is sent
  const kind = n > Math.floor(CONVERSE_LIMITS.maxMessage * LENGTH_NOTE_FROM) ? codeKindOf(text) : null
  if (kind !== null) {
    const cap = pasteMaxChars(kind)
    if (n > cap) return { over: true, text: `${fmt(n)} characters of pasted code: the limit for pasted code is ${fmt(cap)}. Shorten it by ${fmt(n - cap)} to send it.` }
    return n > IMPORT_MAX_CHARS
      ? { over: false, text: `${fmt(n)} of ${fmt(cap)} characters of pasted code. Over ${fmt(IMPORT_MAX_CHARS)} it can only be opened exactly as written: paste it on its own, with no other words.` }
      : { over: false, text: `${fmt(n)} of ${fmt(cap)} characters of pasted code` }
  }
  const max = CONVERSE_LIMITS.maxMessage
  if (n < Math.floor(max * LENGTH_NOTE_FROM)) return null
  return n > max
    ? { over: true, text: `${fmt(n)} characters: the limit is ${fmt(max)}. Shorten it by ${fmt(n - max)} to send it.` }
    : { over: false, text: `${fmt(n)} of ${fmt(max)} characters` }
}

const NETWORK = 'Could not reach the server — check your connection and try again.'

/** Recent turns, language only, bounded exactly as the server bounds them. */
export function boundedSnippets(snippets) {
  return (Array.isArray(snippets) ? snippets : [])
    .filter((s) => s && (s.role === 'member' || s.role === 'assistant') && typeof s.text === 'string' && s.text.trim())
    .slice(-CONVERSE_LIMITS.maxSnippets)
    .map((s) => ({ role: s.role, text: s.text.slice(0, CONVERSE_LIMITS.maxSnippetChars) }))
}

/**
 * ⭐ P3 — one transcript entry as a recent-turn snippet (LANGUAGE ONLY). An
 * assistant entry carries the assistant's own REPLY first (answer AND change
 * replies — a follow-up like "why might that be better?" refers to it), then the
 * deterministic lines; a line equal to the reply is not repeated.
 */
export function snippetOf(entry) {
  if (!entry || typeof entry !== 'object') return null
  if (entry.role === 'member') return { role: 'member', text: String(entry.text || '') }
  // ⭐⭐ (2026-12-02) A SCRIPT ANSWER KEEPS THE ASSISTANT'S WORDS IN `said` (`scriptAnswer.scriptEntry`,
  // `jsScriptAnswer.settleJs`): they are its reply, so a follow-up ("why that period?") is read against them. (Its text
  // goes as the working script, `workingScript.currentScriptOf`, never in a snippet.) A formula change's `said` stays
  // out, as it always has.
  const scripted = entry.kind === 'script' || entry.kind === 'script-js'
  const reply = typeof entry.reply === 'string' ? entry.reply.trim()
    : (scripted && typeof entry.said === 'string' ? entry.said.trim() : '')
  const lines = (Array.isArray(entry.lines) ? entry.lines : []).filter((l) => typeof l === 'string' && l && l !== reply)
  return { role: 'assistant', text: [reply, ...lines].filter(Boolean).join(' · ') }
}

/** The last turns of a transcript as snippets (bounded again by `boundedSnippets`). */
export function transcriptSnippets(transcript) {
  return (Array.isArray(transcript) ? transcript : []).slice(-CONVERSE_LIMITS.maxSnippets).map(snippetOf).filter(Boolean)
}

/** The member's messages older than the recent turns: how many go, and how much of each (`conversation_memory.py`). */
export const EARLIER_LIMITS = Object.freeze({ maxAsks: 20, maxChars: 400 })

/** (2027-01-02) What the member asked BEFORE the recent turns, their own words only, oldest first. ⛔ Never UCT's replies: a
 *  reply describes a version that is gone. */
export function earlierAsks(transcript) {
  return (Array.isArray(transcript) ? transcript : []).slice(0, -CONVERSE_LIMITS.maxSnippets)
    .filter((e) => e && e.role === 'member' && typeof e.text === 'string' && e.text.trim())
    .slice(-EARLIER_LIMITS.maxAsks).map((e) => e.text.replace(/\s+/g, ' ').trim().slice(0, EARLIER_LIMITS.maxChars))
}

/**
 * ⭐ P3 — the gaps worth a line of their own. A refusal whose `reason` IS one
 * not-understood item's reason (the planner's refusal) already says it: listing
 * that item again made the member read the same sentence twice.
 */
export function distinctNotUnderstood(res) {
  // ⭐ "call it Swing Line" is a NAME the authoring door keeps (derivedName.memberCueNames),
  // not an unsupported concept — never listed as "I didn't understand" (prod 2026-10-08).
  const items = ((res && Array.isArray(res.notUnderstood)) ? res.notUnderstood : [])
    .filter((n) => !(n && isNamingClause(String(n.clause || n.text || ''))))
  if (!res || res.ok !== false || typeof res.reason !== 'string') return items
  return items.filter((n) => !(n && n.reason && n.reason === res.reason))
}

/**
 * ⭐ 2026-11-17 — THE BROWSER'S OWN REFUSAL, SENT BACK FOR ONE REPAIR. The door checks a patch's
 * structure; this engine applies it and holds rules of its own, so the door can offer a patch the
 * engine then refuses ("Nothing was changed" for a request the assistant had built). The turn is
 * sent once more with the refused patch and the engine's own words (`definition_conversation.
 * browser_refusal` decides whether to use them); the model's repair is spent on that.
 * The bounds are the server's (`BROWSER_REFUSAL_MAX_ERRORS`, `BROWSER_REFUSAL_MAX_CHARS`).
 */
export const BROWSER_REFUSAL_LIMITS = Object.freeze({ maxErrors: 4, maxChars: 300 })

/** `{envelope, errors}` as it goes on the wire, or null when there is nothing usable to send. */
export function browserRefusalBlock(refusal) {
  if (!refusal || typeof refusal !== 'object' || !refusal.envelope || typeof refusal.envelope !== 'object') return null
  const errors = (Array.isArray(refusal.errors) ? refusal.errors : [])
    .filter((e) => typeof e === 'string' && e.trim())
    .slice(0, BROWSER_REFUSAL_LIMITS.maxErrors)
    .map((e) => e.replace(/\s+/g, ' ').trim().slice(0, BROWSER_REFUSAL_LIMITS.maxChars))
  return errors.length ? { envelope: refusal.envelope, errors } : null
}

/**
 * What THIS build of the browser accepts beyond the first contract, told to the door on every turn.
 * The door adds an optional field to its answer only for a browser that names it here, so a tab
 * still running an older build never meets a field its own validator refuses.
 *   note.by: a note may say who wrote it (`by: "uct"`).
 *   offer:   an answer may carry one action to take with one tap (`builtInOffer.js`).
 *   choice.long: a question's choice may be as long as today's schema lets it (it was 80 characters, and a choice over it
 *            was cut: "... a tight base (at least 5 weeks").
 */
export const ACCEPTS = Object.freeze(['note.by', 'offer', 'choice.long'])

/**
 * ⭐ `script`: an answer may BE a Pine script. ⛔ NOT every sender of this build accepts one: only a
 * window that puts the script through its own engine and SHOWS it and its verdict (`scriptAnswer.js`).
 * A sender says so with `gateCtx.showsScripts === true`; with anything else the word is not sent and
 * the door answers with the formula turn it always gave.
 * ⚰️ 2026-11-19, found live while the lane was admin-only: this word was in `ACCEPTS`, so the builder's
 * own "Describe it" box (`ConverseBox`) and the UCT Agent door told the door they accept a script.
 * Neither shows one: an admin there read "This draws a zigzag ..." about a script that was nowhere
 * on the screen. The senders that show one are held by `scriptAccepts.test.js`.
 */
export const ACCEPTS_SCRIPT = 'script'

/**
 * ⭐ `saved_value` (2026-11-30): "what does my saved indicator ATR Extension say on NVDA" is handed back by the door
 * as `saved_value: {indicator, ticker}` (`definition_conversation.saved_value_ask`), and the window answers it with
 * the H15 capability's own answer (`definitionValue.answerValue`: G11's cells, its refusals, its proof line). Only a
 * window that does so says it accepts one: `gateCtx.answersSavedValues === true` (the Create Indicator dock).
 */
export const ACCEPTS_SAVED_VALUE = 'saved_value'

/** The bounds the server reads `addable` under (`definition_conversation.BUILT_INS_MAX`). */
export const BUILT_INS_LIMITS = Object.freeze({ max: 40, maxChars: 64 })

/** The built-in indicator ids to tell the door this window can add (from `gateCtx.builtIns`). */
export function builtInIds(list) {
  return (Array.isArray(list) ? list : [])
    .filter((id) => typeof id === 'string' && id && id.length <= BUILT_INS_LIMITS.maxChars)
    .slice(0, BUILT_INS_LIMITS.max)
}

/** The request body for one turn — exported so tests can pin the wire shape. */
export function converseBody({ message, state, gateCtx = {}, snippets = [], browserRefusal = null, scriptRefusal = null, image = null, readings = null, script = null, asNew = false, earlier = [] }) {
  const view = compactView(state.working, state, gateCtx)
  const body = {
    // ⛔ 2026-11-25 -- THE MESSAGE GOES WHOLE, NEVER SHORTENED HERE. This line was `.slice(0, maxMessage)`: any
    // request over the limit was CUT before it left the window, the member saw their whole paste in the transcript,
    // and the assistant answered the first 2,000 characters as if they were all of it (measured: two pasted Deepvue
    // indicators of 3,262 and 2,039 characters were answered from cut code). The server is the one authority on
    // the limit and says so in the member's words ("your request is N characters; the limit is 2,000"); the
    // composer counts as the member types (`messageLengthNote`).
    message: String(message || ''),
    view,
    // ⭐⭐ (2026-11-29) a window that opens scripts also runs a JavaScript indicator (`jsScriptAnswer.settleJs`)
    accepts: [...ACCEPTS, ...(gateCtx && gateCtx.showsScripts === true ? [ACCEPTS_SCRIPT, 'js'] : []),
      ...(gateCtx && gateCtx.answersSavedValues === true ? [ACCEPTS_SAVED_VALUE] : [])],
    authoring: { assumptions: view.assumptions, openQuestions: view.openQuestions },
    snippets: boundedSnippets(snippets),
    ...(Array.isArray(earlier) && earlier.length && !asNew ? { earlier } : {}),
    chart: {
      ...(typeof gateCtx.symbol === 'string' && gateCtx.symbol ? { sym: gateCtx.symbol.slice(0, 24) } : {}),
      ...(typeof gateCtx.tf === 'string' && gateCtx.tf ? { tf: gateCtx.tf.slice(0, 24) } : {}),
    },
  }
  // ⭐ COST TELEMETRY ONLY — the conversation's opaque identity is its authoring
  // LINEAGE (`authoringState.mintLineage`: `auth_` + random hex, minted per
  // conversation, kept across the post-save reopen, fresh for a new one). It holds
  // no user data, no formula and no message text, and the server never treats it
  // as authorization or ownership: it only keys the per-conversation usage total
  // (`definition_conversation.conversation_usage`). Omitted when not well-formed.
  const id = state && state.lineage
  if (typeof id === 'string' && CONVERSATION_ID_RE.test(id)) body.conversationId = id
  // ⭐⭐ (2026-12-10) the house gallery entry the library placed, when it is sent unedited on a fresh conversation
  const galleryId = galleryIdFor(body.message, state, { script })
  if (galleryId) body.gallery_id = galleryId
  const refused = browserRefusalBlock(browserRefusal)
  if (refused) body.browser_refusal = refused
  // ⭐ which of UCT's own built-in indicators this window can add to the chart right now: the
  // door offers to add one only when its id is here (omitted when there is none)
  const builtIns = builtInIds(gateCtx.builtIns)
  if (builtIns.length) body.addable = builtIns
  // ⭐ this window's own engine refused a script the door offered for this request: the script
  // and the engine's words go back for a repair (`scriptAnswer.refusalOf`)
  const refusedScript = scriptRefusalBlock(scriptRefusal)
  if (refusedScript) body.script_refusal = refusedScript
  // ⭐⭐ G1 — a picture of a chart for THIS turn only (`picturePick.js`); omitted when there is none
  const picture = pictureBody(image)
  if (picture) body.image = picture
  // ⭐⭐ G5/G6 — a flip the member pressed: read these terms as UCT's own, not their saved number (omitted otherwise)
  const read = readingsBody(readings)
  if (read) body.readings = read
  // ⭐⭐ (2026-12-02) THE WORKING SCRIPT a follow-up changes (`workingScript.js`): only from a window that shows scripts,
  // and only while no formula is on the bench (then the formula is what the member is changing)
  // ⭐⭐ (2026-12-04, Set H HD033 / HD040) ...or when the script IS the bench written again (`replacesBench`): then the
  // member's next edit ("make the average 55") is about it, never the formula left on the bench
  // ⭐ (2026-12-06, diag fc76b4b class V) ...or when the script is a COMPANION split off beside the bench: the door reads
  // the member's words and edits it only when they name its outputs (the bench is never touched by it)
  const carried = gateCtx && gateCtx.showsScripts === true
    && (!(state && state.working) || !!(script && (script.replacesBench || script.companion)))
    ? scriptCarrierBlock(script) : null
  if (carried) body.script = carried
  // ⭐⭐ (2026-12-12) "Make this a separate indicator instead": the same words, settled as a NEW indicator, with nothing carried
  if (asNew === true) { body.as_new = true; delete body.script }
  // ⭐⭐ (2026-12-08) an EDIT carries the whole working formula, so the door runs the patched definition and checks it
  const whole = workingBlock(state && state.working)
  if (whole) body.working = whole
  return body
}

/** The server's accepted shape (`definition_conversation._CONVERSATION_ID`). */
export const CONVERSATION_ID_RE = /^[A-Za-z0-9_-]{8,64}$/

/**
 * One conversational turn. NEVER throws.
 * @returns {Promise<{ok: true, disposition: string, reply: string, turn: string, envelope: object, notUnderstood: object[], unavailable: object[]}
 *                 | {ok: false, gate: string, reason: string, disposition?: string, preflight?: boolean, notUnderstood: object[], unavailable: object[]}>}
 */
/** The gate of a turn the MEMBER stopped waiting for (`signal` aborted). Not a failure. */
export const STOPPED_GATE = 'client:stopped'

/** The no-model door for a bare pasted script (`api/services/paste_open.py`), asked only when AI features are off. */
export const OPEN_PASTE_ENDPOINT = '/api/user-definitions/open-paste'

/** The same turn sent to `/open-paste`: `{r, body}` when it OPENED the paste (an `ok` answer), else null. Never throws. */
async function openPasteTurn(doFetch, init) {
  try {
    const r = await doFetch(OPEN_PASTE_ENDPOINT, init)
    if (!r || !r.ok) return null
    const body = await r.json()
    return body && body.ok === true ? { r, body } : null
  } catch { return null }
}

/** `Retry-After` as whole seconds, or null when the header is absent or not a count. */
function retryAfterOf(r) {
  try {
    const raw = r && r.headers && typeof r.headers.get === 'function' ? r.headers.get('Retry-After') : null
    const n = raw == null || raw === '' ? NaN : Number(raw)
    return Number.isFinite(n) && n > 0 ? Math.ceil(n) : null
  } catch { return null }
}

/**
 * ⭐⭐ (2026-12-12, live check LC02/LC03) ONE QUIET RESEND WHEN THE APP NEVER ANSWERED. web has a volume, so a deploy stops
 * the old pod before the new one serves (~25 s with no pod, ~20 per day): a turn sent then came back as a gateway 502 or
 * a dropped connection, and the member read an error for a request the door never answered.
 *
 * Resent ONCE, after RESEND_WAIT_MS (or the 503's Retry-After, capped at 5 s), only when NO ANSWER OF THE APP'S arrived:
 *   * the connection failed (not the member's Stop);
 *   * a 502 / 503 that is a gateway's (`shouldRetryResponse`: never one stamped X-UCT-App, never one the edge already
 *     rode), or the app's own drain / leader-unreachable 503 + Retry-After (`retryAfterMs`), a turn that did not finish.
 * ⛔ Never a 429, a 504, a 500 or any answer of the app's: those are the door's word. The door STORES NOTHING (the envelope
 * is applied and saved by the browser, through the ordinary save doors), so a resend can never duplicate a saved build.
 * The server has no idempotency key: a call the lost turn had already finished stays on the member's allowance, as it
 * did before this resend (the turn was lost either way).
 */
export const RESEND_WAIT_MS = 2000
const resendSleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** How long to wait before the one resend, or null when this outcome must not be resent. */
export function resendWaitMs(r, threw) {
  if (threw) return RESEND_WAIT_MS
  if (!r || (r.status !== 502 && r.status !== 503)) return null
  const asked = retryAfterMs(r)
  if (asked != null) return Math.max(asked, 500)
  return shouldRetryResponse(r) ? RESEND_WAIT_MS : null
}

function waitUnlessStopped(ms, signal, sleep) {
  if (!signal) return sleep(ms).then(() => true)
  if (signal.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    const stop = () => resolve(false)
    signal.addEventListener('abort', stop, { once: true })
    sleep(ms).then(() => { signal.removeEventListener('abort', stop); resolve(!signal.aborted) })
  })
}

export async function converseTurn({ message, state, gateCtx = {}, snippets = [], fetchImpl = null, signal = null, browserRefusal = null, scriptRefusal = null, image = null, readings = null, script = null, asNew = false, sleep = resendSleep, onEvent = null }) {
  const doFetch = fetchImpl || globalThis.fetch
  const stopped = () => ({ ok: false, gate: STOPPED_GATE, reason: '', notUnderstood: [], unavailable: [] })
  // (2026-12-25) a caller that listens asks for the turn said as it goes (`CONVERSE_STREAM_ENDPOINT`); its answer is read
  // exactly as the plain one is, below
  let streamed = typeof onEvent === 'function' && turnStreamEnabled()
  const init = {
    method: 'POST',
    credentials: 'include',
    headers: streamed ? { 'Content-Type': 'application/json', Accept: 'text/event-stream' } : { 'Content-Type': 'application/json' },
    body: JSON.stringify(converseBody({ message, state, gateCtx, snippets, browserRefusal, scriptRefusal, image, readings, script, asNew })),
    ...(signal ? { signal } : {}),
  }
  let r
  let sent = null                        // a streamed turn's end: `{body}` or `{error}` (`readTurnStream`)
  for (let attempt = 0; ; attempt++) {
    let threw = false
    r = undefined
    sent = null
    try {
      r = await doFetch(streamed ? CONVERSE_STREAM_ENDPOINT : CONVERSE_ENDPOINT, init)
      // a server without the stream door yet: the same turn, asked the plain way (nothing ran there)
      if (streamed && r && (r.status === 404 || r.status === 405)) {
        streamed = false
        r = await doFetch(CONVERSE_ENDPOINT, init)
      }
      if (streamed && r && r.ok && isEventStream(r)) {
        sent = await readTurnStream(r, onEvent)
        if (!sent) threw = true          // the stream ended before its answer: as a connection that failed
      }
    } catch {
      // The member pressed Stop: the browser gave up the request. The server may still
      // finish the turn; nothing it returns is read.
      if (signal && signal.aborted) return stopped()
      threw = true
    }
    if (signal && signal.aborted) return stopped()
    const wait = attempt === 0 ? resendWaitMs(r, threw) : null
    if (wait == null) {
      if (threw) return { ok: false, gate: 'network', reason: NETWORK, notUnderstood: [], unavailable: [] }
      break
    }
    // the turn is asked again: whatever the lost one said (its stage, its program) no longer stands
    if (streamed) tell(onEvent, { event: 'reset' })
    if (!(await waitUnlessStopped(wait, signal, sleep))) return stopped()
  }
  // a streamed error is the status `/converse` would have answered, read by the same lines below
  if (sent && sent.error) {
    const { status, detail } = sent.error
    r = { ok: false, status, headers: { get: () => null }, json: async () => ({ detail }) }
  }
  // ⭐⭐ (2026-12-20, owner's ruling) AI FEATURES OFF, AND THE TURN IS A BARE PASTED SCRIPT: it is opened as written by
  // `/open-paste`, which never calls a model (`api/services/paste_open.py`). Only an answer that opened it is used; for
  // anything else the member is told AI features are off, as before.
  let failed = null                      // the refusal's body, read once
  let opened = null                      // the open-paste answer's body, when it opened the paste
  if (r && !r.ok && r.status === 428) {
    try { failed = { body: await r.json() } } catch { failed = { body: null } }
    if (failed.body?.detail?.code === CONSENT_CODE) {
      const o = await openPasteTurn(doFetch, init)
      if (o) { r = o.r; opened = o.body }
    }
  }
  if (!r || !r.ok) {
    const status = r ? r.status : 0
    let detail = ''
    let consent = false
    try {
      const body = failed ? failed.body : await r.json()
      if (typeof body?.detail === 'string') detail = body.detail
      // (2026-12-20, found pasting the owner's Deepvue script with "Not now") the AI consent refusal's detail is an object,
      // so the member read "The UCT Agent could not answer (428)": now it says what happened and how to turn it on
      consent = status === 428 && body?.detail?.code === CONSENT_CODE
    } catch { /* not JSON */ }
    const reason = status === 402 ? 'Custom indicators require a paid plan.'
      : consent ? AI_CONSENT_OFF
        : (detail || `The UCT Agent could not answer (${status}).`)
    const retryAfterS = status === 429 ? retryAfterOf(r) : null
    return { ok: false, gate: `http:${status}`, reason, notUnderstood: [], unavailable: [],
      ...(retryAfterS ? { retryAfterS } : {}) }
  }
  let body = opened || (sent && sent.body !== undefined ? sent.body : null)
  if (!body && !(sent && sent.body !== undefined)) { try { body = await r.json() } catch { body = null } }
  const notUnderstood = (body && Array.isArray(body.not_understood)) ? body.not_understood : []
  const unavailable = (body && Array.isArray(body.unavailable)) ? body.unavailable : []
  if (!body || body.ok === false) {
    return {
      ok: false,
      gate: (body && body.gate) || 'converse:unreadable',
      reason: (body && typeof body.reason === 'string' && body.reason) || 'The UCT Agent gave no usable answer.',
      ...(body && body.disposition === 'unsupported' ? { disposition: 'unsupported' } : {}),
      ...(body && body.preflight === true ? { preflight: true } : {}),
      notUnderstood, unavailable,
      ...allowanceOf(body),
      ...dataGapOf(body),
    }
  }
  if (!body.envelope || typeof body.envelope !== 'object') {
    return { ok: false, gate: 'converse:no-envelope', reason: 'The UCT Agent gave no change to apply.', notUnderstood, unavailable }
  }
  if (!DISPOSITIONS.includes(body.disposition)) {
    return { ok: false, gate: 'converse:no-disposition', reason: 'The UCT Agent did not say what kind of answer this was, so nothing was changed.', notUnderstood, unavailable }
  }
  return {
    ok: true, disposition: body.disposition, reply: typeof body.reply === 'string' ? body.reply : '',
    turn: body.turn || null, envelope: body.envelope, notUnderstood, unavailable,
    ...allowanceOf(body),
    ...dataGapOf(body),
    ...offerOf(body),
    ...scriptOf(body),
    ...jsScriptOf(body),
    ...savedValueOf(body),
    ...secondIndicatorOf(body),
    ...nextStepOf(body),
    // ⭐⭐ (2026-12-12) the door took the words as a change of the script, and they could have meant a new one
    ...(body.could_be_new === true ? { couldBeNew: true } : {}),
    // (2027-01-02) the server asks for a picture of this program once it is drawn (`studio/chartLook.js`)
    ...(body.look === true ? { look: true } : {}),
    // ⭐⭐ G5 — each assumption the door made, as the request that changes it (`assumptionFlips.flipsOf`)
    ...(flipsOf(body).length ? { flips: flipsOf(body) } : {}),
  }
}

/** ⭐⭐ H3 — the door's answer to a request for data a formula cannot read (`definition_conversation.with_data_gap`):
 *  the sentence it said, the families by id, the public series it offered (read off UCT's registry by the server),
 *  and whether the data request was filed. Absent when the server sent none. */
export function dataGapOf(body) {
  const g = body && body.data_gap
  if (!g || typeof g !== 'object' || typeof g.said !== 'string' || !g.said.trim()) return {}
  const families = Array.isArray(g.families) ? g.families.filter((f) => f && typeof f.id === 'string').map((f) => f.id) : []
  const sources = Array.isArray(g.sources)
    ? g.sources.filter((x) => x && typeof x.symbol === 'string' && typeof x.name === 'string').slice(0, 3)
      .map((x) => ({ symbol: x.symbol, name: x.name, agency: typeof x.agency === 'string' ? x.agency : '' }))
    : []
  return { dataGap: { said: g.said.slice(0, 600), families, sources, filed: g.filed === true } }
}

/** The lines a turn's data gap adds to what the member reads (none without one). */
export function dataGapLines(res) {
  return res && res.dataGap && typeof res.dataGap.said === 'string' ? [res.dataGap.said] : []
}

/** The bounds of a script answer and of its refusal (`pine_authoring.SCRIPT_MAX_CHARS`,
 *  `script_conversation.REFUSAL_MAX_*`). */
export const SCRIPT_LIMITS = Object.freeze({ maxChars: 24000, maxName: 60, maxErrors: 6, maxErrorChars: 300 })

/** ⭐ The script an answer IS, as the server sent it: text, a name and the repair round. What it
 *  is worth is the engine's to say (`scriptAnswer.checkScript`), never this function's. */
export function scriptOf(body) {
  const s = body && body.script
  if (!s || typeof s !== 'object' || typeof s.pine !== 'string' || !s.pine.trim()) return {}
  if (s.pine.length > SCRIPT_LIMITS.maxChars) return {}
  return { script: {
    pine: s.pine,
    name: typeof s.name === 'string' ? s.name.slice(0, SCRIPT_LIMITS.maxName) : '',
    round: Number.isInteger(s.round) && s.round >= 0 ? s.round : 0,
    // (only when true: the server's detector says this script reads where the chart ends. What that means on
    // this chart depends on the lane that draws it, which only the window knows: `scriptAnswer.scriptEntry`)
    ...(s.waits_for_the_bar === true ? { waitsForTheBar: true } : {}),
    ...admissionOf(s.admission),
    // ⭐⭐ (2026-12-03, review of #3851) a SECOND indicator the door wrote beside the one being built carries the request
    // it was written from; a refusal of it echoes that request back, so its repair is written from it too
    ...requestOf(s.request),
    // ⭐ (2026-12-06, diag fc76b4b class V) a COMPANION: split off beside the indicator on the bench, carried back so a
    // follow-up naming its outputs reaches it (`workingScript.scriptCarrierBlock`)
    ...(s.companion === true ? { companion: true } : {}),
  } }
}

/** The bounds of a planned next step (`picture_parts.next_step`). */
export const NEXT_STEP_LIMITS = Object.freeze({ maxLabel: 80, maxMessage: 600 })

/**
 * ⭐⭐ (2026-12-10, picture round 2) THE ONE PLANNED FOLLOW-UP a picture build offers: the parts it left for later, as
 * a label and the words one tap sends (`definition_conversation.picture_review`). Anything malformed is no step.
 */
export function nextStepOf(body) {
  const s = body && body.next_step
  if (!s || typeof s !== 'object' || typeof s.label !== 'string' || typeof s.message !== 'string') return {}
  const label = s.label.trim().slice(0, NEXT_STEP_LIMITS.maxLabel)
  const message = s.message.replace(/[ \t\r\n]+/g, ' ').trim()
  if (!label || !message || message.length > NEXT_STEP_LIMITS.maxMessage) return {}
  return { nextStep: { label, message } }
}

/** The request a second indicator was written from, or nothing. Never shortened here (the window shortens no message:
 *  `messageNeverShortened.test.jsx`); the door bounds what it reads back (`SECOND_REQUEST_MAX_CHARS`). */
function requestOf(raw) {
  if (typeof raw !== 'string') return {}
  const text = raw.replace(/[ \t\r\n]+/g, ' ').trim()
  return text ? { request: text } : {}
}

/**
 * ⭐⭐ (2026-12-03, review of #3851) A CHANGE WITH A SECOND INDICATOR BESIDE IT (`definition_conversation.
 * with_second_indicator`): the part of the request that belongs on this indicator was built as the change, and the part
 * that draws in the other place was written as a Pine script of its own, offered after the change is applied. Kept only
 * as a script answer (`scriptOf`) with its words; nothing else of it is read.
 */
export function secondIndicatorOf(body) {
  const s = body && body.disposition === 'change' ? body.second_indicator : null
  if (!s || typeof s !== 'object') return {}
  const reply = typeof s.reply === 'string' ? s.reply : ''
  // ⭐⭐ (2026-12-07 diag Set H 4f75960, 2) A JAVASCRIPT COMPANION beside the change was DROPPED here (only a Pine answer
  // was kept), so no entry carried it and the next turn's request had no `script`: the follow-up naming its setting
  // never reached it. Kept as a JS answer, with its companion mark (`jsScriptOf`).
  if (s.turn === 'js') {
    const js = jsScriptOf(s).script
    return js ? { secondIndicator: { ok: true, turn: 'js', disposition: 'answer', reply, script: js } } : {}
  }
  const { script } = scriptOf(s)
  if (!script) return {}
  return { secondIndicator: { ok: true, turn: 'script', disposition: 'answer', reply, script } }
}

/**
 * ⭐⭐ (2026-12-01) THE SCRIPT LANE'S ANSWER, AS THE SERVER SENT IT: a UCT JavaScript indicator (`turn: "js"`,
 * `script.source`). `scriptOf` keeps only a Pine answer, so this one never reached a window and its stand-in drew
 * nothing (design audit T12, "a stand-in that shows nothing"). What it is worth is the sandbox's to say
 * (`jsScriptAnswer.settleJs`), never this function's.
 */
export function jsScriptOf(body) {
  const s = body && body.turn === 'js' ? body.script : null
  if (!s || typeof s !== 'object' || typeof s.source !== 'string' || !s.source.trim()) return {}
  // (2026-12-22) bounded by the JavaScript engine's own limit: `SCRIPT_LIMITS.maxChars` is Pine's, and under it a
  // JavaScript indicator the engine runs (a long one pasted and opened as written) was dropped here, unseen
  if (s.source.length > JS_PASTE_MAX_CHARS || typeof s.pine === 'string') return {}
  return { script: {
    source: s.source,
    name: typeof s.name === 'string' ? s.name.slice(0, SCRIPT_LIMITS.maxName) : '',
    data: Array.isArray(s.data) ? s.data.filter((d) => typeof d === 'string' && d.length <= 80).slice(0, 16) : [],
    round: Number.isInteger(s.round) && s.round >= 0 ? s.round : 0,
    // ⭐⭐ (2026-12-04, Set H HD033) the bench written again with an edit a formula cannot hold: carried from now on
    ...(s.replaces_bench === true ? { replacesBench: true } : {}),
    ...(s.companion === true ? { companion: true } : {}),
  } }
}

/** The bounds of the admission verdict a script answer may carry (`POST .../runtime-admission`'s own body). */
export const ADMISSION_LIMITS = Object.freeze({ maxIds: 32, maxIdChars: 80 })

/**
 * ⭐ THE ADMISSION VERDICT, IN THE ANSWER (2026-11-19). The chart may draw a script bar by bar only once the server
 * has said so. Asked afterwards, that question could wait behind other members' traffic and the answer read "still
 * being checked". The server now sends the verdict WITH the script: `{sha256, admitted, missing, historyOnly?}`,
 * the body its own door answers. Kept only when it is well formed; what it is worth, and whether it is THIS
 * script's, is decided where it is latched (`scriptAnswer.js`, by the script's own hash).
 */
export function admissionOf(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  if (typeof raw.sha256 !== 'string' || !/^[0-9a-fA-F]{64}$/.test(raw.sha256) || typeof raw.admitted !== 'boolean') return {}
  const ids = (list) => Array.isArray(list) && list.length <= ADMISSION_LIMITS.maxIds
    && list.every((x) => typeof x === 'string' && x.length > 0 && x.length <= ADMISSION_LIMITS.maxIdChars)
  if (!ids(raw.missing)) return {}
  if (raw.historyOnly !== undefined && !ids(raw.historyOnly)) return {}
  return { admission: {
    sha256: raw.sha256.toLowerCase(), admitted: raw.admitted, missing: [...raw.missing],
    ...(raw.historyOnly !== undefined ? { historyOnly: [...raw.historyOnly] } : {}),
  } }
}

/** `{pine, errors, round}` as it goes on the wire, or null when there is nothing usable to send. */
export function scriptRefusalBlock(refusal) {
  // ⭐⭐ (2026-12-02) THE SANDBOX'S REFUSAL OF A JAVASCRIPT ANSWER (`jsScriptAnswer.settleJs`: `{lane: 'js', round,
  // source, errors}`) goes back in its own shape, the one the door reads (`definition_conversation._with_script_lane`).
  // It was dropped here (it has no `pine`), so a repair went out as a fresh request and the sandbox's error never
  // reached the writer.
  if (refusal && typeof refusal === 'object' && refusal.lane === 'js') {
    if (typeof refusal.source !== 'string' || !refusal.source) return null
    const errs = (Array.isArray(refusal.errors) ? refusal.errors : []).filter((e) => typeof e === 'string' && e.trim())
      .slice(0, SCRIPT_LIMITS.maxErrors).map((e) => e.replace(/[ \t\r\n]+/g, ' ').trim().slice(0, SCRIPT_LIMITS.maxErrorChars))
    if (!errs.length) return null
    return { lane: 'js', source: refusal.source, errors: errs, round: Number.isInteger(refusal.round) && refusal.round >= 1 ? refusal.round : 1,
      // (2027-01-02) it ran, and the picture of the chart shows a fault: the door's own findings, handed back (`door_look.refusal`)
      ...(Array.isArray(refusal.look) && refusal.look.length ? { look: refusal.look.slice(0, 3) } : {}) }
  }
  if (!refusal || typeof refusal !== 'object' || typeof refusal.pine !== 'string' || !refusal.pine) return null
  if (refusal.pine.length > SCRIPT_LIMITS.maxChars) return null
  const errors = (Array.isArray(refusal.errors) ? refusal.errors : [])
    .filter((e) => typeof e === 'string' && e.trim())
    .slice(0, SCRIPT_LIMITS.maxErrors)
    .map((e) => e.replace(/[ \t\r\n]+/g, ' ').trim().slice(0, SCRIPT_LIMITS.maxErrorChars))
  if (!errors.length) return null
  return { pine: refusal.pine, errors, round: Number.isInteger(refusal.round) && refusal.round >= 1 ? refusal.round : 1,
    ...requestOf(refusal.request) }
}

/** The settings an offer carries (one setting of a built-in), as a small map of short words, or
 *  null when what was sent is anything else. */
export const OFFER_INPUTS_LIMITS = Object.freeze({ max: 4, maxChars: 40 })
function offerInputs(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const pairs = Object.entries(raw)
  const short = (s) => typeof s === 'string' && s.length > 0 && s.length <= OFFER_INPUTS_LIMITS.maxChars
  if (!pairs.length || pairs.length > OFFER_INPUTS_LIMITS.max || !pairs.every(([k, v]) => short(k) && short(v))) return null
  return Object.fromEntries(pairs)
}

/** ⭐ The one action an answer offers, as the server sent it (kind and indicator id, and the
 *  settings of an offer that is one setting of a built-in; what it means here is
 *  `builtInOffer.liveOffer`'s to say). Anything else is no offer. ⛔ An offer whose `inputs` do
 *  not read is NO offer, never the same offer without them: adding the built-in without its
 *  setting would add something other than what the answer said. */
export function offerOf(body) {
  const o = body && body.offer
  if (!o || typeof o !== 'object' || typeof o.kind !== 'string' || typeof o.indicator !== 'string') return {}
  if (!o.indicator || o.indicator.length > BUILT_INS_LIMITS.maxChars || o.kind.length > 40) return {}
  if (!('inputs' in o)) return { offer: { kind: o.kind, indicator: o.indicator } }
  const inputs = offerInputs(o.inputs)
  return inputs ? { offer: { kind: o.kind, indicator: o.indicator, inputs } } : {}
}

/** The bounds the server reads a saved-value question under (`definition_conversation.SAVED_VALUE_NAME_MAX`). */
export const SAVED_VALUE_LIMITS = Object.freeze({ maxName: 80, maxTicker: 12 })

/** ⭐ 2026-11-30 — the saved indicator and the ticker a value question named, as the server sent them (the member's
 *  words, unresolved: `definitionValue.answerValue` resolves and refuses by name). Anything else is none. */
export function savedValueOf(body) {
  const v = body && body.saved_value
  if (!v || typeof v !== 'object' || typeof v.indicator !== 'string' || typeof v.ticker !== 'string') return {}
  const indicator = v.indicator.trim()
  const ticker = v.ticker.trim()
  if (!indicator || !ticker || indicator.length > SAVED_VALUE_LIMITS.maxName || ticker.length > SAVED_VALUE_LIMITS.maxTicker) return {}
  return { savedValue: { indicator, ticker } }
}

/** ⭐ F1: the share of today's allowance left (0 to 1) when the server sent one. */
export function allowanceOf(body) {
  const v = body && body.allowance_left
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? { allowanceLeft: v } : {}
}
