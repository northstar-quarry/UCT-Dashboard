// app/src/data/deviceStore/client.js — the page's half of the on-device bar store.
//
//   getBars(sym, tf)  → Promise<{t,o,h,l,c,v, build} | null>   one worker round trip (the leader's read
//                       is a positioned OPFS read + decode: ~0.3 ms for 1,000 bars), deduped per key
//   peekBars(sym, tf) → the same, SYNCHRONOUSLY, from the recently-read cache (LRU, SYNC_CACHE_MAX keys),
//                       or null: a switch to a neighbour the warm already read needs no await at all
//   warm(syms, tf)    → read many into that cache in one round trip (list neighbours)
//   start()           → spawn the worker now and, after the page's first chart paint and at idle, ask
//                       the leader to bring the seed files up to date (one timeframe at a time) and to
//                       follow TODAY's minute frames (live.js / liveFeed.js), reporting this page's
//                       visibility (lib/deskVisibility.isAppVisible) on every change and once a minute
//                       while visible, so the leader's feed pauses when no tab is looked at
//
// ⭐ THE FEED'S CATCH-UP WAITS FOR A QUIET PAGE (2026-11-23, the live-session read of the device store). The leader's
// minute feed starts on this page's first visibility report, and a feed that starts, or hears the app visible again after
// it was hidden (liveFeed.visible -> consumer.syncNow), catches up at once: mid-session that is today.bin, the whole day so
// far, downloaded and replayed in the leader's worker. ONE gate holds it, the seed ingest's: the first chart paint, then
// an idle period (start(): afterPaint -> idle; the first report rides that callback). Back from hidden, the visible
// report waits for the same `idle` (a member returning to the app starts switching right away); a hidden report goes at
// once, and it changes nothing in the leader (liveFeed.visible(false) writes nothing): the feed keeps polling until
// VISIBLE_FRESH_MS (90 s) after the last VISIBLE report, as before (review of #2615). `idle` (requestIdleCallback) is the
// only cheap "not mid-switch" signal this client has:
// it does not run while the page is busy rendering a switch. No other gate, no new global.
//
// ⭐ PERSISTENT STORAGE, ASKED ONCE PER BROWSER PROFILE (review of #2537, L5). OPFS is best-effort storage: under disk
// pressure the browser may evict the 70+ MB of seed files. Once a seed file is held (the worker's status, or a new
// generation), the page asks `navigator.storage.persist()` (only a page can; a worker cannot) through
// lib/storagePersist.askPersistOnce: after checking `persisted()`, and never again once this browser was asked
// (a marker in localStorage; Firefox asks the member, and a refusal or a dismissal stands). The bars pack keeps its own
// ask for now (see lib/storagePersist.js). Never awaited by anything. The answer is in `status().storage`.
// ⛔ ONLY FOR A HAND-SET '1' (review of #2537 head 107dea1ee1, P-7 MEDIUM 2). A member on the desktop DEFAULT (no key:
// switch.deviceStoreKeyState 'absent') never chose the store, and Firefox would show them a permission prompt with no
// context: never asked (`status().storage.skipped` 'default'; no storage call, no marker, so a later '1' is asked once).
// Without it the browser may evict the packs under disk pressure; the cost is one download, never data: the leader's
// next open finds no generation (engine.js `_scan`), reads answer null (the charts ask the server), and the next ingest
// downloads the full packs again under #2563's room check and backoffs.
//
// ⭐ A PAGE LEFT OPEN FOR DAYS (review of #2537, M2: a tab, the desktop app). The ingest used to be asked once per page
// load, so such a page never took the next night's build, and after the next session the split guard refused every
// copy while the minute feed kept polling. Now, on the visible beat this client already has (no timer of its own),
// a page re-asks the leader to bring the seed up to date every RECHECK_MS while visible, at idle, one ask queued at a
// time; the leader bounds the manifest itself (workerCore MANIFEST_RECHECK_MIN_MS, whichever tab asks) and runs one
// ingest at a time, deltas where the manifest offers them (engine.js). The leader also stops the feed for a seed the
// split guard refuses for good (workerCore, engine.serves). Nothing of this runs while the app is hidden.
//
// ⭐ A KILL THAT REACHES AN OPEN PAGE (M9). The kill cookies are read once per page load (switch.js), so an open page
// kept its worker and feed until a reload. The same visible beat reads them FRESH (lib/chartSpeed.deviceStoreKilledNow;
// an auth answer refreshes them, and AuthContext re-asks /api/auth/me when a tab becomes visible): killed, the client
// stops its worker for good (shutdown). Every read then answers null, and the charts ask the server.
// ⭐ A MEMBER'S OFF IN THE SAME PAGE LOAD (review of #2537 head 24fe13dc8f, Z-1). The switch decides once per load, so a
// member on the default who picked Off in Settings (the key becomes '0') and then opened a chart still started the store,
// and its first paint began the ~80 MB download the next load deletes. The client reads the key FRESH
// (switch.deviceStoreKeyNow, one localStorage read) where it already looks: before its FIRST start (a '0': it never starts,
// no worker, no request, no marker), at the first paint's idle before the ingest, and on the visible beat beside the
// kills. A '0' stops it exactly as a kill does, and tells the page through the kill's latch
// (lib/chartSpeed.noteDeviceStoreStopped: device rows already held stop painting, #2580). Nothing else is read fresh:
// Automatic, a tester's '1' or any other value change nothing until the next load, and a stopped client stays stopped.
//
// ⭐ THE SYNCHRONOUS CACHE EXPIRES (SYNC_CACHE_TTL_MS). Today's bars grow every minute, so a copy read
// a while ago is behind (never WRONG: it holds complete buckets only, live.js); past the TTL `peekBars`
// answers null and the next read asks the worker again. Every copy carries `through`, which the handoff
// checks before painting (prefetch.devicePaints).
//
// ⭐ TWO LANES (2026-11-22, the 70-row jump). Every read is one worker message, and its answer is one task on the
// page that turns the columns into the store's rows. A list scrolled into view asks for ~80 keys at once (the rows
// around the selection and the rows on screen, each on every linked timeframe), and the chart the member then
// clicked waited behind all of them: measured on a D + 30m board, its copy landed 100 to 830 ms after the click
// (18 ms with nothing else asked), the D/W/M hold ran out, and the switch was slower than with the store off.
// A read the worker does not answer within READ_TIMEOUT_MS gives up (null) and frees its place, on either lane.
//   urgent      the member's own ask (a key press, the chart on screen): sent at once, always, and never counted
//   background  everything else (the default): at most BACKGROUND_READS_MAX in the worker at a time, the next
//               one sent when an answer comes back. A key that is still waiting when an urgent ask for it
//               arrives is sent at that moment (both askers get the one answer).
// ⭐ WHICH BACKGROUND READ IS NEXT (review of #2438). The reads asked in one task are one ASK (a list warm, the
// rows around a selection). Asks are served NEWEST FIRST, each in its own order: the rows around the row the
// member just selected are asked after the list warm and must not wait behind all of it, and a list scrolled on
// has left its older windows behind. Past WAITING_READS_MAX waiting, the least wanted read is dropped: the LAST
// one of the OLDEST ask (it answers null, and is read again the moment it is asked for). One ask larger than the
// bound (a screener result list, a watchlist in scan mode: about 1,000 keys) so keeps the rows it asked first,
// the ones on screen; a head drop threw exactly those away.
// ⭐ A WAITING KEY ASKED FOR AGAIN JOINS THE NEWEST ASK (review round 2). Arrowing down a list asks the rows
// ahead on every press, nearest first, and only the new frontier row is new to the queue: left where they were,
// the rows nearest the selection sat in older asks and were served last, the opposite of what a scan needs.
// `asks` holds only asks with a read still waiting (and the one this task is filling), so it stays bounded by
// what is waiting however long the page lives.
//
// ⭐ THE TIMEFRAMES ON SCREEN GO WITH THE INGEST ASK (2026-12-04, the first seed: workerCore DOWNLOAD_JITTER_MS). The leader
// downloads the first pack of a timeframe a chart on screen shows at once instead of after its 0-10 minute jitter, so
// the page says which those are: the timeframes of its URGENT reads. The bar store reads urgently only for a subscriber,
// a chart on screen, and for the member's own press (barStore/index.js, prefetch.js), and it asks the device only for
// timeframes the device serves, so nothing new is wired and no other module is asked. They are known before the first
// ask in the usual case (the chart read before it painted). One that turns up later (the member switched timeframe; a D
// chart was the only one) is told to the leader once per timeframe and page load, as a re-check that names it: an ingest
// waiting out its jitter takes it, anything else answers 'running' or 'fresh' and nothing is fetched. At most
// tfs.IN_VIEW_TFS asks, no timer. `localStorage['uct.deviceStore.firstSeedNow'] = '0'` turns all of it off in this
// browser (no `inView` is sent: the leader then waits as before); the page reads it, a worker has no localStorage.
// ⭐ D TOO, AND D FOR A W / M CHART (2026-12-13, tfs.FIRST_SEED_D): a D chart's urgent read names D, and a W or M chart's
// names D before its own timeframe (their packs answer only beside the D copy of their build: tfs.FIRST_SEED_NEEDS_D). The
// leader first-seeds D only on a device holding no generation of it (workerCore). `localStorage['uct.deviceStore.firstSeedD']
// = '0'` names D for nothing in this browser (FIRST_SEED_D_KEY), read once per page load.
//
// ⭐ THE EXT PACKS' OFF SWITCH, FOR A MEASUREMENT (2026-12-04, tfs.EXT_TFS). The leader also downloads each stored
// timeframe's EXT pack (the build's symbols the main pack does not hold) and answers such a symbol from it.
// `localStorage['uct.deviceStore.ext'] = '0'` turns that off for this browser's pages: read ONCE per page load (a worker
// has no localStorage), then every read, diagnostic and ingest ask says `ext: false`, so the leader looks only in the
// main packs and asks for no ext pack (the files already held stay). Anything else, or no key: on.
//
// ⭐ THE FEED IS ASKED AT PAGE OPEN TOO (2026-12-08, workerCore FEED_AT_OPEN). The quiet-page gate above held the catch-up
// for as long as a member who opened the page kept clicking: measured on production, the first ~33 s of switches missed
// 60 ms with the device copy refused not-fresh. So start() also asks the leader once, at open and only while visible,
// `{op:'live', atOpen: true}`: a leader whose held seed already serves starts the feed then (a first seed, or a seed that
// does not serve, waits for the gate exactly as before; the gate's own report still goes after paint and idle). The
// member's own reads stay first, task by task: an URGENT read is marked (`urgent: true`), and the leader's replay gives
// the thread back every slice, never waiting on a read's I/O (workerCore FEED_AT_OPEN). `localStorage['uct.deviceStore.feedAtOpen'] = '0'` turns the at-open ask off in this
// browser (an A/B: the gate alone, as before), read once per page load.
//
// ⭐ THE FIRST EXTENDED-HOURS DOWNLOAD WAITS ITS TURN (2026-12-10, ethFirst.js). A browser that holds none of those packs asks
// for them at its own moment, 0 to 10 minutes after a page that wants them first settled (kept across reloads), and then
// only once the member has paused: no press or typing for ETH_QUIET_MS, at most ETH_QUIET_MAX_MS of waiting, never while
// hidden. The ask is its own re-check, so the leader takes it after the main packs (workerCore `ethNext`), and the download
// itself pauses under the member's chart reads like every pack's. Afterwards, and where it was switched on by hand, the ask
// rides the main one as before.
//
// Loaded only by source.js's dynamic import, and only when the switch is on; the worker is a separate
// chunk. Nothing here is in first-open bytes. Never throws at a caller: every failure reads as null.

