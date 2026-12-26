// app/src/components/chart/builder/studio/waitWords.js
//
// THE WAIT, SAID HONESTLY (member-experience audit 2026-12-21, item 4).
//
// The door answers a turn in one piece: no progress events reach the browser. The wait used to walk five steps on
// a fixed timer ("Reading your idea" ... "Drawing it") and hold on the last one, so a slow build read "Drawing it"
// while nothing was being drawn. This file holds what the browser KNOWS while it waits, and nothing else:
//
//   * the request left and no answer has come yet;
//   * how long this browser's own earlier turns took to be answered (measured here, kept in this browser);
//   * how long this one has been going, in round words (never a ticking counter: the 2026-12-01 rule stands);
//   * that it has gone past what is usual here.
//
// (2026-12-25) A turn asked for as a stream now hears the server's own stage (`turnStages.js`, announced by `WaitLine`);
// these words are what the wait says when no stage was named.
//
// No React and no clock of its own: every function takes the time it is asked about.

/** The line while a turn is in flight and nothing says it is slow. */
export const WAIT_WORKING = 'Sent. The UCT Agent is working on it.'
/** The line once the turn has gone past what is usual. */
export const WAIT_LONG = 'Still working. This one is taking longer than usual.'
/** Said with `WAIT_LONG`: what a member can count on while they wait, and what Stop does. */
export const WAIT_LONG_NOTE = 'A long build can take over a minute. Nothing on your chart changes until it answers, and Stop only gives up waiting.'

/** With no measured turn to go by, a FOLLOW-UP turn (a change to what is already built) is called long from here. */
export const LONG_AFTER_MS = 30_000
/**
 * With no measured turn to go by, a FIRST BUILD is called long from here. A first build writes the whole program and
 * takes longer than a change to it: over the door's measured turns (2026-12-24, 476 first builds) the middle was about
 * 36 s, three in four were answered inside 48 s and about one in sixteen ran past 60 s, so 30 s told two in three new
 * members that a normal build was slow. 60 s is past nine in ten first builds.
 */
export const FIRST_LONG_AFTER_MS = 60_000
/** A measured typical time is believed from this many answered turns. */
export const MIN_SAMPLES = 3
/** The newest turns kept, per kind. */
export const MAX_SAMPLES = 12
/** The first record: one list per kind, first builds and follow-ups together. Read (never written) while a stage has
 *  too few turns of its own, so a browser's measured history keeps working. */
export const TURN_TIMES_KEY = 'uct.studio.turnTimes.v1'
/** The record kept now: `{first: {words, picture}, followup: {words, picture}}`. */
export const TURN_TIMES_STAGED_KEY = 'uct.studio.turnTimes.v2'
/** A turn with a picture is read by another reader and takes longer: its times are kept apart. */
export const TURN_KINDS = Object.freeze(['words', 'picture'])
/** A first build (nothing built yet in this conversation) and a follow-up (a change to what is built) are timed apart. */
export const TURN_STAGES = Object.freeze(['first', 'followup'])
/** The transcript kinds that leave something built in the conversation: a turn after one of these is a follow-up. */
export const BUILT_KINDS = Object.freeze(['created', 'patched', 'script', 'script-js'])
/** The transcript kinds that are an ANSWER of the door's (a stopped wait, a lost connection and a refusal are not timed). */
export const ANSWERED_KINDS = Object.freeze(['created', 'patched', 'script', 'script-js', 'answer', 'question', 'unsupported'])

const storageOf = (storage) => {
  if (storage) return storage
  try { return typeof window !== 'undefined' ? window.localStorage : null } catch { return null }
}
const usable = (ms) => typeof ms === 'number' && Number.isFinite(ms) && ms > 0 && ms < 10 * 60_000

const kindsOf = (raw) => {
  const out = { words: [], picture: [] }
  for (const k of TURN_KINDS) if (raw && Array.isArray(raw[k])) out[k] = raw[k].filter(usable).slice(-MAX_SAMPLES)
  return out
}
const readJson = (s, key) => { try { return JSON.parse(s.getItem(key) || 'null') } catch { return null } }

/** The first record's times, `{words: number[], picture: number[]}` (both stages together). Anything unreadable is empty. */
export function readTurnTimes(storage = null) {
  const s = storageOf(storage)
  return kindsOf(s ? readJson(s, TURN_TIMES_KEY) : null)
}

/** The kept times by stage, `{first: {words, picture}, followup: {words, picture}}`. Anything unreadable is empty. */
export function readStagedTurnTimes(storage = null) {
  const s = storageOf(storage)
  const raw = s ? readJson(s, TURN_TIMES_STAGED_KEY) : null
  return { first: kindsOf(raw && raw.first), followup: kindsOf(raw && raw.followup) }
}

