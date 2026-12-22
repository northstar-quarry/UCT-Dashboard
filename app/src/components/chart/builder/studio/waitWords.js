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
// No React and no clock of its own: every function takes the time it is asked about.

/** The line while a turn is in flight and nothing says it is slow. */
export const WAIT_WORKING = 'Sent. The UCT Agent is working on it.'
/** The line once the turn has gone past what is usual. */
export const WAIT_LONG = 'Still working. This one is taking longer than usual.'
/** Said with `WAIT_LONG`: what a member can count on while they wait, and what Stop does. */
export const WAIT_LONG_NOTE = 'A long build can take over a minute. Nothing on your chart changes until it answers, and Stop only gives up waiting.'

/** With no measured turn to go by, a turn is called long from here. */
export const LONG_AFTER_MS = 30_000
/** A measured typical time is believed from this many answered turns. */
export const MIN_SAMPLES = 3
/** The newest turns kept, per kind. */
export const MAX_SAMPLES = 12
export const TURN_TIMES_KEY = 'uct.studio.turnTimes.v1'
/** A turn with a picture is read by another reader and takes longer: its times are kept apart. */
export const TURN_KINDS = Object.freeze(['words', 'picture'])
/** The transcript kinds that are an ANSWER of the door's (a stopped wait, a lost connection and a refusal are not timed). */
export const ANSWERED_KINDS = Object.freeze(['created', 'patched', 'script', 'script-js', 'answer', 'question', 'unsupported'])

const storageOf = (storage) => {
  if (storage) return storage
  try { return typeof window !== 'undefined' ? window.localStorage : null } catch { return null }
}
const usable = (ms) => typeof ms === 'number' && Number.isFinite(ms) && ms > 0 && ms < 10 * 60_000

/** The kept times, `{words: number[], picture: number[]}`. Anything unreadable is an empty record. */
export function readTurnTimes(storage = null) {
  const out = { words: [], picture: [] }
  const s = storageOf(storage)
  if (!s) return out
  try {
    const raw = JSON.parse(s.getItem(TURN_TIMES_KEY) || 'null')
    for (const k of TURN_KINDS) if (raw && Array.isArray(raw[k])) out[k] = raw[k].filter(usable).slice(-MAX_SAMPLES)
  } catch { /* unreadable: no measured time */ }
  return out
}

/** Keep one answered turn's time. Durations only: no words, no symbol, nothing about the member. */
export function recordTurnTime(kind, ms, storage = null) {
  if (!TURN_KINDS.includes(kind) || !usable(ms)) return false
  const s = storageOf(storage)
  if (!s) return false
  const all = readTurnTimes(s)
  all[kind] = [...all[kind], Math.round(ms)].slice(-MAX_SAMPLES)
  try { s.setItem(TURN_TIMES_KEY, JSON.stringify(all)); return true } catch { return false }
}

/** The middle of the kept times for this kind of turn, or null when fewer than `MIN_SAMPLES` were measured. */
export function typicalMs(kind, storage = null) {
  const list = [...(readTurnTimes(storage)[kind] || [])].sort((a, b) => a - b)
  if (list.length < MIN_SAMPLES) return null
  const mid = Math.floor(list.length / 2)
  return list.length % 2 ? list[mid] : Math.round((list[mid - 1] + list[mid]) / 2)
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

/** From when a turn counts as long: half as long again as usual (never under ten seconds), or `LONG_AFTER_MS` unmeasured. */
export function longAfterMs(typical) {
  return usable(typical) ? Math.max(10_000, Math.round(typical * 1.5)) : LONG_AFTER_MS
}

/**
 * What the wait says `elapsedMs` into a turn.
 * @returns {{long: boolean, stage: string, lines: string[]}} `stage` is the one announced sentence; `lines` are read under it
 */
export function waitWords(elapsedMs, { typical = null, kind = 'words' } = {}) {
  const ms = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0
  const long = ms >= longAfterMs(typical)
  return {
    long,
    stage: long ? WAIT_LONG : WAIT_WORKING,
    lines: [elapsedWords(ms), long ? WAIT_LONG_NOTE : typicalWords(typical, kind)].filter(Boolean),
  }
}
