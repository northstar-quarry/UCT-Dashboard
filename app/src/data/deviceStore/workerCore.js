// app/src/data/deviceStore/workerCore.js — what the device store's dedicated worker does, without the
// worker: the message protocol with its page, the leader election (crossTab.js) and the leader's engine
// (engine.js). deviceStore.worker.js wires it to `self`, OPFS, Web Locks and BroadcastChannel; tests
// wire several of these "tabs" to fakes sharing one memory disk.
//
// Page → worker, correlated by `id`:
//   {id, op:'read', sym, tf}            → {id, ok, res: {t,o,h,l,c,v, build} | null}   (columns TRANSFERRED)
//   {id, op:'readMany', syms, tf}       → {id, ok, res: [cols | null, ...]}
//   {id, op:'tails', syms, tf}          → {id, ok, res: [word | null, ...] | null}   the newest candle of each copy a
//                                         readMany would answer, in a few numbers (tailWord.js); null: a leader (another
//                                         tab's, before 2026-12-29) that does not know the op
//   {id, op:'why', sym, tf}             → {id, ok, res: 'ok' | 'seed-only:<rule>' | <rule> | null}  diagnostics
//                                         (engine.why: the rule behind what 'read' answers; null: no engine yet)
//   {id, op:'info'}                     → {id, ok, res: {tfs: {...}} | null}
//   {id, op:'ds'}                       → {id, ok, res: {supported, held, noRoom, gap} | {supported: false} | null}
//   {id, op:'ingest', manifestUrl, recheck?, inView?} → {id, ok, res: {status}}   (the LEADER ingests, whichever tab asked)
//                                         status: 'started' | 'running' (one ingest at a time) | 'fresh' (a RE-CHECK
//                                         within MANIFEST_RECHECK_MIN_MS of the last manifest ask) | 'no-room' (M5;
//                                         P5: only while the room is still short at this ask)
//                                         inView: the timeframes of the page's charts on screen (the FIRST SEED,
//                                         DOWNLOAD_JITTER_MS); an ask without it changes nothing of an ingest
//                                         morning: 'order' | 'start' (MORNING FIRST, below): the at-once files in screen
//                                         order; ifExpired: an early ask, answered 'serves' (no ingest) unless a held
//                                         main file no longer serves
//                                         inViewEth: the timeframes of which a chart on screen reads the
//                                         extended-hours copy (with `morning` only)
//                                         extView: the page's view shows extended hours (with `morning` only)
//   `skew` on any ask (2026-12-08): the page's server time minus its clock (lib/serverClock.serverSkewMs), when known;
//                                         the leader keeps the newest and reads the server's time with it (`clock`)
//   `urgent: true` on a read: the page's URGENT lane (the member's own ask, client.js TWO LANES); only such a read
//                                         pauses a pack download (DOWNLOAD_QUIET_MS)
//   `ext: false` on a read / readMany / why / ingest: this page's browser switched the EXT packs off (client.js
//                                         EXT_PACKS_KEY): the read looks only in the main pack, the ingest asks for none
//   {id, op:'live', visible}            → {id, ok, res: {status}}   TODAY's bars (liveFeed.js): the LEADER
//                                         starts the minute-frame feed once (after the seed's ingest when
//                                         one is running), and every call reports the app's visibility
//                                         `atOpen: true` (client.js, at page open): a seed that serves starts the
//                                         feed NOW (FEED_AT_OPEN below)
//                                         `openedAt` / `sentAt` (wall ms): the page's navigation start and when it sent
//                                         the ask (diagnostics only: liveTiming)
//   {id, op:'liveTiming'}               → {id, ok, res: {through, day, gate, catchUps, urgentAtYield} | null}  diagnostics
//                                         (2026-12-08): when the feed was asked and started, the consumer's timed
//                                         catch-ups (lib/minuteFrames/consumer.js), the overlay's `through` now, and how
//                                         many replay slices yielded with an urgent read in flight (FEED_AT_OPEN below)
//   `urgent: true` on a read: the member's own ask (client.js TWO LANES); the feed's replay yields every slice (a new
//                                         task) and never waits on such a read's I/O (FEED_AT_OPEN below)
// Worker → page, unsolicited:
//   {type:'status', role, supported, info}      this worker became the leader (and opened the files)
//   {type:'event', event:{type:'gen', tf, build}} a new generation of `tf` was committed (any tab)
// Leader's worker → every page of the site, on a BroadcastChannel of its own (lib/minuteFrames/applied.js):
//   {type:'minute-applied', day, hhmm, seq, minute}   the feed applied a minute it read AS ITS OWN MINUTE FILE, so
//                                         that file is in the browser's HTTP cache now. Nothing here reads it; the
//                                         bar store's page-side minute feed does (data/barStore/minuteFeed.js).

import { createDeviceEngine, v2Overlay } from './engine'
import { createCrossTab } from './crossTab'
import { createLiveOverlay } from './live'
import { createLiveFeed } from './liveFeed'
import { createDayKeep, KEEP_FILE } from '../../lib/minuteFrames/dayKeep'
import { jitterMoment } from './jitterKeep'
import { workerServesTf, PACK_TFS, FILE_TFS, FIRST_SEED_TFS, FIRST_SEED_D, IN_VIEW_TFS, EXT_TFS, ETH_TFS, extSlot, ethSlot, isExtSlot, isEthSlot, tfOfSlot } from './tfs'
import { MINUTE_APPLIED_CHANNEL, appliedSignal } from '../../lib/minuteFrames/applied'
import { OFFSET_MAX_MS } from '../../lib/serverClock'
import { SUCCESSOR_RECHECK_MS, successorDue } from './successor'
import { createPieceFetcher } from './piece'
import { tailWordOf } from './tailWord'

/**
 * ⭐ A LONG-LIVED PAGE RE-CHECKS THE SEED (review of #2537, M2). Each page asks for an ingest when it loads, and while
 * it stays open and visible it asks again every client.RECHECK_MS (30 min) with `recheck: true`. Every tab asks, the
 * leader answers: a RE-CHECK fetches the manifest at most once per this long, whichever tab asked (a page load's own
 * ask always goes, as it always did). The manifest is served `private, max-age=60` by the edge, so asks this far
 * apart never lean on a stale copy; and the leader runs one ingest at a time.
 * ⭐ NO FEED FOR A SEED THE SPLIT GUARD REFUSES (M2). Past its as-of session plus the one a split list vouches for,
 * every read of a held seed answers null; the minute feed would poll for nothing and its overlay grow for nothing.
 * The feed stops then (its overlay cleared), on the next visibility report or ingest, and starts again once a seed
 * that serves lands (engine.serves).
 * ⭐ NO ROOM (M5): while the engine's "no room" marker stands, an ingest asks NOTHING, not even the manifest.
 * ⭐ ...ONLY WHILE THE ROOM IS SHORT (P5, 2026-12-12): each ask the marker would stop first measures the room again
 * (engine.recheckRoom, no network); room back, the marker goes and this ask reads the manifest as any other.
 */
