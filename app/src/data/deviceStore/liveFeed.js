// app/src/data/deviceStore/liveFeed.js — runs the universe minute-frame consumer for the device
// store, in the LEADER's worker (one per browser, whatever the number of tabs), feeding live.js.
//
// LAZY BY WHERE IT LIVES: the consumer (lib/minuteFrames: decoder, rollup, poller) is imported
// STATICALLY here, so it is part of the device store's worker chunk and nothing else: the worker itself
// is created only when the switch is on, and the feed starts after the page's first chart paint
// (client.js asks; workerCore.js decides). ⛔ Never a dynamic import() in the worker's graph: the app
// builds workers as IIFE (vite `worker.format`), which cannot code-split, and `vite build` refuses it
// (CI run 44761382435). Inside the worker a second lazy step would buy nothing anyway.
//
// VISIBILITY (CLAUDE.md speed rule 6). A worker cannot see a page. Every tab reports whether the
// app is visible (lib/deskVisibility.isAppVisible: hidden tab or hidden desktop desk) when it changes
// and once a minute while visible; the feed counts as visible while a visible report is younger than
// VISIBLE_FRESH_MS. A closed tab stops reporting, so a browser with no visible tab stops polling.
//
// RE-SYNC. A gap this device caused (frames that EXIST but never arrived: `not-received`,
// `link-mismatch`) is repaired by starting over: a fresh consumer replays the day file (today.bin)
// into a cleared overlay, exactly what a device that was live all day holds. Bounded (RESYNC_MIN_MS
// apart, RESYNC_MAX_PER_DAY a day): a gap the PUBLISHER has (`not-published`, `incomplete`) is in
// the day file too, so re-reading cannot repair it; the overlay stays unusable until tomorrow and
// the charts ask the server (live.js). Nor does a frame the decoder REFUSED (`refused`: the publisher's
// own bytes, the same in the day file). A new seed with more symbols re-syncs too (resync('seed')).
// ⭐ (2026-12-09) UNLESS THE PUBLISHER REPAIRED IT: the publisher now repairs its own holes and declares it in head.json;
// the consumer tells this feed (`repaired`) when the repair covers every publisher gap held here, and the feed re-syncs
// through the day file, which holds the repaired minutes. Not bound by RESYNC_MAX_PER_DAY (a repair is the publisher's
// own word, rare), but taken at most REPAIR_RESYNCS_PER_REPAIR times per repair, RESYNC_MIN_MS apart: a day file that
// does not hold what the head declared can never make a device re-read it every minute.
// ⭐ (2026-12-21) THE REPLAY IS LAZY (consumer.js `lazyReplay`, on here): the overlay is pointed at the CURRENT consumer's
// rollup (`overlay.setEnsure`), so a read applies the rows it still queues for that symbol; a replaced or stopped
// consumer's rollup is asked nothing.
// ⭐ (2026-12-21) THE DAY SNAPSHOT (consumer.js `snapshot`, on here): a consumer that holds nothing of the day reads the
// head's snapshot in part (the frames' chain and the shards of the symbols last read here, `priority`) instead of the
// whole day file. The overlay asks the CONSUMER (`ensure`): it refuses a symbol whose shard is not in yet and asks for
// that shard. A snapshot that stops answering after its chain was applied (`snapLost`) starts the feed over, at most
// SNAP_LOSSES_MAX times IN A ROW (a snapshot read whole, `snapLoaded`, clears the count: two losses hours apart never
// turn snapshots off until the page is reloaded); after that this feed's consumers read the day file, as before.

import { createMinuteFrameConsumer } from '../../lib/minuteFrames/consumer'
import { etDateLabel } from '../../components/chart/barTime'
import { STORED_TFS } from './tfs'

export const VISIBLE_FRESH_MS = 90_000
export const RESYNC_MIN_MS = 120_000
export const RESYNC_MAX_PER_DAY = 6
export const REPAIR_RESYNCS_PER_REPAIR = 2
/** Snapshots lost after their chain was applied (consumer.js `snapLost`) before this feed stops reading snapshots. */
export const SNAP_LOSSES_MAX = 2
const RESYNCABLE = new Set(['not-received', 'link-mismatch'])

