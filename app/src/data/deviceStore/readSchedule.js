// app/src/data/deviceStore/readSchedule.js — WHEN the device client sends a board's reads and handles their answers.
//
// ⭐ (2026-12-23, boards brief B4 + slow-device brief: a typed name's device reads answer in 0.7 ms in the worker, and their
// answers wait for the page) Two hints from the page to the device client (client.js), both ZERO-IMPORT so the hosts that
// give them (pages/charts/widgets/typedIntentPrime.js, components/chart/typedLocal.js) pull none of the client in:
//
//   1. batchDeviceReads(fn): every URGENT read the device client is asked while `fn` runs, and in the microtask turns its
//      promise chains take before they reach the client (persist.refreshDevice and deviceStore/source.js each hop one or
//      two), leaves in ONE worker message (`readBatch`), not one message per chart. The worker answers the reads that
//      settle together in one message too (workerCore). Each read keeps its own id, lane, timeout and answer.
//   2. noteTypedNames({ top, others, ahead }): what the member is typing NOW. The answer of a read for a name they typed
//      THROUGH (an earlier text's top) or for a completion they are not on (the second and third names) is not on the
//      path of the next key or of Enter: the client still caches its copy the moment it lands (so a peek, Enter's own
//      look, finds it in that task), but hands it to its asker only when the page is idle (or once anything asks for
//      the key in earnest). The top name's answers, and a guess's (`ahead`), go at once, ahead of those.
//   noteTypedNames(null): the search closed; nothing is held back any longer.
//
// ⛔ NOTHING HERE DECIDES WHAT IS PAINTED. A held-back answer is the same copy, delivered later; it is never dropped and
// never answered null (a null would say "the device has answered" for a daily key: persist `_dAnswer`, which lets a saved
// copy paint before the device's joins it). Reads outside a typing session, and every name not typed, behave as before.

/** How many microtask turns a batch may stay open waiting for more reads to join (a read that joins resets the count). */
export const BATCH_TURNS = 4
/** ...and at most this many in all, however many keep joining. */
export const BATCH_TURNS_MAX = 32

let _open = 0                 // batchDeviceReads calls whose batch is still open
let _turns = 0                // microtask turns since the last read joined
let _total = 0
const _flushers = new Set()   // the device clients' flush callbacks (one per client: tests make many)
const _typedListeners = new Set()
let _typed = null             // { top, others: Set, ahead, seen: Set, owner } while a search is typing; else null

const _up = (s) => (s ? String(s).toUpperCase() : '')

/** Is a batch open now (client.js: an urgent read waits in it instead of leaving at once)? */
export function batchOpen() { return _open > 0 }

/** A read joined the open batch: it stays open BATCH_TURNS more turns (client.js calls this). */
export function noteBatchJoin() { _turns = 0 }

/** A device client's flush: called once the batch closes. Returns the unregister. */
export function onBatchClose(fn) { _flushers.add(fn); return () => _flushers.delete(fn) }

function _close() {
  _open = 0
  _turns = 0
  _total = 0
  for (const f of [..._flushers]) { try { f() } catch { /* one client's flush never stops another's */ } }
}

function _turn() {
  if (_open <= 0) return
  _turns++
  _total++
  if (_turns >= BATCH_TURNS || _total >= BATCH_TURNS_MAX) { _close(); return }
  queueMicrotask(_turn)
}

/**
 * Run `fn` with the device client's urgent reads held in one batch (see the header), and return what it returns. A throw
 * in `fn` is rethrown after the batch is set to close (it still closes). Nested calls share the one batch.
 */
export function batchDeviceReads(fn) {
  const first = _open === 0
  _open++
  if (first) { _turns = 0; _total = 0 }
  try { return fn() } finally {
    if (first) queueMicrotask(_turn)
  }
}

/**
 * What the member is typing now (see the header): `top` the text's first name (read urgently, named), `others` the text's
 * other completions, `ahead` the name they are most likely still typing (typedLocal typedPredicted). null: the search closed.
 * `owner` (optional): who tells it (one chart's typed lane); a null from another owner than the one typing changes nothing
 * (every chart of a board ends its lane when its symbol moves, typing or not).
 */
export function noteTypedNames(t, owner = null) {
  if (t == null) {
    if (_typed == null) return
    if (owner != null && _typed.owner != null && _typed.owner !== owner) return
    _typed = null
  } else {
    const top = _up(t.top)
    const ahead = _up(t.ahead)
    const others = new Set((Array.isArray(t.others) ? t.others : []).map(_up).filter((s) => s && s !== top && s !== ahead))
    // (another chart's search began typing: a new session, its names its own)
    const seen = _typed && (owner == null || _typed.owner == null || _typed.owner === owner) ? _typed.seen : new Set()
    if (top) seen.add(top)
    if (ahead) seen.add(ahead)
    for (const s of others) seen.add(s)
    if (seen.size > 256) seen.delete(seen.values().next().value)
    _typed = { top, others, ahead, seen, owner }
  }
  for (const f of [..._typedListeners]) { try { f() } catch { /* a hint only */ } }
}

/** A device client's listener for every noteTypedNames (it releases what is no longer held back). Returns the unregister. */
export function onTypedNames(fn) { _typedListeners.add(fn); return () => _typedListeners.delete(fn) }

/**
 * May the answer of a read of `sym` wait for an idle page? Only while a search is typing, only for a name of that typing
 * session (`seen`: a top it had, or a completion it listed) that is NOT what it is on now (its top, or its guess).
 */
export function answerMayWait(sym) {
  const t = _typed
  if (!t) return false
  const S = _up(sym)
  if (!S || S === t.top || S === t.ahead) return false
  return t.seen.has(S)
}

/** Tests only. */
export function _resetReadSchedule() {
  _open = 0; _turns = 0; _total = 0; _typed = null
  _flushers.clear(); _typedListeners.clear()
}