export const MANIFEST_RECHECK_MIN_MS = 25 * 60_000
/**
 * ⭐ THE DOWNLOAD START IS JITTERED (2026-11-28, owner ruling for the full-depth daily pack: "jitter only the START of
 * each browser's background download, e.g. 0-10 minutes after first paint + idle, so it never competes with a chart's
 * own requests"). When the manifest names a build this browser does not hold for some timeframe (a first seed, the
 * nightly delta, a full pack), the leader waits a uniformly random 0..DOWNLOAD_JITTER_MS before the first byte. 500
 * members opening the app at the bell then spread their downloads over ten minutes instead of starting together, and
 * the member's own first charting minutes keep the connection. Nothing else waits: reads keep serving the held
 * generation, the minute feed starts on a seed that serves (`_live`), and a manifest that names nothing new waits for
 * nothing. ⭐ (2026-12-26) THE MOMENT IS KEPT PER BUILD (jitterKeep.js): a page that reloads during the wait waits only for
 * what is left of it, and once it has passed nothing of that build waits again. (It was drawn again on every page load,
 * so a member who reloaded kept pushing the download back: rig c-d5t, PR #6536.) The next build draws a new one.
 * The worker entry (deviceStore.worker.js) passes it; a core made without `jitterMs` (the tests' fakes) waits nothing.
 * ⭐ ONE EXCEPTION, THE FIRST SEED OF A TIMEFRAME ON SCREEN (2026-12-04). A new browser held no device copy at all for up
 * to ten minutes (measured: zero files after 480 s on the charts page, every switch 'no-file'), the member's first
 * impression. So a timeframe a page names as on screen (the ask's `inView`), that may (tfs.FIRST_SEED_TFS: not D,
 * the ~147 MB pack this ruling was made for; D's own rule is below) and of which this browser holds NO generation, is downloaded at once,
 * before the wait, one at a time in ingest order, under every rule of any other download (room, backoff, "no room").
 * A page that names one while the ingest waits out its jitter wakes it for that timeframe (no second ingest; after the
 * wait it is too late: the rest is already downloading, in order). Everything else waits as ruled: the other
 * timeframes' first packs, D, and every delta or new build of a timeframe already held, on screen or not. The packs
 * are immutable build URLs the edge serves from R2 or its own copy (edge/bars-edge-router/seed.js): no download here
 * reaches the web pod. A page turns it off by sending no `inView` (client.js FIRST_SEED_NOW_KEY).
 * ⭐ ...AND ITS EXT PACK WITH IT (2026-12-04, tfs.EXT_TFS). The main pack of a timeframe holds the cap universe; the other
 * ~9,800 symbols of the build are its ext pack, and a new member typing one of those would still wait the jitter for it.
 * So a timeframe named as on screen whose EXT pack this browser holds no generation of gets it at once too: after the
 * main packs of the first seed (engine.ingestAll: every main file before any ext pack), only beside a main pack of the
 * manifest's build (a held main pack of an older build waits its jitter as ruled, and the ext pack with it), never D's.
 * The same edge-only files, the same one-at-a-time ingest.
 * ⭐ THE SECOND EXCEPTION, A HELD COPY THAT NO LONGER SERVES (2026-12-05). Measured on production with a returning
 * browser profile: 125 of 125 first visits read the network, 48 of them 'split'. The profile held the build before the
 * manifest's, as every member does on the first visit of a day (last night's build was published while they were
 * away): a copy as of the session BEFORE yesterday's passes the split guard for no symbol (engine `expired`), so the
 * device answered nothing while its successor, a delta of tens of KB, waited out the jitter. "Reads keep serving the
 * held generation" above is the jitter's premise, and it does not hold for such a copy. So a held file that has
 * expired is downloaded at once when the manifest offers a DELTA from the build held (any file: D, W, M and the ext
 * packs too), and, with no delta, when its timeframe is named as on screen and may first-seed (FIRST_SEED_TFS; its ext
 * pack with it). A full D pack still waits, as ruled. A held copy that still serves waits the jitter as before.
 * ⭐ THE THIRD, A W / M PACK BESIDE ANOTHER BUILD'S D (2026-12-15). A W / M exceptions pack answers only beside a D copy of
 * its own build (resample.composeServed `wm-other-build`: it is proven against that build's D bytes). The ticker sweep of
 * 2026-12-15 16:32Z opened on a profile holding D of build 20261215T0754Z (taken at 08:48Z from a manifest that named no
 * W / M yet: ffseed_preopen's republish) and W / M of 20261215T0238Z: the manifest now named 0754Z's W / M, and they
 * waited out the jitter and the pauses while charts were read, committed at 16:36:24Z, and 14 W / M switches went to the
 * server meanwhile (every one `wm-other-build`, none after). Such a held W / M serves nothing, so it is "a held copy that
 * no longer serves": with D held at the manifest's build, its W / M (no delta: an exceptions pack is rebuilt whole) is
 * downloaded at once when named as on screen, under the second exception's rule. One of an older D waits as before (the
 * new W / M would answer only once that D lands).
 * ⭐ D, ON A DEVICE THAT HOLDS NONE (2026-12-13, tfs.FIRST_SEED_D). A new device's D / W / M charts all read the network
 * until D lands (W / M packs answer only beside it), and D waited its jitter: held at 543 s in a fresh-profile run on
 * production, every other pack by 78 s. So D named on screen (the page names it for a D, W or M chart), with NO generation
 * of D held, is first-seeded too: LAST, once no smaller first seed is due, and only the main pack (xD waits the jitter).
 * While it downloads, an ask naming a smaller first seed that is due ABORTS it (`dSeed`): what arrived stays on disk
 * (engine .prog), the small one goes, and D resumes from those bytes. So an intraday first seed never waits on D. A HELD
 * D (any build, expired or not) waits the jitter as ruled, unless a delta from it is offered (the exception above).
 * ⭐ THE FOURTH, AN EXPIRED D ON SCREEN WITH NO DELTA FROM IT (2026-12-19, DT1; coordinator ruling for the owner, narrowed
 * after review). A device back after days away (measured on the desktop app: held build 12-07, manifest 12-19, no delta
 * from it) holds a D that serves NOTHING (engine `expired`), so every daily chart read the network while the re-download
 * waited out the jitter, and a session shorter than the jitter never refreshed it. When the page names D ON SCREEN (so
 * FIRST_SEED_NOW_KEY / FIRST_SEED_D_KEY switch it off with the rest) such a D is taken after a SHORT jitter of its own
 * (EXPIRED_D_JITTER_MS), LAST (after every smaller first seed), and ABORTED by any smaller download that becomes due,
 * resuming from its bytes on disk, exactly as D's first seed (`dSeed`). NOT for D off screen: an expired held D is the
 * normal morning state, and a night whose D delta failed would otherwise send every member's full D at the bell, the herd
 * the 11-28 ruling prevents (the off-screen D waits DOWNLOAD_JITTER_MS as ruled). Not xD; not W / M (their packs never
 * have a delta, so they would skip the jitter every morning). The page's EXPIRED_D_NOW_KEY = '0' turns it off.
 * ⭐ MORNING FIRST (2026-12-29; OFF unless the asking page's switch says so: morningFirst.js, the ask's `morning`). The
 * files the exceptions above take AT ONCE went in the engine's fixed order (tfs.SLOTS: D, 5, 60, 15, 30, 1, W, M, then
 * the ext packs), one at a time, and a nightly delta is no patch: the engine rebuilds and re-reads the whole pack. So a
 * returning browser, whose every held copy is expired (the normal morning state above), rebuilt the 147 MB D first while
 * the 5-minute chart on screen read the server, and the extended-hours copy of that chart came after the whole main
 * pass. With the switch on they go ONE FILE A TURN, picked again each turn (a timeframe named meanwhile moves up), in the
 * order of WHAT CAN PAINT FOR THIS MEMBER FIRST (review of #6720, 5). The page says which view it shows (`extView`): under
 * an extended view a regular 1 / 5 / 15 / 30-minute copy cannot paint at all (prefetch.deviceRefusalOf 'ext-hours'), so
 * there D goes ahead of every intraday pack, and the extended copies (on a browser that keeps them) ahead of the regular
 * ones. In a regular view:
 *   1. the extended-hours copy (`e<tf>`) a chart on screen READS (the asks' `inViewEth`), when the page's ask says this
 *      browser keeps those copies (`eth: true`), one is HELD and it no longer serves: never a first download of them
 *      (ethFirst.js spreads those), and never for a browser that merely still holds a file
 *   2. the intraday timeframes on screen, then D if a daily chart is on screen, then W / M on screen (they answer only
 *      beside that D)
 *   3. the ext packs of the intraday timeframes on screen
 *   4. the other intraday timeframes, then D, then the other ext packs, xD, and a W / M pack not on screen
 *   5. a file that failed once, asked once more (FIRST_SEED_RETRY_MS) after everything else instead of before it
 * Under an EXTENDED view: 1 as above; then D, W / M on screen and xD (they paint in either view); then the OTHER
 * extended-hours copies held and expired (a browser that keeps them); then the regular intraday packs and their ext
 * packs; a W / M pack not on screen; a failed file last. A browser that keeps no extended copies (today's default
 * member) so takes D first: nothing intraday can paint for it from the device.
 * ⛔ ONLY THE ORDER. Which files are taken at once is `smallFirst`'s list, unchanged; every one still goes through
 * engine.ingestAll / ingestEth with its room rule, backoff and "no room"; an ext pack still waits for its main pack
 * of the same build; nothing about which copy may ANSWER changes (the split guard is the engine's). The first call of
 * the ordered pass is engine.ingestAll with NO file: the main pass's own opening (the room re-check, the disk floor,
 * this manifest's split list), so no download of the ingest comes before it, the `e` copy's included.
 * ⭐ ...AND THE EARLY ASK (`ifExpired`, the switch at 'start'): a page may ask before its first chart paint; that ask
 * starts an ingest only when a held main file no longer serves, else it is answered 'serves' and nothing begins.
 */
export const DOWNLOAD_JITTER_MS = 10 * 60_000
/**
 * ⭐ MORNING FIRST (see above): the slots `only` (main: '5', 'D', 'W'; ext: 'x5', 'xD'; an extended-hours copy that may
 * go ahead: 'e5') in the order of what can PAINT first, given the timeframes on screen (`onScreen`, a Set of timeframes
 * a regular copy of which a chart reads), the slots that failed once (`failedOnce`) and the asking page's view: `eth`,
 * the timeframes of which a chart reads the extended-hours copy, and `ext`, the view shows extended hours (a regular
 * intraday copy cannot paint there). By rank, then in the order given (the engine's own):
 *        a regular view                                 an extended view
 *   0    the `e` copy a chart on screen reads           the same
 *   1    an intraday timeframe on screen                the same (the page names one only where its copy can paint)
 *   2    D, a daily chart on screen                     D, always: it paints in either view
 *   3    W / M on screen (beside that D)                the same
 *   4    the ext pack of 1                              the ext pack of 1, and xD
 *   5    another intraday timeframe                     another `e` copy (held, expired: workerCore `_ethDue`)
 *   6    D, no daily chart on screen                    a regular intraday timeframe
 *   7    the ext pack of 5                              the ext pack of 6
 *   8    xD                                             -
 *   9    a W / M pack not on screen                     the same
 *   99   a slot that failed once (asked once more, last)
 * Pure: it orders, it never adds or drops a slot.
 */