import { afterFirstChartPaint } from '../../lib/firstChartPaint'
import { getDesktopDiskSpace, hasDesktopFeature } from '../../lib/desktopBridge'
import { isAppVisible, onDeskHiddenChange } from '../../lib/deskVisibility'
import { deviceStoreKilledNow, noteDeviceStoreStopped } from '../../lib/chartSpeed'
import { askPersistOnce } from '../../lib/storagePersist'
import { deviceStoreKeyNow, deviceStoreKeyState } from './switch'
import { WORKER_SERVED_TFS, FIRST_SEED_TFS, FIRST_SEED_D, FIRST_SEED_NEEDS_D, ETH_SLOTS, DEVICE_WM_STORAGE_KEY, isEthSlot, setDeviceWmNamed } from './tfs'
import { ethPacksWanted, onEthPacksWanted } from './extHours'
import { ethFirstWait, noteEthHeld } from './ethFirst'
import { lastPress, PRESS, PRESS_OR_TYPE } from '../../lib/pressClock'
import { noteDeviceFiles } from './residue'
import { serverSkewMs, serverNow } from '../../lib/serverClock'
import { absentClaimUntil } from './sessions'
import { batchPhase, noteBatchJoin, onBatchClose, answerMayWait, onTypedNames, isTypedTop, onTypedPath } from './readSchedule'

/** Where the first-frame seed's manifest lives (the edge, docs/charts/first-frame-seed-format.md section 2:
 *  `latest.json` names the build and each timeframe's url / bytes / sha256). Overridable per browser. */
export const DEVICE_SEED_MANIFEST = '/api/seed/v1/latest.json'
export const DEVICE_SEED_MANIFEST_KEY = 'uct.deviceStore.manifest'
/** '0' here: this browser's page names no timeframe on screen, so no first seed skips the jitter (see the header). */
export const FIRST_SEED_NOW_KEY = 'uct.deviceStore.firstSeedNow'
/** '0' here: this browser's pages never name D on screen, for a D chart or a W / M one (see the header): D then waits its
 *  jitter, as before 2026-12-13. Anything else, or no key: named. */
export const FIRST_SEED_D_KEY = 'uct.deviceStore.firstSeedD'
/** '0' here: an EXPIRED held D on screen waits the full jitter, as before 2026-12-19 (workerCore THE FOURTH exception).
 *  Anything else, or no key: it is taken after its own short jitter, last. */
export const EXPIRED_D_NOW_KEY = 'uct.deviceStore.expiredDNow'
/** '0' here: this browser's pages neither read nor ask for the EXT packs (see the header). */
export const EXT_PACKS_KEY = 'uct.deviceStore.ext'
/** '0' here: this page does not ask for the minute feed at open, only after paint and idle (see the header). */
export const FEED_AT_OPEN_KEY = 'uct.deviceStore.feedAtOpen'
/**
 * ⭐ ONE SYMBOL'S WINDOW FROM THE EDGE (2026-12-12, piece.js; docs/charts/ROADMAP-100.md class 3). A symbol whose pack this
 * browser does not hold (a new device before its downloads finish, ext packs removed for room or switched off) is read
 * from the edge as one small piece (`/api/seed/v1/<build>/<tf>/sym/<s-SYMBOL>`) on the member's own read, and the leader
 * serves it with every rule of a pack's row. '1' here: on in this browser; '0': off; anything else: PIECES_DEFAULT. Read
 * ONCE per page load (a worker has no localStorage). Every read carries `piece: true`; the leader waits for the piece only
 * on an URGENT one (the switch, the typed text's top name at each keystroke) and only starts it for a background one (a
 * list's neighbours, a hovered row), inside a budget (piece.js PIECE_BG_BUDGET).
 */
export const PIECES_KEY = 'uct.deviceStore.piece'
/** ON (2026-12-13): the v4 pieces A/B on build #4's data read it clean (staged 0 on the piece-served switches). Per-browser
 *  off: localStorage `uct.deviceStore.piece` = '0'. Everyone off: set this back to false. */
export const PIECES_DEFAULT = true
/** (2026-12-10) `'1'`: today's bars are kept across a page reload (lib/minuteFrames/dayKeep.js), instead of the whole day so
 *  far being read again. OFF until it has been swept. */
export const KEEP_TODAY_KEY = 'uct.deviceStore.keepToday'
/** ⭐ THE PC'S FREE DISK RIDES ON THE INGEST ASK, WHERE THE HOST CAN TELL (2026-12-08, engine.js M5b). A web page cannot
 *  see the disk; the desktop app can (its bridge's 'disk-space': lib/desktopBridge.getDesktopDiskSpace). There, each
 *  ingest ask (the first, and every 30-minute re-check) first asks the shell, then sends `disk: {free, total}`, and the
 *  leader's engine keeps its floor free. At most DISK_ASK_MS of waiting: a shell that does not answer in time, answers
 *  null, or is older than the capability sends nothing = UNKNOWN = everything, as in every browser. In a browser the ask
 *  goes out exactly as before (same message, same tick). */
export const DISK_ASK_MS = 2000
const _desktopDisk = () => (hasDesktopFeature('disk-space') ? getDesktopDiskSpace() : null)
/** The first extended-hours download starts once the member has pressed and typed nothing for this long... */
export const ETH_QUIET_MS = 5000
/** ...or has kept at it for this long since its moment came (the download itself gives way to their chart reads). */
export const ETH_QUIET_MAX_MS = 2 * 60_000
export const SYNC_CACHE_MAX = 96
/** ⭐ ...AND A BYTE BOUND (2026-11-28, the full-depth daily pack). A full-depth D copy is up to ~12,600 rows (six Float64
 *  columns: ~0.6 MB), so 96 of them could hold ~58 MB of one page's heap. The least recently read go first once the
 *  cached columns pass this (the newest copy always stays): ~110 median-depth D copies, any number of intraday ones. */
export const SYNC_CACHE_MAX_BYTES = 32 * 1024 * 1024
export const SYNC_CACHE_TTL_MS = 20_000
export const VISIBLE_HEARTBEAT_MS = 60_000
/** A page left open re-asks the leader to bring the seed up to date this often, while visible (M2). The nightly build
 *  lands once per closed session (~20:15-21:40 ET) and a held seed serves through the next session, so 30 minutes
 *  takes the new build within half an hour of the member looking at the page, at two small manifest asks an hour. */
export const RECHECK_MS = 30 * 60_000
/** Background reads in the worker at a time (the urgent lane is never counted and never waits). */
export const BACKGROUND_READS_MAX = 2
/** How long a read waits for the worker's answer before it gives up (answers null) and frees its place. A real
 *  read answers in 1 to 20 ms, a cold open of a timeframe in a few hundred; this is for a worker that hangs (its
 *  storage open never settling, a leader tab frozen in the background), which otherwise held every asker of the
 *  key, and with two such reads the whole background lane, for the page's life. Only reads time out: an ingest
 *  downloads for minutes. */
export const READ_TIMEOUT_MS = 8000
/** (2026-12-08) The switch report's `ds` facts are asked again when a switch reads facts older than this (client.dsOf). */
export const DS_TTL_MS = 60_000
/** Background reads that may wait their turn; past it the oldest is dropped (answers null). */
export const WAITING_READS_MAX = 256
const SERVED = new Set([...WORKER_SERVED_TFS, ...ETH_SLOTS])
/** (2026-12-19, diagnostics) The answered worker ops whose times this page keeps (opTimes), newest last. */
export const OP_LOG_MAX = 64

/** (2026-12-19, diagnostics) The clock an op's times are stamped in, the same as the worker's (workerCore opClock): wall ms
 *  as `performance.timeOrigin + performance.now()`, one clock on both sides of the message. */
const _opClock = () => { try { return performance.timeOrigin + performance.now() } catch { return Date.now() } }
const _pageOrigin = () => { try { return performance.timeOrigin } catch { return 0 } }

/** Did this browser's member hand-set the store ON ('1')? Only then is persistence asked (see the header). */
const _choseOn = () => { try { return deviceStoreKeyState() === 'on' } catch { return false } }

const _whenIdle = (fn) => {
  try { if (typeof requestIdleCallback === 'function') { requestIdleCallback(() => fn(), { timeout: 8000 }); return } } catch { /* fall through */ }
  setTimeout(fn, 3000)
}

/** ⭐ (2026-12-23, ./readSchedule) '0' here: this browser's reads leave one message each and every answer is handed over the
 *  moment it lands, as before (no batch, nothing held for an idle page). Anything else: on. Read once per client. */