/** Keep one answered turn's time under its stage. Durations only: no words, no symbol, nothing about the member. */
export function recordTurnTime(kind, ms, storage = null, stage = 'followup') {
  if (!TURN_KINDS.includes(kind) || !TURN_STAGES.includes(stage) || !usable(ms)) return false
  const s = storageOf(storage)
  if (!s) return false
  const all = readStagedTurnTimes(s)
  all[stage][kind] = [...all[stage][kind], Math.round(ms)].slice(-MAX_SAMPLES)
  try { s.setItem(TURN_TIMES_STAGED_KEY, JSON.stringify(all)); return true } catch { return false }
}

const middleOf = (times) => {
  const list = [...(times || [])].sort((a, b) => a - b)
  if (list.length < MIN_SAMPLES) return null
  const mid = Math.floor(list.length / 2)
  return list.length % 2 ? list[mid] : Math.round((list[mid - 1] + list[mid]) / 2)
}

/**
 * The middle of the kept times for this kind and stage of turn, or null when fewer than `MIN_SAMPLES` were measured.
 * A stage with too few turns of its own reads the first record (both stages together), as the wait did before.
 */
export function typicalMs(kind, storage = null, stage = 'followup') {
  const own = middleOf((readStagedTurnTimes(storage)[stage] || {})[kind])
  return own != null ? own : middleOf(readTurnTimes(storage)[kind])
}

/** Is the turn in flight (read when it starts, before its answer) a first build or a follow-up? A follow-up when the
 *  conversation already holds something built (a script or a formula indicator), or when the dock opened a saved
 *  indicator to change it. */
export function turnStageOf(transcript, { editing = false } = {}) {
  if (editing) return 'followup'
  const list = Array.isArray(transcript) ? transcript : []
  return list.some((e) => e && e.role === 'uct' && BUILT_KINDS.includes(e.kind)) ? 'followup' : 'first'
}

/** Which kind of turn is in flight: the member's newest message carried a picture, or it did not. */
export function turnKindOf(transcript) {
  const list = Array.isArray(transcript) ? transcript : []
  for (let i = list.length - 1; i >= 0; i -= 1) if (list[i] && list[i].role === 'member') return list[i].picture ? 'picture' : 'words'
  return 'words'
}

/** Was the turn that just ended answered by the door (so its time is one to learn from)? */
export function wasAnswered(transcript) {
  const list = Array.isArray(transcript) ? transcript : []
  const last = list[list.length - 1]
  return !!(last && last.role === 'uct' && ANSWERED_KINDS.includes(last.kind))
}

const roundSeconds = (ms) => {
  const s = Math.max(1, Math.round(ms / 1000))
  return s <= 20 ? s : Math.round(s / 5) * 5
}
const span = (ms) => {
  const s = roundSeconds(ms)
  if (s < 55) return `${s} ${s === 1 ? 'second' : 'seconds'}`
  const m = Math.round(s / 60)
  return m <= 1 ? 'a minute' : `${m} minutes`
}

/** "Here it has usually answered in about 12 seconds." from the measured middle; '' when there is none. */
export function typicalWords(ms, kind = 'words') {
  if (!usable(ms)) return ''
  return `${kind === 'picture' ? 'With a picture it' : 'Here it'} has usually answered in about ${span(ms)}.`
}

/** How long this turn has been going, in round words. '' for the first ten seconds. */
export function elapsedWords(ms) {
  if (!(ms >= 10_000)) return ''
  if (ms < 60_000) return `About ${Math.floor(ms / 10_000) * 10} seconds so far.`
  const m = Math.floor(ms / 60_000)
  return m === 1 ? 'Over a minute so far.' : `Over ${m} minutes so far.`
}

/** From when a turn counts as long: half as long again as usual (never under ten seconds), or unmeasured
 *  `FIRST_LONG_AFTER_MS` for a first build and `LONG_AFTER_MS` for a follow-up. */
export function longAfterMs(typical, stage = 'followup') {
  if (usable(typical)) return Math.max(10_000, Math.round(typical * 1.5))
  return stage === 'first' ? FIRST_LONG_AFTER_MS : LONG_AFTER_MS
}

/**
 * What the wait says `elapsedMs` into a turn.
 * @returns {{long: boolean, stage: string, lines: string[]}} `stage` is the one announced sentence; `lines` are read under it
 */
export function waitWords(elapsedMs, { typical = null, kind = 'words', stage = 'followup' } = {}) {
  const ms = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0
  const long = ms >= longAfterMs(typical, stage)
  return {
    long,
    stage: long ? WAIT_LONG : WAIT_WORKING,
    lines: [elapsedWords(ms), long ? WAIT_LONG_NOTE : typicalWords(typical, kind)].filter(Boolean),
  }
}