export function screenOrder(only, onScreen, failedOnce = new Set(), { eth = new Set(), ext = false } = {}) {
  const rank = (slot) => {
    if (failedOnce.has(slot)) return 99
    if (isEthSlot(slot)) return eth.has(slot.slice(1)) ? 0 : 5
    const x = isExtSlot(slot)
    const tf = tfOfSlot(slot)
    const on = onScreen.has(tf)
    if (PACK_TFS.includes(tf)) return on ? 3 : 9
    if (tf === FIRST_SEED_D) return x ? (ext ? 4 : 8) : (on || ext ? 2 : 6)
    if (!x) return on ? 1 : (ext ? 6 : 5)
    return on ? 4 : 7
  }
  return only.map((slot, i) => [rank(slot), i, slot]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((r) => r[2])
}
/** The fourth exception's own short jitter (see above): its start is spread over this, not DOWNLOAD_JITTER_MS. */
export const EXPIRED_D_JITTER_MS = 60_000
/** ⭐ (2026-12-26) A FIRST SEED THAT FAILED IS ASKED ONCE MORE in the same ingest, this long after (the engine already asks
 *  again within its own ingest after a stall or a short body: engine DOWNLOAD_RETRIES; this is for any other failure, a
 *  5xx or a connection reset). Before, the slot was `tried` and fell to the jitter, and a reload that named it no longer
 *  (a chart moved) left the timeframe on screen with no device copy for up to ten minutes. */
export const FIRST_SEED_RETRY_MS = 5_000
/** ⭐ (2026-12-26) The manifest's answer (and its body) within this long, or the ingest ends with an error: a hung manifest
 *  request held the leader's ONE ingest, and with it every download, until a reload. */
export const MANIFEST_TIMEOUT_MS = 30_000

/**
 * ⭐ (2026-12-08, owner: "users have all of it ideally, but make sure they have the space and can handle it on their PCs")
 * DEFAULT = EVERYTHING: every browser takes the main packs and every ext pack. A slow link only spreads the download out
 * (one file at a time, `priority: 'low'`, paused while the member reads charts, resumed across page loads); it never
 * takes a pack away. SAVE_DATA: the member's own Data Saver (`navigator.connection.saveData`, read in this worker at
 * EVERY ingest: Chromium browsers and the desktop app expose it, Firefox and Safari do not) asks for the main packs
 * only: no ext pack is downloaded (nor removed: one already held keeps serving). Data Saver off again: the next ingest (a
 * page load, or the 30 min re-check) brings the rest. `info`.space.extOff says 'save-data' meanwhile. Main is never
 * held back. DOWNLOAD_QUIET_MS: a pack download pauses while a chart read was asked this recently (engine.js `busy`); the
 * worker entry passes it, a core made without it (the tests' fakes) never pauses.
 */
export const DOWNLOAD_QUIET_MS = 1500

/** ⭐ (2026-12-19, DIAGNOSTICS: perf/device-read-timing) THE CLOCK EVERY OP'S TIMES ARE STAMPED IN, on both sides: wall ms as
 *  `performance.timeOrigin + performance.now()` (the page's and this worker's origins differ; the sum is one clock), so a
 *  page can split one op's time into the worker's queue, its own work and the page's delivery (client.js opTimes). */
export function opClock() {
  try { return performance.timeOrigin + performance.now() } catch { return Date.now() }
}

/** The transferable buffers of a read answer (each distinct ArrayBuffer once). */
export function transferablesOf(res) {
  const out = new Set()
  const add = (c) => { if (c) for (const k of ['t', 'o', 'h', 'l', 'c', 'v']) if (c[k]?.buffer) out.add(c[k].buffer) }
  if (Array.isArray(res)) res.forEach(add); else if (res && typeof res === 'object' && res.t) add(res)
  return [...out]
}

/**
 * ⭐ (2026-12-23, readBatch) THE ANSWERS OF ONE BATCH OF `n` READS, as they settle: `settled(reply, now)`. The ones that settle
 * together go in ONE `{type:'replies', replies}` message: posted the moment the last one settles, or BATCH_STRAGGLER_MS after
 * the first of those still waiting settled (a read still out then, a piece from the edge, follows in a later message). A reply
 * with `now` (review of #6215: the name typed now) is posted ALONE at once, as a plain answer, never held for its siblings.
 * A clone that fails for a `replies` message posts each answer on its own instead (nothing is lost).
 */
export function createReplyBatcher({ post, n, setTimer = null, clearTimer = null, stragglerMs = BATCH_STRAGGLER_MS }) {
  let left = n
  const ready = []
  let timer = null
  const later = setTimer || ((fn, ms) => setTimeout(fn, ms))
  const cancel = clearTimer || ((h) => clearTimeout(h))
  const one = (r) => {
    try { post({ id: r.id, ok: r.ok, res: r.res ?? null, ...(r.tm ? { tm: r.tm } : {}), ...(r.error ? { error: r.error } : {}) }, transferablesOf(r.res)) } catch {
      try { post({ id: r.id, ok: r.ok, res: r.res ?? null, ...(r.tm ? { tm: r.tm } : {}) }) } catch { try { post({ id: r.id, ok: false, error: 'post' }) } catch { /* gone */ } }
    }
  }
  const flush = () => {
    if (timer != null) { try { cancel(timer) } catch { /* gone */ } timer = null }
    if (!ready.length) return
    const replies = ready.splice(0)
    if (replies.length === 1) { one(replies[0]); return }
    const tr = new Set()
    for (const r of replies) for (const b of transferablesOf(r.res)) tr.add(b)
    try { post({ type: 'replies', replies }, [...tr]) } catch {
      // (a clone that failed for one answer must not lose the others: each goes again on its own, untransferred)
      for (const r of replies) { try { post({ id: r.id, ok: r.ok, res: r.res, tm: r.tm }) } catch { try { post({ id: r.id, ok: false, error: 'post' }) } catch { /* gone */ } } }
    }
  }
  return (rep, now = false) => {
    left--
    if (now === true) one(rep)
    else ready.push(rep)
    if (left <= 0) { flush(); return }
    if (ready.length && timer == null) timer = later(flush, stragglerMs)
  }
}

/**
 * @param {object} o
 * @param {(msg:object, transfer?:ArrayBuffer[]) => void} o.post   to this worker's page
 * @param {object|null} o.locks
 * @param {Function|null} o.makeChannel
 * @param {() => Promise<object|null>} o.makeIO                    io.js interface, or null (unsupported)
 * @param {Function} [o.fetchFn]
 * @param {string} o.tabId
 * @param {object} [o.liveOpts]   extra createLiveFeed options (tests: `load`, `now`, `consumerOpts`)
 * @param {object} [o.engineOpts] extra createDeviceEngine options (tests: `now`)
 */
/** ⭐ (2026-12-05) THE FEED A FIRST SEED STARTS WAITS FOR A QUIET PAGE. A first seed lands seconds after a new browser's
 *  first chart, while the member is switching; starting the feed there downloads and replays the whole day so far
 *  (today.bin) under those switches. Measured on the cloud rig (first-seed A/B, 2 x 632 switches a side): the pass in
 *  which the first seed landed made 0 flips of 14 switches (12 "shadow-other-row"), painted 0.5-2 s late and left two
 *  symbols never shown; the passes before and after it matched production. So that start waits until no chart read
 *  has been asked for FEED_QUIET_MS, at most FEED_QUIET_MAX_MS (the page-load start already waits for the page's own
 *  idle: client.js, the catch-up gate). Until it runs, a read is what it was before the seed landed. */
export const FEED_QUIET_MS = 2500
/** Today's frames are kept across a reload (client.js KEEP_TODAY_KEY) only where this much is left free after them. */
export const KEEP_ROOM_BYTES = 320 * 1024 * 1024
/** A tab whose pages have not posted a skew for this long no longer counts in the median (a closed tab). */
export const SKEW_TAB_MAX_AGE_MS = 10 * 60_000
export const FEED_QUIET_MAX_MS = 90_000
/** A feed keeping extended-hours bars for the packs held, which no page has asked for by now, stops (_live). (2026-12-29)
 *  Counted from the last page that said it does not know yet (`ethWait`): the account's word comes only after a chart has
 *  painted on that page, and once stopped the day cannot be had back before its next replay (live.js setEth), so a page
 *  open for longer than this before its first chart showed no extended copy as current for the rest of the day. */
export const ETH_UNASKED_MS = 120_000
/**
 * ⭐ (2026-12-08) THE PAGE-OPEN FEED (client.js FEED_AT_OPEN_KEY). Measured on production in market hours (4 runs): the first
 * list visits that missed 60 ms were device copies refused not-fresh, all in the first ~33 s after the page opened, while the
 * same browser later painted 94 typed switches from the device. The feed's catch-up (mid-session: head.json, today.bin, the
 * replay) began only after the first chart paint, an idle period, the ingest in flight and FEED_QUIET_MS of no chart read: a
 * member who opens the page and starts clicking holds it off for as long as they click (up to FEED_QUIET_MAX_MS). So a page's
 * ask made at OPEN (`atOpen`) starts the feed at once when the seed held already serves (engine.serves): the catch-up runs
 * while the member's first charts paint, instead of after them.
 * ⭐ THE MEMBER'S OWN READ STILL GOES FIRST, task by task: the replay gives the thread back every slice (consumer.js
 * loadToday: a 0 ms timer, a new task), so a read whose message or pack-open answer is waiting runs within one slice.
 * ⛔ (2026-12-09, the RTH A/B of #4313) THE REPLAY NEVER WAITS ON A READ THAT IS WAITING ON I/O. Its yield used to also
 * hold off while any URGENT read was in flight, up to 250 ms per slice: a read in flight is almost always waiting on its
 * timeframe's or ext pack's open (I/O, not this thread), so mid-session every member click held the today.bin replay (~1 s
 * of work, ~125 slices of 8 ms) a quarter-second per slice, the overlay stayed behind the clock for seconds, and the
 * device copies were refused (the mechanism read from the code for the A/B's B side: 28 `held:rest/missing` warm records
 * against A's 2, warm 20/76 against 100/100; to be re-measured).
 * `urgentAtYield` (diagnostics) counts the slices that yielded with an urgent read in flight.
 * Unchanged: a first seed, a seed that does not serve, a hidden page and a re-sync wait as before (_startFeedWhenQuiet).
 *
 * ⭐ THE YIELD IS A TASK, NOT A TIMER (2026-12-21, `taskYield`). The replay and the drain gave the thread back with a 0 ms
 * timer, which a browser clamps to ~4 ms once timers nest: measured in Chromium on production's 12-21 day, the day
 * file's replay took 1,327 ms with it (428 ms of that the clamp, ~4.5 ms a yield) against 910 ms without, and the day
 * was drained after 4.2 s against 2.8 s. A MessageChannel message is a task like the page's own request: everything
 * queued before it (a read's message, a pack open's answer) still runs first, in the order it was queued, without the
 * wait: a message posted to the worker every 5 ms through the whole catch-up was answered in 5 ms at the median and 11
 * at the 95th percentile (timer: 3 and 9; the longest single wait 77 against 80). Every TIMER_EVERY-th yield is still
 * a timer, so work a browser runs only between timer tasks is never starved. No MessageChannel: the timer, as before.
 *
 * ⭐ THE NAMES LAST READ (2026-12-21, `_recent`). The feed's catch-up can read the day as a SNAPSHOT in part
 * (lib/minuteFrames/consumer.js): the shards of the symbols it is told come with its first request. Those are the names
 * this worker was last asked to read, the member's own asks first (the charts on screen read before the feed starts),
 * then the background warms (a list's neighbours).
 */

/** Every this-many-th yield of `taskYield` is a 0 ms timer (see the header). */
export const TIMER_EVERY = 16
/** The names `_recent` keeps (see the header). */
export const RECENT_NAMES = 96
/** (2026-12-23, readBatch) A batch's answers that settled together go in one message; the first to settle waits this long
 *  at most for the rest (a piece from the edge never holds the others: it follows in its own message). */
export const BATCH_STRAGGLER_MS = 2

/** A function that resolves in a NEW TASK (see the header: THE YIELD IS A TASK, NOT A TIMER). */
export function taskYield({ channel = typeof MessageChannel === 'function' ? () => new MessageChannel() : null, timer = (fn) => setTimeout(fn, 0), every = TIMER_EVERY } = {}) {
  let ch = null
  let n = 0
  const waiting = []
  const viaTimer = () => new Promise((resolve) => timer(resolve))
  if (!channel) return viaTimer
  return () => {
    if (++n % every === 0) return viaTimer()
    try {
      if (!ch) {
        ch = channel()
        ch.port1.onmessage = () => { const r = waiting.shift(); if (r) r() }
        ch.port1.unref?.()                       // (node: an idle channel never holds a test process open)
      }
      return new Promise((resolve) => { waiting.push(resolve); ch.port2.postMessage(0) })
    } catch { return viaTimer() }
  }
}

export function createWorkerCore({ post, locks, makeChannel, makeIO, fetchFn, tabId, timeoutMs = 300, setTimer, clearTimer, liveOpts = {}, engineOpts = {},
  now = () => Date.now(), recheckMinMs = MANIFEST_RECHECK_MIN_MS, successorMs = SUCCESSOR_RECHECK_MS, jitterMs = 0, random = Math.random,
  wait = (ms) => new Promise((resolve) => (setTimer || setTimeout)(resolve, ms)),
  feedQuietMs = FEED_QUIET_MS, feedQuietMaxMs = FEED_QUIET_MAX_MS, quietClock = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()),
  quietWait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  downloadQuietMs = 0, connection = () => (typeof navigator !== 'undefined' ? navigator.connection ?? null : null), stamp = opClock,
  yieldTask = taskYield(), manifestTimeoutMs = MANIFEST_TIMEOUT_MS, firstSeedRetryMs = FIRST_SEED_RETRY_MS } = {}) {
  let engine = null
  let disk = null            // the engine's files (io.js), the leader's
  let ready = null
  let made = null            // resolves once the engine exists (a read then waits only for its timeframe's open)
  /** (2026-12-12, piece.js) the leader's fetcher of ONE symbol's window from the edge, for a page that asked `piece: true` */
  let pieces = null
  /** ...and the seed manifest this leader's ingest read last ({at, m}), so a piece reads no second manifest while fresh */
  let seedSeen = null
  let ingesting = null
  let jittering = false      // the ingest in flight is waiting out its download jitter (DOWNLOAD_JITTER_MS)
  let lastJitterMs = null    // the last wait drawn (diagnostics: `info`)
  let jitterUntil = null     // ...and the moment it ends (wall ms; kept per build across page loads: jitterKeep.js)
  let jitterKept = null      // ...and whether that moment came from an earlier page load
  let firstWant = new Set()  // the ingest in flight: the timeframes its asks named as on screen (the first seed)
  let wake = null            // ...and what ends its jitter wait early, for one named meanwhile
  let smallWake = null      // the expired D's short jitter, woken by a smaller first seed named (_yieldD)
  let expiredDOn = true      // this ingest's EXPIRED_D_NOW switch (the asking page's)
  let morningOn = false      // this ingest's MORNING FIRST switch (the asking page's): the at-once files in screen order
  let ethWant = new Set()    // ...the timeframes of which a chart on screen reads the EXTENDED-HOURS copy (the asks' `inViewEth`)
  let ethSaid = false        // ...and its ask said this browser keeps those copies (`eth: true`): only then may one go ahead
  let extView = false        // ...and its view shows extended hours (`extView`): what can paint there is D and the extended copies
  /** What a page's ask says of MORNING FIRST, or null (off): `word` ('order' | 'start'), (review of #6720, 3) `eth`, the
   *  timeframes of which a chart on its screen reads the extended-hours copy, and (5) `ext`: its view shows extended hours. */
  const _morningOf = (req) => (req?.morning === 'order' || req?.morning === 'start'
    ? { word: req.morning, eth: Array.isArray(req.inViewEth) ? ETH_TFS.filter((tf) => req.inViewEth.includes(tf)) : [], ext: req.extView === true }
    : null)
  let dSeed = null           // ...and D's first seed downloading now (tfs.FIRST_SEED_D): {ctl, smallDue}
  let lastIngest = null     // the last ingest's per-timeframe outcome (diagnostics: `info`)
  let feed = null            // liveFeed.js, the leader's, created on the first 'live' ask
  let overlay = null         // the feed's overlay (live.js)
  let lastManifestAt = -Infinity   // when this leader last asked the manifest (M2)
  let lastAsk = null         // (2026-12-09) the last page's ingest ask {manifestUrl, ext, eth, morning}: what a successor look re-asks
  const namedSoFar = new Set() // ...and every timeframe a page ask has named as on screen: what such an ingest orders by (MORNING FIRST)
  const ethSoFar = new Set()   // ...and every one of which a chart read the extended-hours copy
  let ethAsked = false       // ...and a page has asked (a worker that holds one keeps them before any page does)
  let ethWaitAt = -Infinity  // ...and when a page last said it does not know yet (`ethWait`: its account's word is awaited)
  let ethOn = false          // a page asked for the extended-hours packs (extHours.js): today's extended bars are kept
  let ethManifest = false    // ...and their manifest has been asked for since
  let ethLoading = false     // ...and their packs are being taken in (the feed never waits for that: _live)
  let ethNext = false        // ...or asked for while an ingest ran: theirs goes as soon as it ends
  let extOff = null          // why the last ingest asked for no ext pack: 'save-data' | 'page' (the page's switch) | null
  let appliedCh = null       // the "minute applied" channel, opened with the first minute there is to tell
  /** (2026-12-08) The feed's gate, timed (diagnostics: liveTiming). Wall ms (`now`), so a page's navigation start compares.
   *  openedAt: the page's navigation start; sentAt: the page sent its first 'live' ask; askedAt: the leader took it (after
   *  its engine opened: serve awaits `ready`); askAtOpen: that ask was the page-open one; startedAt / startedBy: the feed's
   *  start ('page-open': FEED_AT_OPEN | 'quiet': _startFeedWhenQuiet). */
  const gate = { openedAt: null, sentAt: null, askedAt: null, askAtOpen: null, startedAt: null, startedBy: null }
  let urgentBusy = 0         // URGENT reads in flight now (diagnostics only: never waited for, see the header)
  let urgentAtYield = 0      // replay slices that yielded with one in flight (diagnostics)
  /** (2026-12-19, diagnostics) a page message's request -> its times ({r, s, o, e}: see onMessage), so `serve` can stamp the
   *  op it is serving. Only this worker's own page's ops (a follower tab's request reaches serve as a clone: not here). */
  const timeOf = new WeakMap()

  /** The replay's yield (consumer.js `yieldTo`): a new task, nothing more (the header: never a wait on a read's I/O). */
  async function _yieldBehindUrgent() {
    if (urgentBusy > 0) urgentAtYield++
    await yieldTask()
  }
  /** THE NAMES LAST READ (see the header), newest first: the member's own asks ahead of the background warms. */
  const recentUrgent = []
  const recentWarm = []
  function _noteRead(req) {
    const list = req.op === 'read' && req.urgent === true ? recentUrgent : recentWarm
    for (const sym of req.op === 'read' ? [req.sym] : (req.syms || []).slice(0, RECENT_NAMES)) {
      if (typeof sym !== 'string' || !sym) continue
      const i = list.indexOf(sym)
      if (i === 0) continue
      if (i > 0) list.splice(i, 1)
      list.unshift(sym)
      if (list.length > RECENT_NAMES) list.pop()
    }
  }
  const _recent = () => [...new Set([...recentUrgent, ...recentWarm])]
  /** Start the feed (every start goes through here, so the gate's timing names what started it). */
  function _feedStart(by) {
    if (!feed || feed.running()) return
    if (gate.startedAt == null) { gate.startedAt = now(); gate.startedBy = by }
    feed.start()
  }

  let skew = 0               // the server's time minus this browser's clock: the median of the tabs' latest (ms)
  const skews = new Map()    // tab -> { k, at }: each tab's latest skew and when it came (`now`)
  let clockLast = -Infinity  // the newest time `clock` answered (never backwards once a skew is known)

  /**
   * ⭐ (2026-12-08) THE SERVER'S CLOCK, IN THE WORKER. A worker hears no answer's `Date` header of the page's, so its pages
   * post what they learned (`skew`, lib/serverClock.serverSkewMs) with every ask, and the leader reads them. The
   * minute feed asks for the minute the SERVER has published by it, and the engine's ET day (the split guard, the absent
   * list) is the server's: on a member clock 48 s fast the feed asked every minute ~41 s before it ended and retried every
   * 2 s until it existed; 48 s slow, it read each minute 48 s late, so the copy's `through` lagged the server's buckets
   * (refused by the page's rule, which reads the server's clock). Until a page knows it: 0, the member's clock, as before.
   * The local durations (the manifest re-check, the quiet page, the visibility window) keep `now` / `quietClock`.
   * ⛔ (review of #4330) NEVER A FLIP BETWEEN TABS, NEVER BACKWARDS. Every tab of the browser reads the same wall clock, so
   * their estimates differ only by their sampling noise (a Date header counts whole seconds): the skew is the MEDIAN of
   * each tab's latest (a tab silent for SKEW_TAB_MAX_AGE_MS drops out), never the newest of any tab, and the clock never
   * answers less than it did (as lib/serverClock.serverNow: before a skew is known it is the member's clock exactly, and
   * is recorded, so the first skew cannot step it back either). A step back across midnight ET was a new day twice (the
   * feed's day reset, its rollup cleared).
   */
  const clock = () => {
    const t = now() + skew
    if (t > clockLast) clockLast = t
    return skews.size ? clockLast : t
  }
  function _noteSkew(k, tab) {
    if (typeof k !== 'number' || !Number.isFinite(k) || Math.abs(k) > OFFSET_MAX_MS) return
    const at = now()
    skews.set(String(tab ?? ''), { k, at })
    for (const [t, e] of skews) if (!(at - e.at <= SKEW_TAB_MAX_AGE_MS)) skews.delete(t)
    const ks = [...skews.values()].map((e) => e.k).sort((a, b) => a - b)
    const mid = ks.length >> 1
    skew = ks.length % 2 ? ks[mid] : (ks[mid - 1] + ks[mid]) / 2
  }

  /** Tell every page of the site that a minute file is in the browser's cache (lib/minuteFrames/applied.js): only for
   *  a frame the feed read as its own minute file, never for one replayed from today.bin. It changes nothing here: the
   *  overlay already took the frame (liveFeed `onFrame`), and a channel that cannot be opened or posted to tells nobody. */
  function _announce(info) {
    const sig = appliedSignal(info)
    if (!sig || !makeChannel) return
    try {
      if (!appliedCh) appliedCh = makeChannel(MINUTE_APPLIED_CHANNEL)
      appliedCh?.postMessage(sig)
    } catch { /* nobody is told: the pages read nothing, as before this message existed */ }
  }

  /** Is any seed file held? The feed is useless without one (and a browser whose storage cannot hold
   *  one, e.g. a private window, must not poll for nothing). */
  const _seedHeld = () => !!engine && Object.keys(engine.info().tfs).length > 0
  /** ...and does the held seed still pass the split guard today (engine.serves, M2)? */
  const _seedServes = () => !!engine && engine.serves() === true
  let lastReadAt = -Infinity   // the last chart read asked (quietClock): the page is switching
  let lastUrgentAt = -Infinity // ...of those, the member's OWN (the page's urgent lane): only these pause a download
  let quietStart = null        // the one wait for a quiet page in flight
  let quietResync = false      // ...and it owes a forced replay into a new seed (a feed already running)
  /** Start the feed (or, `resync`, replay today into a new seed) once the page is quiet (FEED_QUIET_MS): every place a
   *  seed that just landed, or a page's report, would have started the day's download and replay under a switch. One
   *  wait at a time; with no chart read asked it runs at once, in the caller's own turn. */
  function _startFeedWhenQuiet({ resync = false } = {}) {
    if (resync) quietResync = true
    const run = () => {
      if (!feed) return
      if (feed.running()) { if (quietResync) { quietResync = false; feed.resync('seed', { force: true }) } }
      else if (_seedServes()) { quietResync = false; _feedStart('quiet') }
    }
    if (quietStart || !feed) return
    const t0 = quietClock()
    const quiet = () => !(quietClock() - lastReadAt < feedQuietMs) || !(quietClock() - t0 < feedQuietMaxMs)
    if (quiet()) { run(); return }
    quietStart = (async () => {
      while (!quiet()) await quietWait(Math.min(250, feedQuietMs))
    })().catch(() => {}).then(() => { quietStart = null; run() })
  }

  /** M2: a running feed for a seed the split guard now refuses for good stops, and today's overlay is dropped. */
  function _feedCheck() {
    if (!feed?.running() || _seedServes()) return
    try { feed.stop() } catch { /* stopped */ }
    try { overlay?.clear() } catch { /* cleared */ }
  }

  /** (2026-12-09, successor.js) Is tonight's build due (the held main files are older than the session whose build may be
   *  out by now)? Then the manifest is re-checked every `successorMs` instead of `recheckMinMs`. */
  function _successorDue() {
    try { return typeof engine?.heldAsof === 'function' && successorDue(engine.heldAsof(), clock()) } catch { return false }
  }
  const _recheckBound = () => (_successorDue() ? Math.min(successorMs, recheckMinMs) : recheckMinMs)

  /** ⭐ MORNING FIRST (review of #6720, 2): an ingest the leader starts ITSELF (the successor look of a page left open
   *  overnight, the extended packs' own pass) goes in the order of the newest page ask, by every timeframe named so far.
   *  Off (the newest ask said nothing): no timeframe is passed, exactly as before. */
  const _namesOfLast = () => (lastAsk?.morning ? [...namedSoFar] : null)
  const _morningOfLast = () => (lastAsk?.morning ? { ...lastAsk.morning, eth: [...ethSoFar] } : null)

  /** (2026-12-09) A visible page's report (its 60 s beat, or becoming visible): while the successor is due, the leader
   *  looks for it (a re-check, so at most once per `successorMs`; one ingest at a time; never for a hidden page). */
  function _lookForSuccessor() {
    if (!lastAsk || ingesting || !_successorDue() || now() - lastManifestAt < _recheckBound()) return
    _kickIngest(lastAsk.manifestUrl, true, _namesOfLast(), lastAsk.ext, lastAsk.eth, true, _morningOfLast()).catch(() => {})
  }

  /** A page wants the extended-hours copies: today's extended bars are kept from now on. ⛔ (2026-12-10) NOTHING IS REPLAYED
   *  FOR IT: replaying clears the day for every ticker, so no device copy was current until the day file was read again,
   *  and the page says this after its first charts are up. A worker that holds an extended pack keeps them from its start
   *  (_live); otherwise extended charts wait for the server until the day's bars next start (a page load, a regular
   *  pack's landing, a new day). */
  function _noteEth(req) {
    if (req?.ethWait === true) ethWaitAt = now()
    if (req?.eth !== true) return
    ethAsked = true
    if (ethOn) return
    ethOn = true
    overlay?.setEth(true)
  }

  /** The extended-hours packs, after everything of the main manifest: their own manifest, beside it (`eth/latest.json`). A
   *  server that publishes none answers 404: nothing. */
  // `ext`: this ingest may ask for EXT packs (the page's switch, data saver): their ext packs too (engine.ingestEth)
  async function _ingestEth(manifestUrl, ext = true) {
    const url = new URL('eth/latest.json', manifestUrl).href
    const r = await fetchFn(url, { credentials: 'same-origin', cache: 'no-cache' })
    if (!r.ok) return []
    const m = await r.json()
    if (!engine || !m || m.v !== 1 || m.kind !== 'ffseed' || m.session !== 'eth' || !m.build || !m.tfs) return []
    return engine.ingestEth(m, { base: url, ext })
  }

  /** The leader's live feed: created once, started only once a seed file is held, after any ingest in
   *  flight (so the overlay knows the seed's symbols); the app's visibility recorded on every ask. */
  /** Today's frames, kept across a page reload (lib/minuteFrames/dayKeep.js; off: what an earlier page kept goes). */
  let dayKeep = null
  /** ...given up: a bar pack is short of room (engine.js `spare`). */
  const _spareDay = () => (dayKeep ?? createDayKeep({ io: disk })).spare()
  function _dayKeep(on) {
    if (!disk) return null
    if (on !== true) { Promise.resolve(disk.remove(KEEP_FILE)).catch(() => {}); return null }
    const room = async () => {
      try {
        const pc = engine.space().disk
        if (pc && pc.free - KEEP_ROOM_BYTES < pc.floor) return false
        const e = engineOpts.estimate ? await engineOpts.estimate() : await navigator.storage.estimate()
        return !(e.quota - e.usage < KEEP_ROOM_BYTES)
      } catch { return true }
    }
    return (dayKeep = createDayKeep({ io: disk, room, yieldTo: _yieldBehindUrgent }))
  }

  function _live(visible, { atOpen = false, openedAt = null, sentAt = null, keepToday = false } = {}) {
    if (!engine) return { status: 'unsupported' }
    if (gate.askedAt == null) { gate.askedAt = now(); gate.askAtOpen = atOpen === true; gate.sentAt = Number.isFinite(sentAt) ? sentAt : null }
    if (gate.openedAt == null && Number.isFinite(openedAt)) gate.openedAt = openedAt
    if (!feed) {
      const nameOf = (sym) => engine.seedName(sym)
      if (engine.ethHeld()) ethOn = true            // (_noteEth: before the page has said so)
      overlay = createLiveOverlay({ nameOf, eth: ethOn, ethNames: () => engine.ethNames() })
      engine.attachLive(overlay)
      const consumerOpts = { yieldTo: _yieldBehindUrgent, priority: _recent, ...(liveOpts.consumerOpts || {}) }
      feed = createLiveFeed({ overlay, accept: (sym) => overlay.accept(sym), onFrame: _announce, clock, eth: () => ethOn, ethKeeps: (sym) => overlay.ethKeeps(sym), keep: _dayKeep(keepToday), ...liveOpts, consumerOpts })
    }
    feed.visible(!!visible)
    // (an extended pack is held, and no page has wanted one: the switch or the account's extended hours went off; an ask made
    // at OPEN says nothing of that: no page knows its account's word by then)
    if (ethOn && !ethAsked && atOpen !== true && gate.startedAt != null && now() - Math.max(gate.startedAt, ethWaitAt) > ETH_UNASKED_MS) { ethOn = false; overlay.setEth(false) }
    _feedCheck()
    // ⭐ FEED_AT_OPEN: the page's ask at open starts a feed whose seed serves now (a hidden page waits: its feed would not poll)
    // (its consumer loads asynchronously: nothing below, which would queue a second, quiet start behind it)
    if (atOpen === true && visible && !feed.running() && _seedServes()) { _feedStart('page-open'); return { status: 'starting' } }
    // (a seed that serves starts the feed at once while the ingest only waits out its jitter: a new build then
    // resyncs it, _kickIngest; otherwise after the ingest in flight, so the overlay knows the seed's symbols)
    if (!feed.running()) {
      if ((jittering || ethLoading) && _seedServes()) _startFeedWhenQuiet()
      else Promise.resolve(ingesting).then(() => { if (_seedServes()) _startFeedWhenQuiet() }).catch(() => {})
    }
    const out = { status: feed.running() ? 'running' : (ingesting || _seedServes() ? 'starting' : _seedHeld() ? 'seed-refused' : 'no-seed') }
    if (visible) _lookForSuccessor()   // (after the answer: what the page is told is the state it asked about)
    return out
  }

  /** ⭐ (2026-12-08) WHY IS A PACK NOT HERE: what is held (packs, bytes), the free-space verdict (engine.space: the PC's
   *  free disk where the host measured it, `diskKnown` false in every browser) and, per file the last ingest did not
   *  bring, why (its status: 'no-room' with `why` 'headroom' | 'write' | 'disk-floor' | 'main', 'backoff', 'error', ...),
   *  and `extOff` when the ingest asked for no ext pack at all ('save-data': the member's Data Saver; 'page'). */
  function _space() {
    const missing = (lastIngest || []).filter((r) => r && r.status !== 'ingested' && r.status !== 'current')
      .map((r) => ({ tf: r.tf ?? null, ext: r.ext === true, status: r.status, ...(r.why ? { why: r.why } : {}), ...(r.until !== undefined ? { until: r.until } : {}), ...(r.error ? { error: r.error } : {}) }))
    return { ...engine.space(), extOff, missing }
  }

  /** ⭐ (2026-12-08) THE SWITCH-SPEED REPORT'S `ds` FACTS (client.dsOf): the main packs held, those not held for want of
   *  room (the engine's own marker, `ingestBlocked`, or the last ingest's 'no-room'; P5: HELD ones too, whose next build
   *  cannot land: client.dsOf 'held:no-room'), and whether the minute feed has a
   *  regular-session hole today (live.js `gapRth`: the overlay then serves no intraday copy). Small on purpose: the page
   *  asks at most once a minute, and every byte of the answer is copied between threads. Field data only.
   *  ⭐ (2026-12-29) `expired`: the held ones that no longer SERVE (engine.expired: past their as-of session and the one
   *  their split list vouches for, so every read of them answers null until the night's build lands). That is the
   *  usual morning of a returning browser, and `held` alone called it ready (client.dsOf 'held:expired'). */
  function _dsFacts() {
    const tfs = engine.info().tfs
    const held = Object.keys(tfs)
    const noRoom = []
    for (const tf of FILE_TFS) {
      let blocked = false
      try { blocked = !!engine.ingestBlocked(tf) } catch { blocked = false }
      if (blocked || (lastIngest || []).some((r) => r && r.status === 'no-room' && r.ext !== true && String(r.tf) === tf)) noRoom.push(tf)
    }
    let gap = false
    try { gap = overlay?.state?.().gapRth === true } catch { gap = false }
    const expired = []
    for (const tf of held) {
      try { if (engine.expired(tf)) expired.push(tf) } catch { /* not counted */ }
    }
    return { supported: true, held, noRoom, gap, expired }
  }

  function _withBuild(cols, tf) {
    if (!cols) return null
    if (cols.piece === true) return cols   // (a piece carries its own build: engine.js _orPiece)
    cols.build = engine.buildOf(tf, cols.ext === true)
    return cols
  }

  /** The fourth exception: is the expired held D to be taken now? D named on screen, the page's switch on, D due (the
   *  manifest names a build not held, and smallFirst took no delta from it), its held copy expired, not tried yet. */
  function _expiredDDue(manifest, useExt, tried) {
    const D = FIRST_SEED_D
    if (!engine || !expiredDOn || !firstWant.has(D) || tried.has(D)) return false
    return engine.due(manifest, { ext: useExt }).includes(D) && engine.expired(D)
  }

  /** D's first seed downloading gives way to a smaller first seed now due (DOWNLOAD_JITTER_MS, D's rule): aborted, its
   *  bytes kept for the resume. Never for a timeframe held or already tried (nothing smaller due: D runs on). Also wakes
   *  the expired D's short jitter (`smallWake`), so a smaller seed named meanwhile goes first. */
  function _yieldD() {
    try { smallWake?.() } catch { /* none */ }
    try { if (dSeed && !dSeed.ctl.signal.aborted && dSeed.smallDue()) dSeed.ctl.abort() } catch { /* D runs on */ }
  }

  /** THE THIRD EXCEPTION (see the header): is `slot` a W / M pack held (`held`: engine.info()) of another build than the D
   *  held, with D held at the manifest's build? Every answer of it is refused (resample.composeServed `wm-other-build`),
   *  and the manifest's own W / M (its build: engine._entryOf) is what answers again. */
  const _wmBesideOtherD = (slot, manifest, held) => {
    const tf = tfOfSlot(slot)
    if (isExtSlot(slot) || !PACK_TFS.includes(tf) || !manifest.tfs?.[tf]) return false
    const d = held?.tfs?.D?.build
    const w = held?.tfs?.[tf]?.build
    return !!d && !!w && d === manifest.build && w !== d
  }

  /** A result of engine.ingestAll as the slot it is of ('x5' for the 5m ext pack). */
  const _slotOf = (r) => (r?.ext === true ? extSlot(String(r.tf)) : String(r?.tf))

  /** The manifest at `url` ({r, json}), its answer and its body within manifestTimeoutMs (MANIFEST_TIMEOUT_MS), else a throw
   *  (the request aborted): the ingest then ends with an error, and the next ask (a page load, the re-check) asks again. */
  async function _manifestOf(url) {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null
    let t = null
    const late = new Promise((resolve, reject) => {
      if (!(manifestTimeoutMs > 0)) return
      t = setTimeout(() => { try { ctl?.abort() } catch { /* gone */ } reject(new Error(`manifest: no answer in ${manifestTimeoutMs} ms`)) }, manifestTimeoutMs)
    })
    late.catch(() => {})
    try {
      const r = await Promise.race([fetchFn(url, { credentials: 'same-origin', cache: 'no-cache', ...(ctl ? { signal: ctl.signal } : {}) }), late])
      if (!r.ok) return { r, json: null }
      return { r, json: await Promise.race([r.json(), late]) }
    } finally { if (t != null) clearTimeout(t) }
  }

  async function _kickIngest(manifestUrl, recheck = false, inView = null, ext = true, eth = false, expiredD = true, morning = null) {
    if (!engine) return { status: 'unsupported' }
    const named = Array.isArray(inView) ? IN_VIEW_TFS.filter((tf) => inView.includes(tf)) : []
    // one ingest at a time: an ask that names timeframes on screen only tells the one in flight (it wakes a jitter wait,
    // and a D first seed downloading yields to a smaller one now due: _yieldD)
    if (ingesting && eth === true && !ethManifest) ethNext = true   // (never dropped until the next re-check, half an hour on)
    // ⭐ MORNING FIRST (review of #6720, 2): THE NEWEST ASK SAYS THE ORDER. It is kept (`lastAsk`, `namedSoFar`) for the
    // ingests the leader starts itself, and it turns an ingest in flight ON (never off: the files not yet taken go in
    // screen order from the next turn; one call of the engine's own order, once begun, is not re-ordered)
    for (const tf of named) namedSoFar.add(tf)
    for (const tf of morning?.eth || []) ethSoFar.add(tf)
    if (lastAsk) lastAsk.morning = morning
    if (ingesting) {
      if (morning) { morningOn = true; for (const tf of morning.eth) ethWant.add(tf); extView = morning.ext }
      if (eth === true) ethSaid = true
      if (named.length) { for (const tf of named) firstWant.add(tf); wake?.(); _yieldD() }
      return { status: 'running' }
    }
    if (typeof manifestUrl === 'string' && manifestUrl) lastAsk = { manifestUrl, ext, eth, morning }
    // (the first ask for the extended-hours packs goes whenever the last manifest was read: it did not ask for them)
    const firstEth = eth && !ethManifest
    if (recheck && !firstEth && now() - lastManifestAt < _recheckBound()) return { status: 'fresh' }
    // ⭐ P5 (2026-12-12): a "no room" marker whose room is back ends HERE, at this (re-)check, not days on
    // (engine.recheckRoom: the free-space measure, no network); still short, it stands and nothing is asked
    if (engine.ingestBlocked()) {
      try { await engine.recheckRoom() } catch { /* the marker stands */ }
      if (!engine) return { status: 'unsupported' }
      if (ingesting) { if (named.length) { for (const tf of named) firstWant.add(tf); wake?.(); _yieldD() } return { status: 'running' } }
    }
    const blocked = engine.ingestBlocked()
    if (blocked) { lastIngest = [blocked]; return { status: 'no-room', until: blocked.until } }
    lastManifestAt = now()
    firstWant = new Set(named)
    expiredDOn = expiredD !== false
    morningOn = !!morning
    ethWant = new Set(morning?.eth || [])
    extView = morning?.ext === true
    ethSaid = eth === true
    // this ingest may ask for EXT packs: the asking page's switch, and ⭐ DATA SAVER (SAVE_DATA above)
    let saveData = false
    try { saveData = connection()?.saveData === true } catch { saveData = false }
    const useExt = ext !== false && !saveData
    const useEth = eth === true && !saveData
    if (useEth) ethManifest = true
    extOff = ext === false ? 'page' : saveData ? 'save-data' : null
    ingesting = (async () => {
      const { r, json: manifest } = await _manifestOf(manifestUrl)
      if (!r.ok) return [{ status: 'error', error: `manifest ${r.status}` }]
      if (!manifest || manifest.v !== 1 || manifest.kind !== 'ffseed' || !manifest.build || !manifest.tfs) return [{ status: 'error', error: 'manifest shape' }]
      seedSeen = { at: now(), m: manifest }
      // ⭐ THE FIRST SEED (DOWNLOAD_JITTER_MS): each timeframe named as on screen of which NO generation is held, now,
      // each tried once per ingest (one that FAILED once more: FIRST_SEED_RETRY_MS); the feed starts on the first one that
      // serves, as after any ingest
      const first = []
      const tried = new Set()
      const retried = new Set()   // the first seeds already asked once more after a failure (FIRST_SEED_RETRY_MS)
      /** `slots` whose answer in `got` is a failure, and not asked again yet, are asked once more: true when one is. */
      const retryFailed = async (slots, got) => {
        let any = false
        for (const slot of slots) {
          if (retried.has(slot) || !got.some((r) => r?.status === 'error' && _slotOf(r) === slot)) continue
          retried.add(slot)
          tried.delete(slot)
          any = true
        }
        if (any && firstSeedRetryMs > 0) await wait(firstSeedRetryMs)
        return any
      }
      let expiredDAt = null       // the expired D's start (EXPIRED_D_JITTER_MS), drawn once per ingest
      /** The slots to first-seed now, D's own rule aside (`held`: engine.info()). */
      const smallFirst = (held) => {
        const only = []
        for (const tf of held ? FIRST_SEED_TFS : []) {
          if (!firstWant.has(tf) || !manifest.tfs[tf]) continue
          if (!tried.has(tf) && !held.tfs[tf]) only.push(tf)
          // ...and its ext pack, of which no generation is held (the engine downloads it only beside this build's main)
          const x = extSlot(tf)
          if (useExt && EXT_TFS.includes(tf) && manifest.ext?.[tf] && !tried.has(x) && !held.ext?.[tf]) only.push(x)
        }
        // ...and each held file that no longer serves (the second exception above), a W / M pack beside another build's
        // D included (the third)
        for (const slot of held ? engine.due(manifest, { ext: useExt }) : []) {
          if (tried.has(slot) || only.includes(slot) || !(engine.expired(slot) || _wmBesideOtherD(slot, manifest, held))) continue
          const x = isExtSlot(slot)
          const tf = tfOfSlot(slot)
          const delta = (x ? v2Overlay(manifest).ext?.[tf] : v2Overlay(manifest).tfs[tf])?.delta   // (the entry ingest takes)
          const byDelta = !!delta && typeof delta === 'object' && delta.base === engine.buildOf(tf, x)
          if (byDelta || (firstWant.has(tf) && FIRST_SEED_TFS.includes(tf))) only.push(slot)
        }
        return only
      }
      // ⭐ MORNING FIRST (see the header): the order of `smallFirst`'s files, and the `e` copy that goes ahead of them
      const failedOnce = new Set()   // slots that failed once in the ordered pass: asked once more, last
      const ethTried = new Set()     // timeframes whose `e` copy this ingest already took ahead
      let opened = false             // the ordered pass made the main pass's opening call (this manifest's split list)
      /** The EXTENDED-HOURS copies that may go ahead of their own pass this turn (their slots, 'e5'): HELD ones that no
       *  longer serve, not taken yet. ⛔ (review of #6720, 3) BY THE ASK, never by what the device happens to hold: only
       *  when a page's ask said this browser keeps those copies (`ethSaid`; the worker's own `ethOn` is also true for a
       *  browser that was put OUT of them and still holds a file), and then (5) the one a chart on screen reads
       *  (`ethWant`), or every one under an extended view (`extView`: there they can paint and the regular packs cannot). */
      const _ethDue = (held) => {
        if (!ethSaid || saveData || !held.eth) return []
        const out = []
        for (const tf of ETH_TFS) {
          // (engine.info lists an `e` copy under its SLOT, 'e5': tfs.tfOfSlot strips the ext packs' 'x' only)
          const slot = ethSlot(tf)
          if (!(ethWant.has(tf) || extView) || ethTried.has(tf) || !held.eth[slot]) continue
          let gone = false
          try { gone = engine.expired(slot) === true } catch { gone = false }
          if (gone) out.push(slot)
        }
        return out
      }
      /** Their manifest FOR THE COPIES THAT GO AHEAD (review of #6720, 6): read ONCE an ingest, and within the main
       *  manifest's time limit (`_manifestOf`): an answer that never comes used to stand behind the main pass, and ahead of
       *  it would hold the whole morning. Null: none (404, not theirs, no answer in time): nothing goes ahead, and their
       *  own pass asks again where it always did. */
      let ethDoc
      const _ethDocAhead = async () => {
        if (ethDoc !== undefined) return ethDoc
        ethDoc = null
        try {
          const url = new URL('eth/latest.json', manifestUrl).href
          const { r, json: m } = await _manifestOf(url)
          if (r.ok && m && m.v === 1 && m.kind === 'ffseed' && m.session === 'eth' && m.build && m.tfs) ethDoc = { url, m }
        } catch { ethDoc = null }
        return ethDoc
      }
      const seedFirst = async () => {
        for (;;) {
          const held = engine ? engine.info() : null
          if (!held) return
          const only = smallFirst(held)
          const ahead = morningOn ? _ethDue(held) : []
          if (morningOn && (ahead.length || only.length)) {
            // the main pass's opening, once, with no file, before any download: the room re-check, the disk floor and
            // THIS manifest's split list (engine.ingestAll's first lines)
            if (!opened) {
              opened = true
              try { await engine.ingestAll(manifest, { base: manifestUrl, only: [], ext: useExt }) } catch { /* the first file's own call says */ }
              continue
            }
            const slot = screenOrder([...only, ...ahead], firstWant, failedOnce, { eth: ethWant, ext: extView })[0]
            if (isEthSlot(slot)) {
              const tf = slot.slice(1)
              ethTried.add(tf)
              ethLoading = true
              try {
                // that timeframe's copy ALONE, never an ext one: their manifest narrowed to it, `ext` off (no `y` file, no drop)
                const doc = await _ethDocAhead()
                if (doc?.m.tfs[tf] && engine) first.push(...await engine.ingestEth({ ...doc.m, tfs: { [tf]: doc.m.tfs[tf] } }, { base: doc.url, ext: false }))
              } catch { /* the extended pass asks again */ } finally { ethLoading = false }
              // (re-check of #6720, 3) ...and the feed starts after it, as after every other file: in the session a copy
              // answers only with today's bars, so the copy taken first was refused until D had landed
              _startFeedWhenQuiet()
              continue
            }
            if (failedOnce.has(slot) && firstSeedRetryMs > 0) await wait(firstSeedRetryMs)
            tried.add(slot)
            const got = await engine.ingestAll(manifest, { base: manifestUrl, only: [slot], ext: useExt })
            first.push(...got)
            _startFeedWhenQuiet()
            if (!retried.has(slot) && got.some((r) => r?.status === 'error' && _slotOf(r) === slot)) {
              retried.add(slot)
              tried.delete(slot)
              failedOnce.add(slot)
            }
            continue
          }
          if (only.length) {
            for (const slot of only) tried.add(slot)
            const got = await engine.ingestAll(manifest, { base: manifestUrl, only, ext: useExt })
            first.push(...got)
            _startFeedWhenQuiet()
            await retryFailed(only, got)
            continue
          }
          // ⭐ D, LAST (tfs.FIRST_SEED_D): named on screen, NO generation of it held, nothing smaller due. Main pack only.
          // ⭐ ...else an EXPIRED held D / xD / W / M with no delta from it (the fourth exception), the same way
          const D = FIRST_SEED_D
          const firstD = firstWant.has(D) && !tried.has(D) && !held.tfs[D] && !!manifest.tfs[D]
          if (!firstD && !_expiredDDue(manifest, useExt, tried)) return
          if (!firstD) {
            // ...the expired one after its own short jitter, once per ingest; a smaller seed named meanwhile goes first
            if (expiredDAt == null) {
              let r = 0
              try { r = Number(random()) } catch { r = 0 }
              expiredDAt = now() + Math.floor(Math.min(1, Math.max(0, Number.isFinite(r) ? r : 0)) * EXPIRED_D_JITTER_MS)
            }
            const left = expiredDAt - now()
            if (left > 0) {
              let over = false
              const woken = new Promise((resolve) => { smallWake = resolve })
              await Promise.race([Promise.resolve(wait(left)).then(() => { over = true }), woken])
              smallWake = null
              if (!over) continue
              expiredDAt = now()
            }
          }
          const slot = D
          tried.add(slot)
          const ctl = typeof AbortController === 'function' ? new AbortController() : null
          // (an ask naming a smaller first seed that is due aborts it: _yieldD)
          dSeed = ctl ? { ctl, smallDue: () => { const h = engine ? engine.info() : null; return !!h && smallFirst(h).length > 0 } } : null
          let out
          try { out = await engine.ingestAll(manifest, { base: manifestUrl, only: [slot], ext: useExt, ...(ctl ? { signal: ctl.signal } : {}) }) } finally { dSeed = null }
          // yielded: its bytes stay on disk (engine .prog); the smaller ones go, then this one again, resuming from them
          const isIt = (r) => r?.tf === tfOfSlot(slot) && (r.ext === true) === isExtSlot(slot) && r.status === 'ingested'
          if (ctl?.signal.aborted && !out.some(isIt)) { tried.delete(slot); continue }
          first.push(...out)
          _startFeedWhenQuiet()
          await retryFailed([slot], out)
        }
      }
      await seedFirst()
      // a download is due (some timeframe's build is not held): its start is jittered (DOWNLOAD_JITTER_MS)
      if (jitterMs > 0 && engine?.due(manifest, { ext: useExt }).length) {
        // ⭐ the moment is KEPT for this build across page loads (jitterKeep.js): a reload waits only for what is left
        const m = await jitterMoment(disk, { build: manifest.build, nowMs: now(), spreadMs: jitterMs, random })
        const ms = Math.max(0, m.at - now())
        lastJitterMs = ms
        jitterUntil = m.at
        jitterKept = m.kept
        jittering = true
        try {
          let over = false
          const waited = Promise.resolve(wait(ms)).then(() => { over = true })
          // (a page that names a timeframe on screen meanwhile ends the wait early for that first seed, then it resumes;
          // `wake` is set BEFORE the look, so one named at any moment is either seen by it or ends the next wait)
          while (!over) {
            const woken = new Promise((resolve) => { wake = resolve })
            await seedFirst()
            if (!over) await Promise.race([waited, woken])
          }
        } finally { jittering = false; wake = null }
      }
      if (!engine) return [{ status: 'error', error: 'closed' }]
      const done = first.filter((r) => r.status === 'ingested')
      const rest = await engine.ingestAll(manifest, { base: manifestUrl, ext: useExt })
      if (useEth) {
        ethLoading = true
        try { rest.push(...await _ingestEth(manifestUrl, useExt)) } catch { /* the next re-check asks again */ } finally { ethLoading = false }
      }
      return [...done, ...rest.filter((r) => !done.some((d) => d.tf === r.tf && (d.ext === true) === (r.ext === true)))]
    })().catch((e) => [{ status: 'error', error: String(e?.message || e) }])
      .then((out) => {
        lastIngest = out
        // a new seed may name symbols the overlay dropped while it ran: replay today into it; a feed
        // that was waiting for its first seed starts now
        // (the extended-hours packs' do not: _noteEth)
        if (feed?.running() && out.some((r) => r.status === 'ingested' && !isEthSlot(r.tf))) _startFeedWhenQuiet({ resync: true })
        else if (feed && !feed.running() && _seedServes()) _startFeedWhenQuiet()
        _feedCheck()
        return out
      })
      .finally(() => {
        ingesting = null
        if (!ethNext) return
        ethNext = false
        if (!ethManifest && lastAsk) _kickIngest(lastAsk.manifestUrl, true, _namesOfLast(), lastAsk.ext, true, true, _morningOfLast()).catch(() => {})
      })
    return { status: 'started' }
  }

  // The leader's handler: this worker's own page and every follower tab come through here.
  async function serve(req) {
    _noteSkew(req?.skew, req?.skewTab)   // (every ask that knew the server's clock: this page's and every follower tab's)
    // ⛔ NEVER A TIMEFRAME THE DEVICE DOES NOT SERVE (review of #2549, P2-L2): W / M from the device's D window lack the
    // period in progress and the depth (tfs.SERVED_TFS). The page stopped asking, but this is the LEADER: any tab asks it,
    // a tab still on the previous client (the deploy overlap) included. Its reads answer null, its diagnostics 'tf'.
    if (req && (req.op === 'read' || req.op === 'readMany' || req.op === 'why') && !workerServesTf(req.tf)) {
      return req.op === 'read' ? null : req.op === 'readMany' ? (req.syms || []).map(() => null) : 'tf'
    }
    // ⭐ (2026-11-21, the cold switch) a READ waits for its own timeframe's open, never for all six (engine.openTf)
    if (req && (req.op === 'read' || req.op === 'readMany')) {
      // (the names last read: the day snapshot's first shards; 2026-12-30: never a typed text's completions, ./aheadMemory)
      if (req.ahead !== true) _noteRead(req)
      if (req.op === 'read') lastReadAt = quietClock()   // a chart's own read (a switch): the page is not quiet
      // (review of #4332) a background warm (a list's neighbours) never pauses a download: only the member's own read
      if (req.op === 'read' && req.urgent === true) lastUrgentAt = lastReadAt
      const tm = timeOf.get(req)
      if (tm) tm.s = stamp()                              // (diagnostics: the serve began)
      if (req.urgent !== true) return _serveRead(req, tm)
      urgentBusy++                                        // (diagnostics: urgentAtYield)
      try { return await _serveRead(req, tm) } finally { urgentBusy-- }
    }
    await ready
    // (`ds`: no engine after the open is a browser with no OPFS sync access, the leader's `supported: false`)
    if (req?.op === 'ds') return engine ? _dsFacts() : { supported: false }
    if (!engine || !req) return null
    switch (req.op) {
      case 'info': return { ...engine.info(), ...(pieces && pieces.stats().asked ? { pieces: pieces.stats() } : {}), lastIngest, live: feed?.status() ?? null, ingestState: engine.ingestState(), crossTab: xt.stats(), jitter: { waiting: jittering, lastMs: lastJitterMs, until: jitterUntil, kept: jitterKept }, downloads: engine.downloads(), space: _space() }
      // M5b: the PC's free disk, where the page's host measured it (the desktop app), for this and the next ingests
      case 'ingest':
        if (req.disk) engine.setDisk(req.disk)
        _noteEth(req)
        // ⭐ MORNING FIRST: a page's EARLY ask (before its first paint) is for a held copy that no longer serves, and for nothing else
        if (req.ifExpired === true && !FILE_TFS.some((tf) => !PACK_TFS.includes(tf) && engine.expired(tf))) return { status: 'serves' }
        return _kickIngest(req.manifestUrl, req.recheck === true, req.inView, req.ext !== false, req.eth === true, req.expiredD !== false, _morningOf(req))
      case 'live': _noteEth(req); return _live(req.visible, { atOpen: req.atOpen === true, openedAt: req.openedAt, sentAt: req.sentAt, keepToday: req.keepToday === true })
      case 'liveTiming': return _liveTiming()
      // (2026-12-29) not a read of the member's: no name is noted for the day's shards, no download pauses, no piece is fetched
      case 'tails': return workerServesTf(req.tf) ? ((await _serveRead({ ...req, op: 'readMany' })) || []).map(tailWordOf) : null
      // diagnostics (data/deviceStore/diag.js): the rule behind what read() answers for (sym, tf)
      // (a W / M with no pack file held: 'no-file', never the rule of the D copy the engine could derive it from)
      // (2026-12-06) the symbols the build proved have no intraday bars, as the engine vouches for them now (absentAll)
      case 'absent': return engine.absentAll()
      case 'wmNamed': return engine.wmNamed()
      case 'why': return PACK_TFS.includes(String(req.tf)) && !engine.info().tfs[String(req.tf)] ? 'no-file' : engine.why(req.sym, req.tf, { ext: req.ext !== false })
      default: return null
    }
  }

  /** Diagnostics (FEED_AT_OPEN): the gate's timing, the consumer's timed catch-ups and the overlay's `through` now. */
  function _liveTiming() {
    let st = null
    try { st = overlay ? overlay.state() : null } catch { st = null }
    const through = st && st.lastMinute != null ? (st.lastMinute + 1) * 60 : null
    let consumer = null, keep = null
    try { const f = feed?.status(); consumer = f?.consumer ?? null; keep = f?.keep ?? null } catch { consumer = null }
    return {
      now: now(), through, day: st?.day ?? null, running: !!feed?.running(), gate: { ...gate },
      catchUps: consumer?.catchUps ?? [], urgentAtYield, ...(keep ? { keep } : {}),
    }
  }

  /** One read / readMany, as the leader answers it (serve). */
  async function _serveRead(req, tm = null) {
    await made
    if (!engine) return null
    try { await engine.openTf(req.tf) } catch { /* an unreadable timeframe serves nothing */ }
    // ⛔ A W / M ANSWER IS ITS OWN PACK'S ROWS OR NOTHING (tfs.PACK_TFS): with no such file held the engine can still
    // derive one from its D window, and that is never sent to a page (review of #2549, P2-L2).
    const packOnly = PACK_TFS.includes(String(req.tf))
    // ⭐ THE EXT PACK (tfs.EXT_TFS): only a symbol the main pack does not hold waits for the ext pack's open, so a main
    // pack's read is answered exactly when it was before the ext pack existed
    const ext = req.ext !== false
    const syms = req.op === 'read' ? [req.sym] : (req.syms || [])
    // (an extended-hours slot too, 2026-12-13: its ext pack, tfs.ethExtSlot, for a symbol its own pack does not hold)
    if (ext && (EXT_TFS.includes(String(req.tf)) || isEthSlot(String(req.tf))) && syms.some((s) => !engine.inMain(s, req.tf))) {
      try { await engine.openExt(req.tf) } catch { /* an unreadable ext pack serves nothing */ }
      if (!engine) return null
    }
    const rd = (s) => { const c = engine.read(s, req.tf, { ext }); return packOnly && c?.pack !== true ? null : _withBuild(c, req.tf) }
    if (tm) tm.o = stamp()   // (diagnostics) every open this read waited for is done: the engine's own read starts
    // ⭐ NO HELD FILE CAN ANSWER: THE EDGE'S PIECE (2026-12-12, piece.js; OFF unless the page asked `piece: true`). Only once
    // the held files answered null (a held symbol's read is the one read it always was: no second decode). The member's own
    // read (urgent: a key press, the typed text's top name at each keystroke) waits for it, and the engine then serves it
    // with every rule of a pack's row. A BACKGROUND read (a list's neighbours, a row a pointer rests on, the typed text's
    // other completions) only STARTS one, inside the fetcher's background budget, and answers null now: the next urgent read
    // of the key finds it held. A readMany, a held file's symbol and a symbol a held ext pack lacks never fetch.
    if (req.op === 'read' && req.piece === true && pieces) {
      const first = rd(req.sym)
      if (tm) tm.e = stamp()   // (diagnostics) the held files' read is done (the piece path below stamps again)
      if (first != null) return first
      if (req.urgent !== true) {
        try { pieces.want(req.sym, req.tf, { ext, background: true }).catch(() => false) } catch { /* a warm only */ }
        return null
      }
      if (tm) tm.pc = 1   // (diagnostics) it waited for the edge's piece
      try { if (!(await pieces.want(req.sym, req.tf, { ext }))) return null } catch { return null }   // a miss: the network answers
      if (!engine) return null
    }
    const out = req.op === 'read' ? rd(req.sym) : req.ahead === true ? await _manyAhead(req.syms || [], rd) : (req.syms || []).map(rd)
    if (tm) tm.e = stamp()   // (diagnostics) the engine's read is done
    return out
  }

  /**
   * ⭐ (2026-12-30, ./aheadMemory) A TYPED TEXT'S COMPLETIONS STAND BEHIND EVERY READ SOMEBODY WAITS FOR: one timeframe after the
   * other in the order asked, and the thread given back before every copy. The letter that picks a name (and any press) so waits for one
   * copy at most, never for the up to 24 of the letter before it, however fast the member types.
   * ⛔ The turns are taken here and not by the page (one message, its answer, the next): on a slow PC an answer waits ~75 ms for the page,
   * so the second chart's copies would come a letter too late.
   */
  let aheadTurn = Promise.resolve()
  function _manyAhead(syms, rd) {
    const mine = aheadTurn.then(async () => {
      const out = []
      for (const s of syms) { await yieldTask(); out.push(engine ? rd(s) : null) }
      return out
    })
    aheadTurn = mine.catch(() => { /* its asker hears of it; the next one goes on */ })
    return mine
  }

  const xt = createCrossTab({
    locks, makeChannel, tabId, timeoutMs, setTimer, clearTimer, serve,
    onLeader: () => {
      made = (async () => {
        const io = await makeIO()
        disk = io
        if (!io) { post({ type: 'status', role: 'leader', supported: false }); return }
        engine = createDeviceEngine({
          io, fetchFn, now: clock, spare: _spareDay,
          // a pack download pauses while a chart read was asked within downloadQuietMs (engine.js; 0: never)
          busy: downloadQuietMs > 0 ? () => quietClock() - lastUrgentAt < downloadQuietMs : null,
          ...engineOpts,
          onEvent: (ev) => { xt.broadcast(ev); post({ type: 'event', event: ev }) },
        })
        pieces = createPieceFetcher({ engine, fetchFn, now, manifestUrl: () => lastAsk?.manifestUrl || null, seen: () => seedSeen,
          ...(setTimer ? { setTimer } : {}), ...(clearTimer ? { clearTimer } : {}) })
      })()
      ready = (async () => {
        await made
        if (!engine) return
        try { await engine.open() } catch { /* an unreadable store serves nothing until the next ingest */ }
        post({ type: 'status', role: 'leader', supported: true, info: engine.info() })
      })()
      // the cross-tab layer serves every request after this resolves (crossTab leaderReady): the ENGINE, not the
      // whole open, so a read waits only for its own timeframe (serve: engine.openTf) and the rest await `ready`
      return made
    },
    onEvent: (ev) => post({ type: 'event', event: ev }),
  })

  /** A page message's request to the leader: the ONE builder, for a message of its own and for each read of a batch
   *  (review of #6215: a field a page read gains reaches the batched read too). */
  function _reqOf(msg, op) {
    return { op, sym: msg.sym, syms: msg.syms, tf: msg.tf, ...(msg.ahead === true ? { ahead: true } : {}), manifestUrl: msg.manifestUrl, visible: msg.visible, recheck: msg.recheck === true, ...(Array.isArray(msg.inView) ? { inView: msg.inView } : {}), ...(msg.ext === false ? { ext: false } : {}), ...(msg.eth === true ? { eth: true } : {}), ...(msg.ethWait === true ? { ethWait: true } : {}), ...(msg.expiredD === false ? { expiredD: false } : {}), ...(msg.morning === 'order' || msg.morning === 'start' ? { morning: msg.morning } : {}), ...(msg.ifExpired === true ? { ifExpired: true } : {}), ...(Array.isArray(msg.inViewEth) ? { inViewEth: msg.inViewEth } : {}), ...(msg.extView === true ? { extView: true } : {}), ...(msg.urgent === true ? { urgent: true } : {}), ...(msg.piece === true ? { piece: true } : {}), ...(msg.disk && typeof msg.disk === 'object' ? { disk: msg.disk } : {}), ...(Number.isFinite(msg.skew) ? { skew: msg.skew, skewTab: tabId } : {}),
      ...(msg.keepToday === true ? { keepToday: true } : {}), ...(msg.atOpen === true ? { atOpen: true } : {}), ...(Number.isFinite(msg.openedAt) ? { openedAt: msg.openedAt } : {}), ...(Number.isFinite(msg.sentAt) ? { sentAt: msg.sentAt } : {}) }
  }

  /**
   * ⭐ (2026-12-23, ./readSchedule) A BOARD'S READS IN ONE MESSAGE: `{op:'readBatch', reads: [read message, ...]}`, each a page
   * read with its own id, lane and times. Each is served EXACTLY as its own `read` message would be (the same request to the
   * leader, this tab's or another's), all at once; the answers that settle together go back in ONE message
   * (`{type:'replies', replies:[{id, ok, res, tm}, ...]}`), and the first to settle waits BATCH_STRAGGLER_MS at most for the
   * rest: one still out then (a piece from the edge) follows in a message of its own. A slow read never holds the others.
   */
  function _readBatch(msg, r0) {
    const reads = Array.isArray(msg?.reads) ? msg.reads.filter((m) => m && m.id != null) : []
    if (!reads.length) return
    const settled = createReplyBatcher({ post, n: reads.length, setTimer, clearTimer })
    for (const m of reads) {
      const tm = { r: r0 }
      const req = _reqOf(m, 'read')
      timeOf.set(req, tm)
      let p
      try { p = Promise.resolve(xt.request(req)) } catch (e) { p = Promise.reject(e) }
      // (`now`: the name the member is typing now, client.js: answered alone, at once, never after its siblings)
      const now1 = m.now === true
      p.then((res) => { tm.p = stamp(); settled({ id: m.id, ok: true, res: res ?? null, tm }, now1) },
        (e) => settled({ id: m.id, ok: false, error: String(e?.message || e) }, now1))
    }
  }

  return {
    async onMessage(msg) {
      const { id, op } = msg || {}
      if (id == null) return
      // ⭐ (2026-12-19, DIAGNOSTICS) THE OP'S TIMES, on opClock, sent back with its answer as `tm`: r = this worker took the
      // message (its queue ends), s = the leader's serve began, o = the read's opens were done (its own read starts), e = the
      // read was done, p = the answer is posted (pc: it waited for the edge's piece). Read by the page's opTimes, by nothing
      // that decides. A read only (s/o/e); every other op carries r and p.
      const tm = { r: stamp() }
      if (op === 'readBatch') { _readBatch(msg, tm.r); return }
      try {
        if (op === 'read' || op === 'readMany' || op === 'tails' || op === 'info' || op === 'ingest' || op === 'live' || op === 'why' || op === 'absent' || op === 'wmNamed' || op === 'liveTiming' || op === 'ds') {
          const req = _reqOf(msg, op)
          timeOf.set(req, tm)
          const res = await xt.request(req)
          tm.p = stamp()
          post({ id, ok: true, res: res ?? null, tm }, transferablesOf(res))
        } else {
          post({ id, ok: false, error: `unknown op ${op}` })
        }
      } catch (e) {
        post({ id, ok: false, error: String(e?.message || e) })
      }
    },
    isLeader: () => xt.isLeader(),
    /** The leader's engine (tests). */
    engine: () => engine,
    whenReady: () => Promise.resolve(ready),
    ingesting: () => ingesting,
    /** The leader's live feed (tests). */
    feed: () => feed,
    close() {
      xt.close(); try { feed?.stop() } catch { /* gone */ } feed = null; try { engine?.close() } catch { /* gone */ } engine = null
      pieces = null
      try { appliedCh?.close() } catch { /* gone */ } appliedCh = null
    },
  }
}