export const READ_SCHEDULE_KEY = 'uct.deviceStore.readSchedule'
const _readSchedule = () => { try { return localStorage.getItem(READ_SCHEDULE_KEY) !== '0' } catch { return true } }
/** The longest an answer held for an idle page waits (./readSchedule answerMayWait): its idle callback's timeout. */
export const HELD_ANSWER_MAX_MS = 400
/**
 * ⭐⭐ (2026-12-26, the cloud rig's 23,800 switches: 1,190 late, the #2 cause an input event waiting behind this client's
 * onmessage, 386 of them on the slow device; 547 of the 1,190 typed) INPUT FIRST. Two rules, one key:
 *   1. A WORKER MESSAGE WAITS FOR A PENDING INPUT. When `navigator.scheduling.isInputPending()` says a key press or click is
 *      queued, the worker's message is not handled in this task: its read answers are put in the synchronous cache NOW (so
 *      the input's own look, peekBars in the key press's task, finds them: no decode, a Map set each), and the message is
 *      handled in a later task (REPLY_YIELD: scheduler.postTask, else a MessageChannel), after the input. Every message
 *      after it waits behind it (the store's order: a pack generation's cache drop never overtakes an answer sent before
 *      it). ONE MESSAGE IS ONE UNIT: a `replies` batch (a board's charts) is never split, so the board still paints in one
 *      frame. At most REPLY_DEFERS_MAX deferrals a message (an input stream cannot starve a chart's answer). Nothing is
 *      dropped and no answer changes: it reaches its asker one input later. A browser with no isInputPending (Firefox,
 *      Safari) handles every message at once, as before.
 *   2. A TYPED-THROUGH ANSWER IS NOT DECODED WHILE THE MEMBER IS STILL TYPING. An answer held for an idle page (readSchedule
 *      answerMayWait: a name typed through, a completion the member is not on) was handed over at the first idle callback,
 *      at most HELD_ANSWER_MAX_MS later even on a busy page: its asker then built ~15-20 ms of store rows, often just before
 *      Enter. Now, for a read of the TYPED LANE (urgent, asked while its name was on the path), its idle callback looks
 *      again: still off the path of a live session, it waits for the next one (at most HELD_TYPING_MAX_MS in all). A plain
 *      read of such a name (a board panel's refresh, a completion's background read) goes at its first idle callback. A session that ENDS (Enter, the search closed) hands its held answers over at the next
 *      idle moment, never inside that key's task. Typed back, asked for in earnest, or dispose: at once, as before. The copy
 *      is in the cache all along (Enter on it paints from the peek); never null in its place.
 * `localStorage['uct.deviceStore.inputFirst'] = '0'` turns both off in this browser (read once per client).
 */
export const INPUT_FIRST_KEY = 'uct.deviceStore.inputFirst'
const _inputFirst = () => { try { return localStorage.getItem(INPUT_FIRST_KEY) !== '0' } catch { return true } }
/** A worker message is deferred behind pending input at most this many times; then it is handled. */
export const REPLY_DEFERS_MAX = 4
/** A typed-through answer is held past idle callbacks while the member types for at most this long. */
export const HELD_TYPING_MAX_MS = 5000
/** Is an input event queued for this page (Chromium: navigator.scheduling.isInputPending)? false where unknown. */
const _inputPending = () => {
  try { const s = globalThis.navigator?.scheduling; return typeof s?.isInputPending === 'function' ? s.isInputPending() === true : false } catch { return false }
}
/** Run `fn` in a later task, behind the input queued now. */
const _replyYield = (fn) => {
  try { if (typeof globalThis.scheduler?.postTask === 'function') { globalThis.scheduler.postTask(fn, { priority: 'user-visible' }); return } } catch { /* fall through */ }
  try {
    const ch = new MessageChannel()
    ch.port1.onmessage = () => { try { ch.port1.close() } catch { /* closed */ } fn() }
    ch.port2.postMessage(0)
    return
  } catch { /* fall through */ }
  setTimeout(fn, 0)
}

/** One held answer per idle callback (each its own task, so a key press queued meanwhile goes first). */
const _whenQuiet = (fn) => {
  try { if (typeof requestIdleCallback === 'function') { requestIdleCallback(() => fn(), { timeout: HELD_ANSWER_MAX_MS }); return } } catch { /* fall through */ }
  setTimeout(fn, 50)
}

/** document visibility + the desktop desk's hidden state, both (lib/deskVisibility). */
function _onVisibilityChange(cb) {
  try { if (typeof document !== 'undefined') document.addEventListener('visibilitychange', cb) } catch { /* none */ }
  try { onDeskHiddenChange(cb) } catch { /* none */ }
}

const _firstSeedNow = () => { try { return localStorage.getItem(FIRST_SEED_NOW_KEY) !== '0' } catch { return true } }
const _firstSeedD = () => { try { return localStorage.getItem(FIRST_SEED_D_KEY) !== '0' } catch { return true } }
const _expiredDNow = () => { try { return localStorage.getItem(EXPIRED_D_NOW_KEY) !== '0' } catch { return true } }

const _extPacks = () => { try { return localStorage.getItem(EXT_PACKS_KEY) !== '0' } catch { return true } }

const _keepToday = () => { try { return localStorage.getItem(KEEP_TODAY_KEY) === '1' } catch { return false } }
const _feedAtOpen = () => { try { return localStorage.getItem(FEED_AT_OPEN_KEY) !== '0' } catch { return true } }
/** This browser's piece switch (PIECES_KEY): '1' on, '0' off, anything else (or unreadable) the default. */
export function piecesOn({ dflt = PIECES_DEFAULT, read = null } = {}) {
  let v = null
  try { v = read ? read(PIECES_KEY) : (globalThis.localStorage?.getItem(PIECES_KEY) ?? null) } catch { v = null }
  if (v === '1') return true
  if (v === '0') return false
  return dflt === true
}

/** The page's navigation start, wall ms (the leader times its feed from it: workerCore liveTiming), or null. */
const _openedAt = () => { try { const t = performance.timeOrigin; return Number.isFinite(t) ? Math.round(t) : null } catch { return null } }

function _manifestUrl() {
  let u = DEVICE_SEED_MANIFEST
  try { u = localStorage.getItem(DEVICE_SEED_MANIFEST_KEY) || u } catch { /* default */ }
  try { return new URL(u, globalThis.location?.href).href } catch { return u }
}