/**
 * @param {object} o
 * @param {object} o.overlay                 live.js createLiveOverlay()
 * @param {Function} [o.load]                () => {createMinuteFrameConsumer} (tests inject a fake)
 * @param {Function} [o.now]               the member's clock: the visibility window and the re-sync bound (durations)
 * @param {Function} [o.clock]             the SERVER'S time (workerCore `clock`: the pages' posted skew; default `now`):
 *                                           the consumer's (which minute file is due, today's ET day) and the re-sync's day
 * @param {(sym:string) => boolean} [o.accept]  symbols worth rolling up (the seed's): the rollup holds
 *                                           no state for any other (the feed carries 8.5-12k symbols)
 * @param {object} [o.consumerOpts]          extra options for createMinuteFrameConsumer (tests)
 * @param {(info:object) => void} [o.onFrame]  told each frame the LIVE consumer applied, after the overlay took it
 *                                           (its frameDone info). workerCore tells the pages (lib/minuteFrames/applied.js).
 *                                           It never reaches the overlay and can never cost it a frame.
 * @param {object|null} [o.keep]           today's frames kept across a page reload (lib/minuteFrames/dayKeep.js): ONE for the
 *                                           feed, handed to each consumer in turn; a replaced one can write nothing more to it
 * @param {() => boolean} [o.eth]            roll up the extended clock hours too (extHours.js); read per consumer
 * @param {(sym:string) => boolean} [o.ethKeeps]  ...of these tickers only, asked again each day (live.js ethKeeps); given, it
 *                                           decides alone: turned on while a consumer runs, the next day has them
 */
const _bundled = () => ({ createMinuteFrameConsumer })

