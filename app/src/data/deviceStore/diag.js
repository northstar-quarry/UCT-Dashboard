// app/src/data/deviceStore/diag.js — did a switch's first paint come from the device copy, and if not, why?
//
// One record per symbol switch, written by the handoff at its commit (hooks/useSymbolHandoff.js) while the
// device store is switched on, so an on/off timing can say whether the device ran at all:
//   { sym, tf, at, outcome, painted, reason, why }
//     at       performance.now() of the commit (the page clock the proofs key on): the switch's DECISION
//     shown    (2026-12-09) performance.now() when the chart was SHOWN: after its panes' columns (COLUMNS_WAIT_MS) and its
//              linked group's round, so `shown - at` is what those held it. null: never shown (left, or a newer symbol
//              took the round first)
//     painted  what the chart's first frame is built from: 'device' | 'server' | another store source | 'none'
//     reason   the device rule's verdict (barStore/prefetch.deviceVerdict): 'paints' ('quiet': shown by the quiet-daily rule), or
//              the rule that refused
//     why      when the device copy was not the paint, the WORKER's rule (engine.why, asynchronously):
//              'ok' (also the seed alone while nothing newer exists: engine._seedOnlyWhy) | 'seed-only:<overlay rule>' | seed-short | no-file | missing | split | bad | no-engine | no-client
//              | no-ext-file; a symbol the EXT pack holds reads the same rule behind 'ext:' ('ext:seed-only:minute')
//     pack     which file holds the symbol (packOfWhy, from the worker's rule; asked for a device paint too):
//              'main' | 'ext' | 'missing' (a main pack is held, the symbol is in neither) | 'no-ext-file' (not in the
//              main pack, and no ext pack of the timeframe is held) | null (no file, no engine, or not known)
//     pre      the device rule's verdict the LAST time the switch asked it while no server answer held the key
//              (null: it never waited, or the answer was already there). `reason` is taken at the commit, after
//              the answer of a switch that waited, where it can only read 'held:rest'; `pre` is why it waited.
//     lag      (2026-12-08) the live overlay's age at the commit: wall seconds since its `through` (the end of the newest
//              minute frame applied, the one value every device copy of today carries), asked of the leader
//              asynchronously (workerCore liveTiming). null: no minute applied yet (the feed not started, or still in
//              its catch-up's first frames), or no store. A not-fresh refusal with a lag past 120 s is the overlay
//              BEHIND, not the copy's own rule.
//     route    (2026-12-09) the switch's route (useSymbolHandoff sameTaskRoute): 'now' | 'flip-wait' | 'daily-hold' | 'prepare' |
//              'econ', or null (the key handler's same-task show: showDecided)
//     wait     (2026-12-09) the await the intraday prepare still sat on at the commit (barStore/prefetch prepareWaitOf):
//              {on: 'hydrate' | 'race' | 'roll' | 'join' | 'full-ask', ms, answered}, null when it had reported. A 'hang'
//              (HANDOFF_HANG_MS, 4 s) commits while the prepare waits: this names the await it sat on.
//              (2026-12-14) `ms` is the AGE of that await, never a request's time; `asking` names the key's requests in
//              flight then ('full' | 'since' | 'to', the slot's first: 'full|since' = a since= tail beside a full read;
//              'staging' = a full answer of a new history waiting for its deeper `to=` windows), and `settledBy` /
//              `settledMs` what settled the prepare's race once it has (see `settle`)
//     settle   (2026-12-14) what settled the intraday prepare's race, {by, ms, held}, also after the prepare reported
//              (barStore/prefetch prepareSettledOf): `by` 'since' | 'full' | 'to' | 'full+to' | 'full+history' (an answer
//              of that kind settled it), 'local' | 'device' | 'lake' (a copy that paints), 'none'; `held` true when the held
//              copy won, that answer proving it current and covering the view while the switch's own request may still be
//              out; `ms` from the race's start. null: no intraday prepare raced
//     ops      (2026-12-09) what the worker still owed the page (client.pendingOps): {sent: [{op, sym, tf, ms, pos}], sentN,
//              waiting, mine}; `pos` 0 is the oldest message sent, `mine` the position of this switch's own read (null: none)
//     rt       (2026-12-19) where this chart's own device reads of the last 5 s spent their time (client.opTimes): a list,
//              oldest first, of {op, sym, tf, u, n, bg, at, q, sv, open, read, out, dl, cont, tot, pc}; null: none
//     join     (2026-12-10) what became of the device copies just offered to this chart's key (persist.deviceTrailOf): a list,
//              oldest first, of {ago, why, vouched, through, last, tail, dev}; null: none in the last 5 s
//     bars     (2026-12-10) the bars the page's store held at the commit: {held (a chart or a pin on them: no budget may drop
//              them), idle, keys, budget} (barStore/prefetch barsNow): `held` past `budget` drops every idle copy at once
//     hold     (2026-12-10) of a 'hang' or 'chain' on the 'prepare' route: what kept its rows off the screen (useSymbolHandoff
//              holdReason): 'unreported' (see `wait`) | 'short:<rows>/<need>' | 'behind:<rule>' (prefetch.newestBarWhy:
//              no-proof | proof-short | open | gap | active | printing | reread | unanswered). (2026-12-19) Any other
//              'prepare' record: 'prep:<prep>' (below). null otherwise
//     prep     (2026-12-19) of every 'prepare' route: why the switch went to the intraday prepare, read when its route was
//              decided (useSymbolHandoff prepWhy): 'behind:<rule>' | 'empty' | 'short:<rows>/<need>:whole=<proof>' (the
//              rows the view draws, and prefetch.wholeSeriesWhy: 'yes' | 'no(from=..,first=..,src=..,rth=0|1)')
//     quiet    (2026-12-29) of a D / W / M press on a ticker the device holds no candle of today for: what the quiet-daily rule says
//              (barStore/quietDaily.js), taken before the server's answer: {day, word (the day the device says the server holds
//              no row of, or null), age (s since the copy's `through`), price: 'open' | 'no-open' | 'closed' | 'left-out' | 'old' |
//              'none', pack: 'has' | 'lacks' | 'none', last (the copy's newest day), whole (the day the
//              build named the copy whole through, or null), byWord / byTwo (would the word alone / the word
//              and a second witness have shown it), mode (the switch: 'off' | 'two' | 'word'), src (the entry's source), bar, at (epoch ms), wrong (true: the
//              server's answer proved the word false; null: no answer yet), answer: {last, bar, ms}}; null: not such a press
//     outcome  'hang': its own HANDOFF_HANG_MS passed; 'chain' (2026-12-09): forced earlier by the bound of a run of requests
//              this chart left unshown (useSymbolHandoff, handoffBudget CHAIN_MIN_OWN_MS)
//              'left' (2026-12-09): the switch was left (a newer symbol, unmount) before it committed: painted 'none', no
//              worker question asked for it
// Read in the page as window.__uctDeviceDiag.log() (the proofs: uct-desktop scripts/proofs), and the feed's own timing as
// window.__uctDeviceDiag.liveTiming() (a promise: when the feed was asked and started, each catch-up in phases).
// Nothing reads it to decide anything. Bounded; lazy (the handoff is chart code, never on the first-open closure).
//
// ⭐ FOR A TESTER ONLY (review of #2537, L2). A record of a switch the device did not paint asks the worker for a full
// engine lookup (engine.why), and the handoff also re-asks the device rule for `pre`: worth it for a measurement,
// not for every desktop member the store is on for. So they run only when deviceDiagOn() says so:
//   'uct.deviceStore.diag' = '1'  on;   '0'  off
//   no debug key                  on only where the member switched the store on BY HAND ('uct.deviceStore' = '1':
//                                 the proofs' own setup), never for a member on the default