export function createDeviceClient({
  makeWorker = () => new Worker(new URL('./deviceStore.worker.js', import.meta.url), { type: 'module' }),
  manifestUrl = _manifestUrl,
  afterPaint = afterFirstChartPaint,
  idle = _whenIdle,
  cacheMax = SYNC_CACHE_MAX,
  cacheMaxBytes = SYNC_CACHE_MAX_BYTES,
  cacheTtlMs = SYNC_CACHE_TTL_MS,
  now = () => Date.now(),
  visible = isAppVisible,
  onVisibilityChange = _onVisibilityChange,
  setIntervalFn = (fn, ms) => setInterval(fn, ms),
  clearIntervalFn = (h) => clearInterval(h),
  storage = (typeof navigator !== 'undefined' && navigator.storage) || null,
  backgroundMax = BACKGROUND_READS_MAX,
  waitingMax = WAITING_READS_MAX,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (h) => clearTimeout(h),
  readTimeoutMs = READ_TIMEOUT_MS,
  recheckMs = RECHECK_MS,
  killed = deviceStoreKilledNow,
  noteFiles = noteDeviceFiles,
  askPersist = _choseOn,
  keyNow = deviceStoreKeyNow,
  onStop = noteDeviceStoreStopped,
  firstSeedNow = _firstSeedNow,
  firstSeedD = _firstSeedD,
  expiredDNow = _expiredDNow,
  extPacks = _extPacks,
  ethPacks = ethPacksWanted, keepToday = _keepToday,
  onEthPacks = onEthPacksWanted,
  ethFirst = ethFirstWait,
  ethHeld = noteEthHeld,
  lastInput = () => Math.max(lastPress(PRESS), lastPress(PRESS_OR_TYPE)),
  feedAtOpen = _feedAtOpen,
  pieces = piecesOn,
  openedAt = _openedAt,
  diskSpace = _desktopDisk,
  skew = serverSkewMs,
  serverClock = serverNow,
  stamp = _opClock,
  pageOrigin = _pageOrigin,
  readSchedule = _readSchedule,
  quiet = _whenQuiet,
  inputFirst = _inputFirst,
  inputPending = _inputPending,
  replyYield = _replyYield,
} = {}) {
  let worker = null
  let dead = false
  let offStopped = false         // the member's Off stopped this client (never started again in this page load)
  let nextId = 1
  let ingestAsked = false
  let lastIngestAt = -Infinity   // when this page last asked the leader for an ingest (M2)
  let recheckQueued = false      // a re-check waits for idle
  let beat = null                // the visible beat's interval
  let visibleQueued = false      // a visible report waits for idle (back from hidden)
  const inView = new Set()       // the timeframes of this page's urgent reads: its charts on screen (the first seed)
  let dNamed = null              // ...D among them (FIRST_SEED_D_KEY), read once
  const _dNamed = () => { if (dNamed == null) { try { dNamed = firstSeedD() !== false } catch { dNamed = true } } return dNamed }
  let extOff = false
  try { extOff = extPacks() === false } catch { extOff = false }
  /** `ext: false` on a message when this browser switched the ext packs off (read once, above); else nothing. */
  const NO_EXT = extOff ? Object.freeze({ ext: false }) : Object.freeze({})
  /** `piece: true` on every read when this browser takes the edge's pieces (PIECES_KEY, read once); else nothing. The
   *  leader waits for a piece only on an URGENT read; a background one only starts it (workerCore, piece.js). */
  let piecesWanted = false
  try { piecesWanted = pieces() === true } catch { piecesWanted = false }
  const PIECE = piecesWanted ? Object.freeze({ piece: true }) : Object.freeze({})
  /** `eth: true` on an ask while this device keeps the extended-hours packs (extHours.js); else nothing. */
  /** `keepToday: true` on an ask while this device keeps today's frames across a reload; else nothing. */
  const _keep = () => { try { return keepToday() === true ? { keepToday: true } : null } catch { return null } }
  const _eth = () => { try { return ethPacks() === true ? { eth: true } : null } catch { return null } }
  let ethOpen = false            // this page may ask for the extended-hours packs (the header: the first download's turn)
  let ethTimer = null            // ...or waits for it
  /** `_eth` on an ingest ask: nothing until this browser's first download of them may start. */
  let edOn = null               // EXPIRED_D_NOW_KEY, read once
  /** The ingest ask's part for EXPIRED_D_NOW_KEY: nothing when on (the worker's default), `expiredD: false` when off. */
  const _expiredDAsk = () => {
    if (edOn == null) { try { edOn = expiredDNow() !== false } catch { edOn = true } }
    return edOn ? {} : { expiredD: false }
  }
  const _ethAsk = () => {
    const e = _eth()
    if (!e || ethOpen) return e
    let left = null
    try { left = ethFirst(now()) } catch { left = null }
    if (left == null) { ethOpen = true; return e }
    if (ethTimer == null) _ethWait(left)
    return null
  }
  /** Wait `left` ms more, then for the member to pause, then ask. Never two waits; none outlives the client. */
  function _ethWait(left, since = null) {
    ethTimer = setTimer(() => {
      ethTimer = null
      if (dead || !_eth()) return              // (not wanted any more: wanted again, it is asked for again)
      let more = null
      try { more = ethFirst(now()) } catch { more = null }
      if (more > 0) { _ethWait(more); return }                       // (a timer is cut short: the page slept, the bound below)
      if (!_visibleNow()) { _ethWait(ETH_QUIET_MS); return }
      const from = since ?? now()
      let last = -Infinity
      try { last = lastInput() } catch { last = -Infinity }
      if (now() - last < ETH_QUIET_MS && now() - from < ETH_QUIET_MAX_MS) { _ethWait(1000, from); return }
      ethOpen = true
      idle(() => { if (!dead && _eth()) _askIngest(true) })
    }, Math.min(left, 60_000))
  }
  let seedOn = null              // the first-seed override, read once at the first ingest ask (null: not asked yet)
  const pending = new Map()      // id → resolve
  const sentOf = new Map()       // id → {op, sym, tf, at}: what each unanswered message asked, in the order sent (diagnostics: pendingOps)
  let readTimeouts = 0           // reads the worker did not answer in time (diagnostics)
  const opLog = []               // (2026-12-19) the answered ops' times, newest last, OP_LOG_MAX at most (diagnostics: opTimes)
  let diskAskErrors = 0          // desktop free-disk asks the bridge failed (diagnostics, TERM-033)
  const cache = new Map()        // `${tf}|${SYM}` → {cols, at, bytes} (LRU: Map order)
  let cacheBytes = 0             // the columns' bytes the cache holds (SYNC_CACHE_MAX_BYTES)
  const reads = new Map()        // `${tf}|${SYM}` → in-flight read
  // background reads not sent yet: one Map per ASK (the reads of one task), oldest ask first; each Map
  // `${tf}|${SYM}` → {send, drop} in the order asked
  const asks = []
  const askOf = new Map()        // `${tf}|${SYM}` → the ask it waits in
  let openAsk = null             // the ask this task's reads join (closed by a timer: the task is over)
  let backgroundOut = 0          // background reads the worker has not answered
  // ⭐ (2026-12-23, ./readSchedule) THE READ SCHEDULE: a board's urgent reads leave in one message, and an answer that is not
  // on the path of the next key (a name typed through, a completion the member is not on) is handed over at an idle moment.
  let schedOn = true
  try { schedOn = readSchedule() !== false } catch { schedOn = true }
  const batchQ = []              // urgent read messages held in the open batch (./readSchedule batchDeviceReads), in order
  const heldAnswers = new Map()  // `${tf}|${SYM}` → { sym, release }: answers cached and held for an idle page
  const readSt = new Map()       // `${tf}|${SYM}` → the in-flight read's state (`hot`: asked for in earnest since it left)
  const sched = { batches: 0, batched: 0, held: 0, released: 0, early: 0, rehold: 0, yields: 0, precached: 0 }   // diagnostics: readScheduleStats()
  // ⭐ (2026-12-26) INPUT FIRST (see INPUT_FIRST_KEY): the worker's messages not handled yet, in arrival order
  let firstOn = true
  try { firstOn = inputFirst() !== false } catch { firstOn = true }
  const inbox = []               // {m, at, defers, pre}: each a whole worker message (a `replies` batch is one)
  let drainQueued = false
  let offBatch = null
  let offTyped = null
  let status = null
  /** (2026-12-06) THE ABSENT LIST, AS THE PAGE HOLDS IT: tf -> {until, set}: the symbols the nightly build proved have no
   *  intraday bars, as the leader's engine vouched for them when last asked (engine.absentFor: its build, its day, its
   *  timeframes, in no pack). Asked once at start and again after every event that can change the answer (a pack
   *  generation, a new list); `isAbsent` reads it synchronously, in a key press. One ask in flight, the newest wins. */
  let absent = new Map()
  let absentAsking = false
  /** (2026-12-08) THE SWITCH-SPEED REPORT'S `ds` FACTS, as the leader last answered (workerCore `_dsFacts`): null until
   *  the first answer. Asked at start, after every pack generation, and when a switch reads facts older than DS_TTL_MS;
   *  one ask in flight. `dsOf` reads it synchronously. Field data only: read by no decision. */
  let dsFacts = null
  let dsAsking = false
  let dsAskedAt = -Infinity
  let absentAgain = false
  /** (2026-12-08) The reason lists can be long (`no_provider_data`: the index names, about ten thousand) and are mostly
   *  the same list in every timeframe and in every answer (a pack generation asks again): a symbol -> reason map is built
   *  once per distinct set of lists and reused for an identical one (a compare, not a rebuild; measured ~5 ms a build of
   *  four timeframes on the page's thread). Held: the maps of the answer held now. */
  let whyBuilt = []
  const _sameLists = (x, y) => x.length === y.length && x.every(([r, l], i) => r === y[i][0] && l.length === y[i][1].length
    && l.every((s, k) => s === y[i][1][k]))
  function _whyOf(lists, longs, built, used) {
    const same = (b) => _sameLists(b.lists, lists) && _sameLists(b.longs, longs)
    let hit = used.find(same) || built.find(same)
    if (!hit) {
      const why = new Map()
      for (const [r, l] of lists) for (const s of l) if (typeof s === 'string' && s) why.set(s, r)
      const long = new Set()
      for (const [r, l] of longs) for (const s of l) if (typeof s === 'string' && s && why.get(s) === r) long.add(s)
      hit = { lists, longs, why, long }
    }
    if (!used.includes(hit)) used.push(hit)
    return hit
  }
  /** (2026-12-10) The tickers whose W / M this page may build from its D copy (manifest `wm_from_d`): asked of the leader as
   *  the absent list is. Empty (no list, an older leader, this browser's uct.deviceWM = '0'): nothing changes (tfs.js). */
  let wmNamed = new Set()
  function _refreshWm() {
    if (dead) return
    _call({ op: 'wmNamed' }).then((res) => {
      if (dead) return
      let off = false
      try { off = globalThis.localStorage?.getItem(DEVICE_WM_STORAGE_KEY) === '0' } catch { off = false }
      wmNamed = new Set(!off && Array.isArray(res) ? res : [])
      setDeviceWmNamed(wmNamed.size > 0)
    })
  }
  function _refreshAbsent() {
    if (dead) return
    if (absentAsking) { absentAgain = true; return }
    absentAsking = true
    _call({ op: 'absent' }).then((res) => {
      absentAsking = false
      if (dead) return
      const next = new Map()
      const used = []
      const tfs = res && typeof res === 'object' ? res.tfs : null
      if (tfs && typeof tfs === 'object') {
        for (const tf of Object.keys(tfs)) {
          const a = tfs[tf]
          // (2026-12-08) held to the proof's own end too (sessions.absentClaimUntil of its `asof`: the plain list, the next
          // session's open), whatever `until` the leader named: a leader tab on older code named the next session's END,
          // and a symbol that trades that session would paint "no data" before its candles. No `asof`: no claim.
          const until = a && Number.isFinite(a.until) ? Math.min(a.until, absentClaimUntil(a.asof, '') ?? -Infinity) : NaN
          if (!Number.isFinite(until) || !Array.isArray(a.symbols)) continue
          // (2026-12-08) `reasons` {reason: symbols}: the server's own no-data reason for those (engine.absentFor); a
          // symbol is one claim, named once (the engine drops one named twice). Each reason to its own end: the leader's
          // `untilBy` (a leader on older code names none: the plain list's end, as that code meant), never past
          // absentClaimUntil of that reason (only a STRUCTURAL one outlives the next session's open)
          // Only a symbol the leader names under `allSession` holds past the plain end (a leader on older code names none)
          const untilOf = new Map()
          const lists = []
          const longs = []
          if (a.reasons && typeof a.reasons === 'object') {
            for (const r of Object.keys(a.reasons)) {
              if (!Array.isArray(a.reasons[r])) continue
              const named = a.untilBy && typeof a.untilBy === 'object' && Number.isFinite(a.untilBy[r]) ? a.untilBy[r] : until
              untilOf.set(r, Math.min(named, absentClaimUntil(a.asof, r) ?? -Infinity))
              lists.push([r, a.reasons[r]])
              if (a.allSession && typeof a.allSession === 'object' && Array.isArray(a.allSession[r])) longs.push([r, a.allSession[r]])
            }
          }
          const built = lists.length ? _whyOf(lists, longs, whyBuilt, used) : { why: new Map(), long: new Set() }
          if (a.symbols.length || built.why.size) next.set(String(tf), { until, set: new Set(a.symbols), why: built.why, long: built.long, untilOf })
        }
      }
      absent = next   // (no answer, or a leader that knows no such list: nothing is claimed)
      whyBuilt = used
      if (absentAgain) { absentAgain = false; _refreshAbsent() }
    })
  }
  /** One `ds` ask, unless one is in flight (the newest answer wins; a null or an old leader keeps the last).
   *  ⛔ NOT A READ, SO NO READ TIMEOUT (T6, client.readTimeout.test.js: only reads time out). Like `absent` it waits as
   *  long as it takes: every leader answers it (workerCore's `default: return null` for an op it does not know), and a
   *  timed ask was counted under `readTimeouts`, the read-health diagnostic, every time a busy leader answered late. */
  function _refreshDs() {
    if (dsAsking || dead) return
    dsAsking = true
    dsAskedAt = now()
    _call({ op: 'ds' }).then((r) => {
      dsAsking = false
      if (r && r.supported === false) dsFacts = { supported: false }
      else if (r && Array.isArray(r.held)) dsFacts = { supported: true, held: new Set(r.held.map(String)), noRoom: new Set((r.noRoom || []).map(String)), gap: r.gap === true }
    }, () => { dsAsking = false })
  }
  /** navigator.storage persistence: looked at once per page, ASKED at most once per browser (lib/storagePersist). */
  const persist = { asked: false, persisted: null, granted: null, error: null }
  let persistLooked = false
  function _maybePersist() {
    if (persistLooked || !storage) return
    persistLooked = true
    let ask = false
    try { ask = askPersist() === true } catch { ask = false }
    if (!ask) { persist.skipped = 'default'; return }   // the member is on the default: never asked
    Promise.resolve()
      .then(() => askPersistOnce({ storage }))
      .then((r) => { if (r) Object.assign(persist, r) }, (e) => { persist.error = String(e?.message || e).slice(0, 120) })
  }
  const _holdsSeed = (info) => !!info?.tfs && Object.keys(info.tfs).length > 0
  /** Files are held here: say so again (review of #2563, LOW-1: an off tab's removal that settled just after this tab
   *  started wrote '0' over the marker start() wrote, and this tab then downloaded a seed nothing would clean up), and
   *  stamp the run (round 2: a page left on for 30+ days must not read as stale to an off tab; never backwards). */
  const _noteFiles = () => { try { noteFiles(now()) } catch { /* storage blocked */ } }

  const keyOf = (sym, tf) => `${tf}|${String(sym).toUpperCase()}`

  const _bytesOf = (cols) => {
    let n = 0
    for (const c of ['t', 'o', 'h', 'l', 'c', 'v']) n += cols?.[c]?.byteLength || 0
    return n
  }
  function _del(k) {
    const c = cache.get(k)
    if (!c) return
    cacheBytes -= c.bytes || 0
    cache.delete(k)
  }

  function _drop(tf) {
    const tfs = tf === 'D' ? ['D', 'W', 'M'] : [tf]
    for (const k of [...cache.keys()]) if (tfs.includes(k.slice(0, k.indexOf('|')))) _del(k)
  }

  function _worker() {
    if (dead) return null
    if (worker) return worker
    try { worker = makeWorker() } catch { dead = true; return null }
    const me = worker
    worker.onmessage = (e) => {
      const at = stamp()
      const m = e?.data
      if (!m) return
      // ⭐ (2026-12-26) INPUT FIRST (see INPUT_FIRST_KEY): nothing waiting and no input queued, handled now, as before
      if (!firstOn) { _handle(m, at); return }
      inbox.push({ m, at, defers: 0, pre: false, w: me })
      // (round 2) behind a deferred message it waits too, but its answers are in the cache in THIS task, for the input's peek
      if (!drainQueued) _drain()
      else _precache()
    }
    worker.onerror = () => {
      dead = true
      for (const r of pending.values()) r(null)
      pending.clear()
      sentOf.clear()
      try { worker.terminate() } catch { /* gone */ }
      worker = null
    }
    return worker
  }

  const _inputWaiting = () => { try { return inputPending() === true } catch { return false } }

  /** ⭐ (2026-12-26) INPUT FIRST: handle the oldest waiting message, unless an input is queued: then the read answers of the
   *  messages ahead of any other kind go into the synchronous cache now (_precache), and it waits for a later task. ONE
   *  MESSAGE PER TASK, as the browser delivers them: its askers' continuations (getBars' cache put, the store's rows) run
   *  in this task's microtasks, before the next message (a pack generation's drop) is handled. A board's `replies` batch
   *  is one message, never split. */
  function _drain() {
    drainQueued = false
    // (round 2) a message of a worker this client let go of (dispose or an error, then a new worker: `w` is the worker it
    // came from) is never handled: its pack generation would drop the NEW worker's copies. The one guard for it.
    while (inbox.length && inbox[0].w !== worker) inbox.shift()
    if (!inbox.length || dead) return
    const u = inbox[0]
    if (!(u.defers < REPLY_DEFERS_MAX && _inputWaiting())) {
      inbox.shift()
      // (round 2) a throw in one message's handling never strands the ones behind it
      try { _handle(u.m, u.at) } finally { if (inbox.length && !drainQueued) _again() }
      return
    }
    u.defers++
    sched.yields++
    _precache()
    _again()
  }
  /** The next _drain, in a later task. */
  function _again() {
    drainQueued = true
    try { replyYield(_drain) } catch { drainQueued = false; Promise.resolve().then(_drain) }   // (no task to yield to: after this one's microtasks)
  }

  /** The read answers waiting in the inbox, put in the synchronous cache now, exactly as getBars puts them when its answer is
   *  handled: the input's own peek finds them. Columns only (a Map set): no rows are built here, and no asker is told.
   *  (Safe across a pack generation waiting among them: an answer sent before it is dropped by it when it is handled, in
   *  order; one sent after it is put again by its own handling.) Only a read still waiting for its answer (`sentOf`: a
   *  read that timed out is forgotten there, and its late answer is cached by nobody, as before). */
  function _precache() {
    for (const u of inbox) {
      if (u.pre) continue
      u.pre = true
      const m = u.m
      const rs = m.id != null ? [m] : m.type === 'replies' && Array.isArray(m.replies) ? m.replies : []
      for (const r of rs) {
        try {
          const o = r && r.id != null && r.ok ? sentOf.get(r.id) : null
          const res = r?.res
          if (o?.op !== 'read' || !o.sym || !res?.t?.length) continue
          _put(keyOf(o.sym, o.tf), Object.freeze(res))
          sched.precached++
        } catch { /* its own handling puts it */ }
      }
    }
  }

  /** One worker message, handled. */
  function _handle(m, at) {
    if (m.id != null) {
      _answer(m, at)
    } else if (m.type === 'replies' && Array.isArray(m.replies)) {
      // ⭐ (2026-12-23, ./readSchedule) A BATCH'S ANSWERS, the ones that settled together in the worker: each exactly as its
      // own message would be (an answer not on the path of the next key is held there: getBars _handOver)
      for (const r of m.replies) if (r && r.id != null) _answer(r, at)
    } else if (m.type === 'event') {
      if (m.event?.type === 'gen') { _drop(String(m.event.tf)); _maybePersist(); _noteFiles() }
      if (m.event?.type === 'gen' && m.event.build && isEthSlot(m.event.tf)) ethHeld()
      // (2026-12-06) a pack moved, or the leader took a new absent list: what it vouches for may have changed
      if (m.event?.type === 'gen' || m.event?.type === 'absent') _refreshAbsent()
      if (m.event?.type === 'wm') _refreshWm()
      if (m.event?.type === 'gen') _refreshDs()
    } else if (m.type === 'status') {
      status = m
      if (m.supported === false) dsFacts = { supported: false }
      if (_holdsSeed(m.info)) { _maybePersist(); _noteFiles() }
      if (m.info?.eth && Object.keys(m.info.eth).length) ethHeld()
    }
  }

  /** One answer (`m`: {id, ok, res, tm}) handed to its asker, if it is still waiting. */
  function _answer(m, at) {
    const r = pending.get(m.id)
    if (!r) return
    // (2026-12-19, diagnostics) the op's times: this page's send and this delivery around the worker's own (`tm`)
    _noteOp(sentOf.get(m.id), m.tm, at)
    pending.delete(m.id); r(m.ok ? (m.res ?? null) : null)
  }

  /** ⭐ (2026-12-23, ./readSchedule) The batch closed: the urgent reads held in it leave now, in ONE message (a single read
   *  goes as the plain `read` it always was). Each keeps its own id: its answer, timeout and times are its own. */
  function _flushBatch() {
    if (!batchQ.length) return
    const msgs = batchQ.splice(0)
    const w = worker
    if (!w || dead) { for (const m of msgs) { const r = pending.get(m.id); if (r) { pending.delete(m.id); r(null) } } return }
    try {
      if (msgs.length === 1) w.postMessage(msgs[0])
      else { w.postMessage({ op: 'readBatch', id: nextId++, reads: msgs }); sched.batches++; sched.batched += msgs.length }
    } catch {
      for (const m of msgs) { const r = pending.get(m.id); if (r) { pending.delete(m.id); r(null) } }
    }
  }

  /** ⭐ (2026-12-23, ./readSchedule) Hand the answer `out` of key `k` (symbol `sym`) over now, or, when nothing on the path of
   *  the next key waits for it (answerMayWait, and no ask in earnest since it left), at an idle moment: the copy is in the
   *  cache already, so a peek finds it meanwhile; an ask in earnest (getBars urgent), the name typed again, or dispose
   *  hands it over at once. Never another copy, never null in its place. */
  function _handOver(k, sym, st, out) {
    if (!schedOn || st.hot || dead) return out
    let wait = false
    try { wait = answerMayWait(sym) } catch { wait = false }
    if (!wait) return out
    return new Promise((resolve) => {
      let done = false
      const release = (early = false) => {
        if (done) return
        done = true
        if (heldAnswers.get(k)?.release === release) heldAnswers.delete(k)
        sched.released++
        if (early) sched.early++
        resolve(out)
      }
      const prev = heldAnswers.get(k)
      heldAnswers.set(k, { sym: String(sym).toUpperCase(), release })
      if (prev) prev.release(true)
      sched.held++
      // ⭐ (2026-12-26) INPUT FIRST, rule 2 (see INPUT_FIRST_KEY): at an idle moment it is handed over, unless the member is
      // still typing past it (its asker would build rows nobody paints, in front of the next key): then the next idle one
      const since = now()
      const onQuiet = () => {
        if (done) return
        let still = false
        if (firstOn && !dead && st.typed === true) { try { still = answerMayWait(sym) && now() - since < HELD_TYPING_MAX_MS } catch { still = false } }
        if (!still) { release(false); return }
        sched.rehold++
        try { quiet(onQuiet) } catch { release(false) }
      }
      try { quiet(onQuiet) } catch { release(false) }
    })
  }
  /** Every held answer whose name is on the path of the next key again (the member typed it back): handed over now.
   *  ⭐ (2026-12-26) INPUT FIRST: only one typed BACK to (readSchedule onTypedPath: the top or the guess now). One freed for
   *  any other reason (the session ENDED: Enter, the search closed) is not handed over in that key's task: its idle
   *  callback hands it over (an ask in earnest, Enter's own read of it, still takes it at once: getBars). */
  function _releaseTyped() {
    for (const h of [...heldAnswers.values()]) {
      let now_ = false
      if (firstOn) { try { now_ = onTypedPath(h.sym) } catch { now_ = false } }
      else { try { now_ = !answerMayWait(h.sym) } catch { now_ = true } }
      if (now_) h.release(true)
    }
  }

  /** (2026-12-19, diagnostics) Keep one answered op's times (opTimes): `o` its sentOf entry, `tm` the worker's stamps
   *  (workerCore onMessage; none from an older worker), `at` this page's delivery. The entry is handed to the asker
   *  (`o.onTime`), which stamps its own continuation's end (`c`). Never throws. */
  function _noteOp(o, tm, at) {
    try {
      if (!o) return
      const w = tm && typeof tm === 'object' ? tm : {}
      const e = { op: o.op, sym: o.sym, tf: o.tf, u: o.u, n: o.n, bg: o.bg, s: o.s, r: w.r, sv: w.s, o: w.o, e: w.e, p: w.p, pc: w.pc === 1 ? 1 : 0, m: at, c: null }
      opLog.push(e)
      if (opLog.length > OP_LOG_MAX) opLog.splice(0, opLog.length - OP_LOG_MAX)
      if (typeof o.onTime === 'function') o.onTime(e)
    } catch { /* diagnostics only */ }
  }

  /** One message to the worker and its answer. `timeoutMs` > 0: unanswered after that long, it resolves null and is
   *  forgotten (an answer that arrives later finds no entry and is ignored). The timer never outlives its answer.
   *  `onTime` (diagnostics): handed the op's times when its answer arrives (_noteOp). */
  function _call(msg, timeoutMs = 0, onTime = null) {
    const w = _worker()
    if (!w) return Promise.resolve(null)
    const id = nextId++
    return new Promise((resolve) => {
      let timer = null
      const done = (v) => { sentOf.delete(id); if (timer != null) { clearTimer(timer); timer = null } resolve(v) }
      pending.set(id, done)
      let s = null
      try { s = stamp() } catch { s = null }
      sentOf.set(id, { op: msg?.op ?? null, sym: msg?.sym ?? null, tf: msg?.tf ?? null, at: now(), s, u: msg?.urgent === true ? 1 : 0, n: pending.size - 1, bg: backgroundOut, onTime })
      if (timeoutMs > 0) {
        timer = setTimer(() => {
          timer = null
          if (pending.get(id) !== done) return
          pending.delete(id)
          sentOf.delete(id)
          readTimeouts++
          resolve(null)
        }, timeoutMs)
      }
      // ⭐ (2026-12-08) THE SERVER'S CLOCK RIDES EVERY ASK (lib/serverClock.serverSkewMs: the server's time minus this
      // member's clock, learned from this page's answers): the worker has no samples of its own, and its minute feed and
      // ET day read the server's time with it (workerCore). Not known yet: nothing is sent and the worker keeps its own.
      let k = null
      try { k = skew() } catch { k = null }
      const out = { ...msg, id, ...(Number.isFinite(k) ? { skew: k } : {}) }
      // ⭐ (2026-12-23, ./readSchedule) an URGENT read asked while a board's batch is open waits for the batch (_flushBatch):
      // in its synchronous phase (it leaves at the end of the batch's `fn`, in this task), or in its tail for any name but
      // the one typed NOW, whose read never waits for later turns (review of #6215: leaves at once, as before)
      let batched = false
      let top = false
      try {
        const phase = schedOn && msg?.op === 'read' && msg.urgent === true ? batchPhase() : null
        top = phase != null && isTypedTop(msg.sym)
        batched = phase === 'sync' || (phase === 'tail' && !top)
      } catch { batched = false }
      if (batched) {
        // (the name typed now is answered alone, at once, never after its siblings: workerCore _readBatch `now`)
        batchQ.push(top ? { ...out, now: true } : out)
        try { noteBatchJoin() } catch { /* the batch closes on its own count */ }
        return
      }
      try { w.postMessage(out) } catch { pending.delete(id); done(null) }
    })
  }

  /** Take `k` out of the ask it waits in: its {send, drop}, or null when it is not waiting. */
  function _take(k) {
    const ask = askOf.get(k)
    if (!ask) return null
    const w = ask.get(k)
    ask.delete(k)
    askOf.delete(k)
    if (!ask.size && ask !== openAsk) _forget(ask)
    return w
  }

  /** Take an ask with nothing left waiting out of the list (the open one stays until its task is over). */
  function _forget(ask) {
    const i = asks.indexOf(ask)
    if (i >= 0) asks.splice(i, 1)
  }

  /** Put a background read in this task's ask; past the bound, drop the last read of the oldest ask. */
  function _wait(k, w) {
    if (!openAsk) {
      const mine = new Map()
      openAsk = mine
      asks.push(mine)
      setTimer(() => { if (openAsk === mine) openAsk = null; if (!mine.size) _forget(mine) }, 0)
    }
    openAsk.set(k, w)
    askOf.set(k, openAsk)
    if (askOf.size <= waitingMax) return
    for (const ask of asks) {
      if (!ask.size) continue
      let last
      for (const key of ask.keys()) last = key
      _take(last).drop()
      return
    }
  }

  /** Send waiting background reads while the worker holds fewer than `backgroundMax` of them: the newest ask
   *  first, each ask in the order it was asked. */
  function _pump() {
    while (backgroundOut < backgroundMax && askOf.size) {
      let ask = null
      for (let i = asks.length - 1; i >= 0 && !ask; i--) if (asks[i].size) ask = asks[i]   // (the open ask may be empty)
      if (!ask) break
      _take(ask.keys().next().value).send(true)
    }
  }

  /** One read of `k`, on its lane: the worker's answer (columns or null), or null when it was dropped (`st.dropped`). */
  function _read(k, sym, tf, urgent, st) {
    let settle
    const raw = new Promise((resolve) => { settle = resolve })
    const send = (background) => {
      if (background) backgroundOut++
      // (the urgent lane says so: the member's own read pauses the leader's pack download; the leader's feed replay
      // yields to it every slice and never waits on its I/O, workerCore)
      _call({ op: 'read', sym, tf, ...NO_EXT, ...PIECE, ...(background ? {} : { urgent: true }) }, readTimeoutMs, (e) => { st.tm = e }).then((res) => {
        if (background) backgroundOut--
        settle(res)
        _pump()
      })
    }
    // a dropped read is forgotten at once, so the key's next ask in this same task is a read of its own
    const drop = () => { st.dropped = true; if (st.p && reads.get(k) === st.p) reads.delete(k); settle(null) }
    if (urgent) send(false)
    else if (backgroundOut < backgroundMax) send(true)
    else _wait(k, { send, drop })
    return raw
  }

  function _put(k, cols) {
    _del(k)
    const bytes = _bytesOf(cols)
    cache.set(k, { cols, at: now(), bytes })
    cacheBytes += bytes
    while (cache.size > cacheMax || (cacheBytes > cacheMaxBytes && cache.size > 1)) _del(cache.keys().next().value)
  }

  const _visibleNow = () => { try { return visible() !== false } catch { return true } }
  /** Tell the leader whether this page is looked at (it starts the live feed on the first call). */
  // (openedAt / sentAt: the leader's timing of its feed only, workerCore liveTiming)
  const _report = () => {
    let t0 = null
    try { t0 = openedAt() } catch { t0 = null }
    return _call({ op: 'live', visible: _visibleNow(), sentAt: now(), ..._eth(), ..._keep(), ...(Number.isFinite(t0) ? { openedAt: t0 } : {}) })
  }

  /** Ask the leader to bring the seed up to date (`recheck`: a long-lived page's periodic ask, which the leader bounds). */
  function _askIngest(recheck) {
    lastIngestAt = now()
    // a page left on for days keeps the run stamp fresh on this beat (review of #2563 round 2), no timer of its own
    if (recheck) _noteFiles()
    if (seedOn == null) { try { seedOn = firstSeedNow() !== false } catch { seedOn = true } }
    const msg = { op: 'ingest', manifestUrl: manifestUrl(), ...(recheck ? { recheck: true } : {}), ...(seedOn ? { inView: [...inView] } : {}), ...NO_EXT, ..._ethAsk(), ..._expiredDAsk() }
    let ask = null
    try { ask = diskSpace() } catch { ask = null }
    if (!ask || typeof ask.then !== 'function') return _call(msg)   // a browser: as before
    // the desktop app: the PC's free disk first (DISK_ASK_MS at most), then the same ask with `disk`
    let timer = null
    const late = new Promise((resolve) => { timer = setTimer(() => resolve(null), DISK_ASK_MS) })
    // ⛔ (TERM-033) a bridge that FAILS is not one that answered "unknown": the failure is counted (`diskAskErrors`)
    // and named, then the ask goes out without `disk` exactly as for no answer (the engine keeps every pack)
    const failed = (e) => { diskAskErrors++; return { failed: String(e?.message || e || 'error') } }
    return Promise.race([Promise.resolve(ask).catch(failed), late]).then((d) => {
      if (timer != null) clearTimer(timer)
      const free = d?.free, total = d?.total
      const ok = Number.isFinite(free) && Number.isFinite(total) && free >= 0 && total > 0
      // `at` (the shell's statfs time): the engine applies a measure only if it is newer than the last one it applied
      return _call(ok ? { ...msg, disk: { free, total, ...(Number.isFinite(d.at) ? { at: d.at } : {}) } } : msg)
    })
  }

  /** An urgent read's timeframe is on screen. One first seen after the first ingest ask is told to the leader at once
   *  (see the header): a re-check, so with no ingest waiting it costs no manifest. */
  function _noteInView(tf) {
    // (a W / M chart names D first: its pack answers only beside the D copy; D itself, unless this browser's '0' says not)
    if (FIRST_SEED_NEEDS_D.includes(tf) && _dNamed()) _noteInView(FIRST_SEED_D)
    if (inView.has(tf) || !(FIRST_SEED_TFS.includes(tf) || (tf === FIRST_SEED_D && _dNamed()))) return
    inView.add(tf)
    if (seedOn) _call({ op: 'ingest', manifestUrl: manifestUrl(), recheck: true, inView: [tf], ...NO_EXT, ..._ethAsk(), ..._expiredDAsk() })
  }

  /** The member's own Off, read FRESH (the key exactly '0': switch.deviceStoreKeyNow 'off'). Never throws. */
  const _memberOff = () => { try { return keyNow() === 'off' } catch { return false } }
  /** The member's Off reached this page load: stop exactly as for a kill (shutdown), and tell the page (the kill's latch:
   *  device rows already held stop painting). For good: nothing starts it again in this load. */
  function _stopForOff() {
    offStopped = true
    try { onStop() } catch { /* the latch is a speed-up of the refusal only */ }
    api.shutdown()
  }

  /** On every visible beat (and on becoming visible): a kill read fresh stops this client for good (M9), and so does the
   *  member's Off read fresh (Z-1); else a re-check that is due is asked at idle (M2). Never while hidden: the callers
   *  ask only when visible. */
  function _whileVisible() {
    if (dead) return
    let k = false
    try { k = killed() === true } catch { k = false }
    if (k) { api.shutdown(); return }
    if (_memberOff()) { _stopForOff(); return }
    if (recheckQueued || now() - lastIngestAt < recheckMs) return
    recheckQueued = true
    idle(() => {
      recheckQueued = false
      if (dead || !_visibleNow()) return     // hidden meanwhile: the next visible beat asks
      _askIngest(true)
    })
  }

  /** Back from hidden: the visible report at the next idle (one queued at a time). It is what restarts the feed's catch-up
   *  (liveFeed.visible -> consumer.syncNow), so it waits for a quiet page like the first one did. */
  function _reportVisibleAtIdle() {
    if (visibleQueued) return
    visibleQueued = true
    idle(() => {
      visibleQueued = false
      if (dead || !_visibleNow()) return     // hidden again meanwhile: that report already went
      _report()
    })
  }

  if (schedOn) {
    try { offBatch = onBatchClose(_flushBatch) } catch { offBatch = null }
    try { offTyped = onTypedNames(_releaseTyped) } catch { offTyped = null }
  }

  const api = {
    start() {
      if (offStopped) return api
      // the FIRST start of this page load: the member picked Off since the switch decided ON (Z-1): never start
      if (!ingestAsked && _memberOff()) { _stopForOff(); return api }
      _worker()
      if (!ingestAsked) {
        ingestAsked = true
        _refreshWm()
        _refreshAbsent()   // (2026-12-06) one small question, answered once the leader's packs are open
        _refreshDs()       // (2026-12-08) ...and the switch report's `ds` facts, so the first switch reads them
        // this browser now runs the store: its worker may write files (removed later only for the member's '0', a
        // purge, or 30 days unused off by default: source.js); the stamp is the stale rule's clock
        try { noteFiles(now()) } catch { /* storage blocked */ }
        // ⭐ THE FEED AT OPEN (see the header): one ask now, while visible; the leader starts a feed whose seed serves
        let atOpen = false
        try { atOpen = feedAtOpen() !== false && _visibleNow() } catch { atOpen = false }
        if (atOpen) {
          let t0 = null
          try { t0 = openedAt() } catch { t0 = null }
          _call({ op: 'live', visible: true, atOpen: true, sentAt: now(), ..._eth(), ..._keep(), ...(Number.isFinite(t0) ? { openedAt: t0 } : {}) })
        }
        afterPaint(() => idle(() => {
          if (dead) return
          if (_memberOff()) { _stopForOff(); return }     // Off picked before the first paint: the download never begins
          _askIngest(false)
          _report()
          // the account's hours became known (or were turned on) after that ask: asked for now
          try { onEthPacks(() => { if (!dead && _visibleNow()) _askIngest(true) }) } catch { /* the next re-check asks */ }
          // hidden: reported at once (the leader's feed keeps polling until 90 s after the last visible report: liveFeed
          // VISIBLE_FRESH_MS); visible again: the report at the next idle, never inside
          // the event (see THE FEED'S CATCH-UP WAITS FOR A QUIET PAGE above); the kill and re-check look as before
          try { onVisibilityChange(() => { if (!_visibleNow()) { _report(); return } _reportVisibleAtIdle(); _whileVisible() }) } catch { /* no document */ }
          try { beat = setIntervalFn(() => { if (_visibleNow()) { _report(); _whileVisible() } }, VISIBLE_HEARTBEAT_MS) } catch { /* no timers */ }
        }))
      }
      return api
    },
    peekBars(sym, tf) {
      if (!sym || !SERVED.has(String(tf))) return null
      const k = keyOf(sym, tf)
      const c = cache.get(k)
      if (!c) return null
      if (now() - c.at > cacheTtlMs) { _del(k); return null }
      cache.delete(k)
      cache.set(k, c)
      return c.cols
    },
    /** `urgent`: the member's own ask (see TWO LANES above); anything else takes the background lane.
     *  ⭐ `newerThan` (review of #2558, P4-L2): the `through` of the copy the caller holds and has REFUSED (the store's device
     *  rule: short of its current bucket). A cached copy no newer than that is not the answer: the worker is asked (the
     *  read in flight for the key, if any, is joined, never doubled), on the same lane as any other read. Every read that
     *  does not say keeps the cache exactly as before. */
    // (2026-12-23, ./readSchedule) `handNow`: handed over the moment it lands, never held for an idle page (a cache fill: prefetch
    // deviceAhead, whose caller's slot waits for it)
    getBars(sym, tf, { urgent = false, newerThan = null, handNow = false } = {}) {
      tf = String(tf)
      if (!sym || !SERVED.has(tf)) return Promise.resolve(null)
      if (urgent === true) _noteInView(tf)
      const hit = api.peekBars(sym, tf)
      if (hit && !(Number.isFinite(newerThan) && !(hit.through > newerThan))) return Promise.resolve(hit)
      const k = keyOf(sym, tf)
      const running = reads.get(k)
      if (running) {
        // asked for in earnest while it waits its turn: it goes now (already sent: the answer is on its way)
        // ...or, asked for again by a warm, it joins this task's ask: the newest, served first
        const w = _take(k)
        if (w) { if (urgent === true) w.send(false); else _wait(k, w) }
        // (2026-12-23, ./readSchedule) asked for in earnest: its answer is handed over the moment it lands (or now, if held)
        if (urgent === true || handNow === true) { const rs = readSt.get(k); if (rs) rs.hot = true; heldAnswers.get(k)?.release(true) }
        return running
      }
      // (review of #6215) a FRESH urgent read of a name already off the path is somebody's ask in earnest (not the typed lane's
      // read of what was then its top): never held
      let offPath = false
      if (urgent === true) { try { offPath = answerMayWait(sym) } catch { offPath = false } }
      // (`typed`, round 2: an URGENT read asked while its name was on the typing path, the typed lane's own: only such a read is
      // held past its first idle callback; a plain read of a `seen` name, a board panel's refresh, is not: INPUT FIRST rule 2)
      const st = { dropped: false, p: null, hot: handNow === true || offPath, typed: urgent === true }
      const S = String(sym).toUpperCase()
      const p = _read(k, S, tf, urgent === true, st).then((res) => {
        let out = null
        if (res && res.t?.length) { const cols = Object.freeze(res); _put(k, cols); out = cols }
        if (st.tm) { try { st.tm.c = stamp() } catch { /* diagnostics only */ } }   // (opTimes `cont`: this client's own continuation)
        // ⭐ (2026-12-23, ./readSchedule) cached above in any case; handed over now, or at an idle moment (_handOver)
        return out ? _handOver(k, S, st, out) : out
      }).finally(() => { if (reads.get(k) === p) reads.delete(k); if (readSt.get(k) === st) readSt.delete(k) })
      readSt.set(k, st)
      st.p = p
      if (!st.dropped) reads.set(k, p)
      return p
    },
    async warm(syms, tf) {
      tf = String(tf)
      if (!SERVED.has(tf)) return 0
      const want = [...new Set((syms || []).filter(Boolean).map((s) => String(s).toUpperCase()))].filter((s) => !api.peekBars(s, tf))
      if (!want.length) return 0
      const res = await _call({ op: 'readMany', syms: want, tf, ...NO_EXT })
      let n = 0
      if (Array.isArray(res)) res.forEach((cols, i) => { if (cols && cols.t?.length) { _put(keyOf(want[i], tf), Object.freeze(cols)); n++ } })
      return n
    },
    /**
     * (2026-12-06) SYNCHRONOUS: did the nightly build PROVE `sym` has no bars at `tf`, by the list this page holds now?
     * True only for a symbol on the leader's vouched list of that timeframe, before the list's `until`. False for anything
     * else: no list yet, a stopped client, another timeframe, a time past `until` (fail closed: the chart asks as before).
     */
    isAbsent(sym, tf) {
      if (dead || !sym) return false
      const a = absent.get(String(tf))
      // (`until` and each reason's end are the leader's, on the server's clock: workerCore `clock`; review of #4330)
      const S = String(sym).toUpperCase()
      if (!a) return false
      // (2026-12-08) a symbol named under a reason holds to that reason's end (sessions.absentClaimUntil), the plain list to `until`
      const r = a.why.get(S)
      if (r) return serverClock() < (a.long.has(S) ? a.untilOf.get(r) : a.until)
      return a.set.has(S) && serverClock() < a.until
    },
    /** (2026-12-10) SYNCHRONOUS: may this page build `sym`'s W / M from its D copy (the build's own list)? */
    wmFromDaily(sym) { return !dead && !!sym && wmNamed.has(String(sym).toUpperCase()) },
    /** (2026-12-08) The server's no-data reason for an `isAbsent` symbol the list names under one (`delisted`), else null
     *  (not absent, or the plain list: the provider has none). Same guards as isAbsent. */
    absentReason(sym, tf) {
      if (!api.isAbsent(sym, tf)) return null
      return absent.get(String(tf)).why?.get(String(sym).toUpperCase()) || null
    },
    info() { return _call({ op: 'info' }) },
    /**
     * ⭐ (2026-12-08) THE SWITCH-SPEED REPORT'S `ds` FOR A CHART OF `tf` (a file timeframe: '1', '5', ... 'D', W / M packs),
     * from what this page last heard (no worker question in the call: facts older than DS_TTL_MS ask again, after it):
     *   'off:stored-0'  the member's Off stopped this client     'no-worker'  the worker failed
     *   'starting'      no answer yet                            'no-opfs'    the leader has no engine (no OPFS sync access)
     *   'no-quota'      the pack is not held for want of room    'seeding'    the pack is not held yet
     *   'gap'           held, but the minute feed has a regular-session hole today (no intraday copy is served)
     *   'ready'         held, no hole
     *   'held:no-room'  held, but a "no room" stands for it (P5, 2026-12-12): its next build cannot land, so what it
     *                   paints may be an older build's (before 'gap': the room is what to count)
     * Field data only: read by no decision.
     */
    dsOf(tf) {
      if (offStopped) return 'off:stored-0'
      if (dead) return 'no-worker'
      if (ingestAsked && !(now() - dsAskedAt < DS_TTL_MS)) _refreshDs()   // (never the ask that starts a worker)
      const f = dsFacts
      if (!f) return 'starting'
      if (f.supported === false) return 'no-opfs'
      const T = String(tf)
      if (!f.held.has(T)) return f.noRoom.has(T) ? 'no-quota' : 'seeding'
      if (f.noRoom.has(T)) return 'held:no-room'
      return f.gap && /^\d+$/.test(T) ? 'gap' : 'ready'   // (gapRth refuses the intraday copies only: live.js)
    },
    /** Diagnostics: the leader's minute feed, timed (workerCore liveTiming: when it was asked and started, each catch-up
     *  in phases, the overlay's `through` now), or null. */
    liveTiming() { return _call({ op: 'liveTiming' }) },
    /** Diagnostics: this page's requests still unanswered, sent or waiting their turn (a held arrow's backlog). */
    inFlight() { return pending.size + askOf.size },
    /** (diagnostics, 2026-12-09: the 12-09 miss ledger's 4 s hangs and switches with no record) WHAT THE WORKER STILL
     *  OWES THIS PAGE, AND WHERE: `sent` the unanswered messages in the order sent (`pos` 0 = the oldest: what the worker
     *  is most likely working on), each {op, sym, tf, ms since sent, pos}, at most `max`; `sentN` all of them; `waiting`
     *  the background reads not sent yet (their asks, client TWO LANES). Read by the switch's record (useSymbolHandoff
     *  noteDeviceFor), by nothing that decides. */
    pendingOps(max = 8) {
      const t = now()
      const sent = []
      let pos = 0
      for (const o of sentOf.values()) {
        if (sent.length < max) sent.push({ op: o.op, sym: o.sym, tf: o.tf, ms: Math.max(0, Math.round(t - o.at)), pos })
        pos++
      }
      return { sent, sentN: sentOf.size, waiting: askOf.size }
    },
    /** ⭐ (2026-12-19, DIAGNOSTICS: perf/device-read-timing) WHERE AN ANSWERED OP'S TIME WENT, newest last, at most `max`:
     *  only (`sym`, `tf`) when named, only ops sent at or after `since` (page performance.now ms) when named. Each
     *  {op, sym, tf, u (1: urgent), n (messages already unanswered when sent), bg (background reads out then), at (sent,
     *  page performance.now ms), q (sent -> the worker took it: its queue), sv (-> the leader's serve began), open (-> the
     *  read's opens done), read (-> the engine's read done), out (-> posted), dl (posted -> this page's onmessage: the
     *  page's own queue), cont (-> this client's continuation done), tot (sent -> cont, or -> onmessage), pc (1: waited for
     *  a piece)}, ms to 0.1; a part the worker did not stamp (not a read, an older worker, a follower tab's leader) is null.
     *  Read by the switch's record (useSymbolHandoff `rt`) and window.__uctDeviceOps, by nothing that decides. */
    opTimes({ sym = null, tf = null, since = null, max = 8 } = {}) {
      const S = sym != null ? String(sym).toUpperCase() : null
      const T = tf != null ? String(tf) : null
      let org = 0
      try { org = pageOrigin() } catch { org = 0 }
      const d = (a, b) => (Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) * 10) / 10 : null)
      const out = []
      for (let i = opLog.length - 1; i >= 0 && out.length < max; i--) {
        const e = opLog[i]
        if (S != null && String(e.sym ?? '').toUpperCase() !== S) continue
        if (T != null && String(e.tf) !== T) continue
        const at = Number.isFinite(e.s) ? Math.round((e.s - org) * 10) / 10 : null
        if (since != null && !(at >= since)) continue
        const sv = Number.isFinite(e.sv) ? e.sv : null
        out.push({ op: e.op, sym: e.sym, tf: e.tf, u: e.u, n: e.n, bg: e.bg, at, q: d(e.s, e.r), sv: d(e.r, sv), open: d(sv, e.o), read: d(e.o, e.e),
          out: d(Number.isFinite(e.e) ? e.e : e.r, e.p), dl: d(e.p, e.m), cont: d(e.m, e.c), tot: d(e.s, Number.isFinite(e.c) ? e.c : e.m), pc: e.pc })
      }
      return out.reverse()
    },
    /** (2026-12-23, diagnostics: ./readSchedule) batches sent and the reads in them; answers held for an idle page, handed
     *  over, and handed over early (an ask in earnest, the name typed again, dispose); held now; on (the READ_SCHEDULE_KEY). */
    readScheduleStats() { return { on: schedOn, inputFirst: firstOn, ...sched, holding: heldAnswers.size, inbox: inbox.length } },
    /** Diagnostics: the asks held (each with a read still waiting, plus the one this task is filling). */
    asksHeld() { return asks.length },
    /** Diagnostics: reads the worker did not answer within READ_TIMEOUT_MS. */
    readTimeouts() { return readTimeouts },
    /** Diagnostics: the desktop bridge's free-disk asks that failed (each one's ingest ask went out without `disk`). */
    diskAskErrors() { return diskAskErrors },
    /** Diagnostics: which file the copy this page holds of (sym, tf) came from, 'main' | 'ext' (the leader marks a copy
     *  from an EXT pack), or null when the page holds none now. No worker question, and the cache is not touched. */
    packOf(sym, tf) {
      const c = sym ? cache.get(keyOf(sym, String(tf))) : null
      return c ? (c.cols.ext === true ? 'ext' : 'main') : null
    },
    /** Diagnostics: the worker's rule behind what getBars answers (engine.why), or null with no engine yet. */
    why(sym, tf) { return sym ? _call({ op: 'why', sym: String(sym).toUpperCase(), tf: String(tf), ...NO_EXT }) : Promise.resolve(null) },
    status: () => ({ ...(status || {}), storage: { ...persist } }),
    cacheSize: () => cache.size,
    /** Diagnostics: the bytes of columns the synchronous cache holds (SYNC_CACHE_MAX_BYTES). */
    cacheBytes: () => cacheBytes,
    /** Stop for good (a kill reached this open page, M9): the worker is terminated and never started again (its leader
     *  lock goes with it, and with it the minute feed this tab ran); the visible beat stops. Every read answers null. */
    shutdown() {
      dead = true
      if (beat != null) { try { clearIntervalFn(beat) } catch { /* gone */ } beat = null }
      api.dispose()
    },
    dispose() {
      if (ethTimer != null) { clearTimer(ethTimer); ethTimer = null }
      const left = []
      for (const ask of asks) for (const w of ask.values()) left.push(w)
      asks.length = 0
      askOf.clear()
      openAsk = null
      for (const w of left) w.drop()
      // (2026-12-23, ./readSchedule) a held answer is handed over (it is an answer: never null in its place); a batch not
      // yet sent answers null like every other unanswered read
      for (const h of [...heldAnswers.values()]) h.release(true)
      heldAnswers.clear()
      batchQ.length = 0
      inbox.length = 0   // (2026-12-26) messages deferred behind an input: every asker is answered null below, as before
      try { offBatch?.() } catch { /* gone */ } offBatch = null
      try { offTyped?.() } catch { /* gone */ } offTyped = null
      for (const r of pending.values()) r(null)
      pending.clear()
      sentOf.clear()
      cache.clear()
      cacheBytes = 0
      absent = new Map()
      wmNamed = new Set()
      setDeviceWmNamed(false)
      whyBuilt = []
      try { worker?.terminate() } catch { /* gone */ }
      worker = null
    },
  }
  return api
}

let _default = null
/** The page's one client. ⭐ (2026-12-08) `window.__uctDeviceSpace()` in DevTools: why a pack is not on this computer
 *  (workerCore `info`.space: the packs and bytes held, the free-space verdict, Data Saver, each missing file's reason). */
export function getDeviceClient() {
  if (!_default) {
    _default = createDeviceClient()
    // ...and `window.__uctDeviceInfo()`: all of it (the packs held; `live`: today's feed and its `resyncs`)
    try { if (typeof window !== 'undefined') { window.__uctDeviceSpace = () => _default.info().then((i) => i?.space ?? null); window.__uctDeviceInfo = () => _default.info(); window.__uctDeviceOps = (o) => _default.opTimes(o) } } catch { /* locked-down host */ }
  }
  return _default
}