export function createLiveFeed({ overlay, load = _bundled, now = () => Date.now(), clock = now, accept = null, consumerOpts = {}, onFrame = null, eth = () => false, ethKeeps = null, keep = null } = {}) {
  let mod = null
  let consumer = null
  let generation = 0          // ⛔ a stopped consumer's catch-up still in flight writes NOTHING (see _sinkFor)
  let starting = null
  let lastVisibleAt = -Infinity
  let lastResyncAt = -Infinity
  const resyncs = { day: null, n: 0, reasons: [] }
  /** The publisher's declared repairs taken: repairedAt -> { n, at } (see the header). */
  const repairsTaken = new Map()
  /** THE DAY SNAPSHOT (see the header): how many were lost; past SNAP_LOSSES_MAX the next consumers read the day file. */
  let snapLosses = 0

  /** A consumer's snapshot stopped answering after its chain was applied: start over (the day file after too many). */
  function onSnapLost() {
    snapLosses++
    api.resync('snapshot', { force: true })
  }

  /** The consumer says the publisher repaired every gap this device holds: re-sync from the day file (bounded). */
  function onRepaired(info) {
    const id = info?.repairedAt
    if (!Number.isFinite(id)) return
    const t = now()
    const took = repairsTaken.get(id) ?? { n: 0, at: -Infinity }
    if (took.n >= REPAIR_RESYNCS_PER_REPAIR || t - took.at < RESYNC_MIN_MS) return
    if (api.resync('repair', { force: true })) repairsTaken.set(id, { n: took.n + 1, at: t })
  }

  const isVisible = () => now() - lastVisibleAt < VISIBLE_FRESH_MS

  /** The sink of ONE consumer: once that consumer is replaced (a re-sync) or stopped, everything it
   *  still delivers (its catch-up does not stop with it) is dropped instead of landing in the overlay
   *  the next consumer is filling. */
  function _sinkFor(gen) {
    const live = () => gen === generation
    return {
      upsert: (...a) => { if (live()) overlay.sink.upsert(...a) },
      stale: (...a) => { if (live()) overlay.sink.stale(...a) },
      reset: (info) => { if (live()) overlay.sink.reset(info) },
      frameDone: (info) => {
        if (!live()) return
        overlay.sink.frameDone(info)
        if (onFrame) { try { onFrame(info) } catch { /* a listener never costs the overlay a frame */ } }
      },
      // a minute's EARLY file was applied (consumer.js): its symbols may be handed out through that minute (live.js)
      early: (info) => { if (live()) overlay.sink.early?.(info) },
      // the server's day rows after the close (codec FLAG_DAILY; live.js)
      daily: (info) => { if (live()) overlay.sink.daily?.(info) },
      // a patch proved this symbol's part of a publisher hole (consumer.js, rollup.applyProven): it reads again (live.js)
      proven: (...a) => { if (live()) overlay.sink.proven?.(...a) },
      // every shard of the snapshot this consumer read the day from is in: the losses before it are forgotten
      snapLoaded: () => { if (live()) snapLosses = 0 },
      // the snapshot this consumer read the day from is gone before all of it was in (consumer.js): start over
      snapLost: () => { if (live()) Promise.resolve().then(() => { if (live()) onSnapLost() }).catch(() => {}) },
      // the publisher repaired the hole this device holds (consumer.js): start over from the day file that has it
      repaired: (info) => { if (live()) Promise.resolve().then(() => onRepaired(info)).catch(() => {}) },
      gap(info) {
        if (!live()) return
        overlay.sink.gap(info)
        if (RESYNCABLE.has(info?.reason)) Promise.resolve().then(() => api.resync(info.reason)).catch(() => {})
      },
    }
  }

  /** The kept frames, for ONE consumer: once it is replaced it reads and writes none of them. */
  function _keepFor(gen) {
    if (!keep) return null
    const live = () => gen === generation
    return {
      open: (...a) => (live() ? keep.open(...a) : Promise.resolve(null)),
      cut: (...a) => { if (live()) keep.cut(...a) },
      add: (...a) => { if (live()) keep.add(...a) },
      repairedAt: (...a) => { if (live()) keep.repairedAt(...a) },
    }
  }

  function _create() {
    const gen = ++generation
    const c = mod.createMinuteFrameConsumer({
      sink: _sinkFor(gen), keep: _keepFor(gen), isVisible, now: clock, rollup: { tfs: ethKeeps || eth() === true ? [...STORED_TFS, '60e'] : [...STORED_TFS], ...(ethKeeps ? { only: { '60e': ethKeeps } } : {}), ...(accept ? { accept } : {}) },
      lazyReplay: true, snapshot: snapLosses < SNAP_LOSSES_MAX, ...consumerOpts,
    })
    // THE REPLAY IS LAZY (consumer.js): a read of a symbol applies the rows this consumer's rollup still queues for it
    // (the consumer's own `ensure` when it has one: it also knows a symbol whose snapshot shard is not in yet)
    const ensure = typeof c?.ensure === 'function' ? c.ensure : c?.rollup?.ensure
    overlay.setEnsure?.(typeof ensure === 'function' ? (name) => { if (gen === generation) ensure(name) } : null)
    return c
  }

  const api = {
    /** Start following (idempotent). Resolves once the consumer runs (or null when it cannot load). */
    start() {
      if (consumer) return Promise.resolve(consumer)
      if (!starting) {
        starting = Promise.resolve(load()).then((m) => {
          mod = m
          consumer = _create()
          consumer.start()
          return consumer
        }).catch(() => { starting = null; return null })
      }
      return starting
    },
    /** A tab says whether the app is visible to its member. Visible again → catch up now. */
    visible(v) {
      const was = isVisible()
      if (v) lastVisibleAt = now()
      if (v && !was && consumer) consumer.syncNow().catch(() => {})
    },
    /** Start over from the day file (bounded). Returns true when a re-sync began. `force` (a new seed):
     *  never refused by the bound, because the overlay holds nothing for the symbols the new seed added
     *  and would otherwise hand out a day that starts where they joined. */
    resync(reason = 'manual', { force = false } = {}) {
      if (!consumer || !mod) return false
      const t = now()
      const d = etDateLabel(Math.floor(clock() / 1000))   // the server's ET day, not the overlay's (a clear empties that)
      if (resyncs.day !== d) { resyncs.day = d; resyncs.n = 0 }
      if (!force && (t - lastResyncAt < RESYNC_MIN_MS || resyncs.n >= RESYNC_MAX_PER_DAY)) return false
      lastResyncAt = t
      resyncs.n++
      resyncs.reasons.push(reason)
      if (resyncs.reasons.length > 20) resyncs.reasons.shift()
      consumer.stop()
      // a new seed changes which tickers are kept, never the frames; any other reason is that the frames were not right
      if (reason !== 'seed') keep?.drop(reason)
      overlay.clear()
      consumer = _create()
      consumer.start()
      return true
    },
    stop() { generation++; consumer?.stop(); consumer = null; starting = null; overlay.setEnsure?.(null); keep?.close() },
    running: () => !!consumer,
    status: () => ({ running: !!consumer, visible: isVisible(), snapLosses, resyncs: { ...resyncs, reasons: [...resyncs.reasons] },
      consumer: consumer?.status?.() ?? null, overlay: overlay.state(), ...(keep ? { keep: keep.status() } : {}) }),
  }
  return api
}