export const DIAG_MAX = 400
/** The debug key (see above). */
export const DEVICE_DIAG_KEY = 'uct.deviceStore.diag'
/** switch.js DEVICE_STORE_KEY (not imported: the handoff's tests mock switch.js); useSymbolHandoff.deviceDiag.test pins it. */
const SWITCH_KEY = 'uct.deviceStore'

/** Do this page's switches keep diagnostics records (see above)? Never throws. */
export function deviceDiagOn() {
  try {
    const v = localStorage.getItem(DEVICE_DIAG_KEY)
    if (v !== null) return v === '1'
    return localStorage.getItem(SWITCH_KEY) === '1'
  } catch { return false }
}
/** Which file holds a symbol, from the worker's rule (engine.why): see `pack` above. */
export function packOfWhy(why) {
  if (typeof why !== 'string' || !why) return null
  if (why.startsWith('ext:')) return 'ext'
  if (why === 'missing' || why === 'no-ext-file') return why
  if (why === 'ok' || why === 'seed-short' || why === 'split' || why === 'bad' || why.startsWith('seed-only:')) return 'main'
  return null
}
const _log = []

/** Append one switch record (kept: the newest DIAG_MAX). Returns the stored record (filled in later). */
export function noteDeviceSwitch(rec) {
  const r = { ...rec }
  _log.push(r)
  if (_log.length > DIAG_MAX) _log.splice(0, _log.length - DIAG_MAX)
  return r
}

/** A copy of the records, oldest first. */
export function deviceDiagLog() { return _log.map((r) => ({ ...r })) }

/** Forget every record. */
export function clearDeviceDiag() { _log.length = 0 }

/** window.__uctDeviceDiag = {log, clear, liveTiming}: the read path for the proofs. `liveTiming` (optional): () => Promise
 *  of the leader's feed timing (source.liveTiming), passed in so this module imports nothing. */
export function exposeDeviceDiag({ liveTiming = null } = {}) {
  // ⛔ (TERM-033) a failed ask answers `{error}` (the proof reads why), never the `null` of "no feed timing yet"
  const failed = (e) => ({ error: String(e?.message || e || 'error') })
  const lt = () => { try { return typeof liveTiming === 'function' ? Promise.resolve(liveTiming()).catch(failed) : Promise.resolve(null) } catch (e) { return Promise.resolve(failed(e)) } }
  try { if (typeof window !== 'undefined') window.__uctDeviceDiag = { log: deviceDiagLog, clear: clearDeviceDiag, liveTiming: lt } } catch { /* locked-down host */ }
}
