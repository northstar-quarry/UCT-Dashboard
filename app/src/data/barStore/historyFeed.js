// Older intraday bars for the BarStore, from the history lake at the edge (/api/hist,
// data/historyLake/source.js). network.js asks it first on every scroll-back of an intraday key
// and falls back to the server's /api/bars window when it has nothing (or the join disagrees).
//
//   olderBars(key, beforeT, { bars, signal }) -> { bars: [{t,o,h,l,c,v}], exhausted }
//
// `bars` holds the newest `want` bars strictly older than `beforeT`, oldest first, plus the bar AT
// `beforeT` when the lake has it, so the caller's seam rule (utils/historyPrepend.prependOlder:
// a >2% close mismatch at the join refuses the window) can compare the two series. `exhausted`
// means the lake holds nothing older than `beforeT` for this series.
//
// ⭐ ON BY DEFAULT FOR THE APP'S STORE since 2026-11-17 (index.js getBarStore): the edge route
// (`uctintelligence.com/api/hist/*` on bars-edge-router), its R2 bucket (`hist/`, 2003-09 to 2026-11-13,
// 36,676 symbols) and the member's entitlement cookie on Path=/api/hist (#1635) are live. Per browser,
// `localStorage['uct.historyLake']` = '0' turns it off and '1' forces it on. A store built directly
// (createBarStore, every suite) keeps the old default, OFF unless '1': a suite asks for the lake by name.
import { createHistorySource, periodsFor, seriesFor, rollBaseFor } from '../historyLake/source'
import { parseKey, isIntradayTf } from './types'
import { lakeTargetBars, etDateOf } from '../../utils/historyPrepend'
import { etMidnightEpoch, ROLL_BASE } from '../historyLake/adjust'
import { serverPrice, truthPrice, serverVolume } from '../deviceStore/price'

// (the lake's per-browser switch: data/historyLake/lakeIndex.js, a leaf the page's boot imports too; re-exported here)
export { HISTORY_LAKE_KEY, historyLakeEnabled, lakeOnByDefault } from '../historyLake/lakeIndex'
import { historyLakeEnabled, lakeOnByDefault } from '../historyLake/lakeIndex'

/**
 * ⛔ A LAKE BAR ENTERS THE STORE AT THE SERVER'S GRAIN (2026-12-17). The lake is the vendor's minute files aggregated at
 * 1e-6 and split-adjusted on the device (historyLake/adjust.js: raw / f), so its rows carried prices past 4 decimals and
 * fractional volumes (SOAR 60m 0.211623 / 133293.12, IBIO 0.80285 / 145776.973216, VEEAW 0.034854, TVIVW 0.267449)
 * where /api/bars serves the same bar at the store's grain (0.2116, 0.0349, 0.2674): the 2026-12-16 16:31Z sweep drew
 * them as "candles differ" (TVIVW, ECXWW, XSLLW, BRRWW) and repainted lake-first charts when the answer landed. Every
 * other device source already takes the server's grain at its boundary (deviceStore/live.js, barStore/minuteFeed.js):
 * the lake's rows take it here, through the same mirror of bars_fetch._px / _safe_volume (deviceStore/price.js). The
 * columns themselves stay the Python reference's (historyLake/source.test.js pins them to factors.py).
 *
 * ⭐ R5 (2026-12-22, one intraday truth): a raw lake price takes the ARBITER's 4 decimals, decimal half-up on its 1e-6
 * integer (deviceStore/price.js truthPrice), which is what the vendor's settled bars and so /api/bars carry: Python's
 * round of the float drew 0.7000 where the server has 0.7001 (the i2 sub-$1 half-ticks). A split-adjusted bar
 * (before the load's `rawFrom`, historyLake/source.js) keeps the server's rule: how the vendor rounds an adjusted
 * price was not measured (PR0 compared raw bars), and that path is PR7's.
 */
export function lakeBar(cols, i) {
  const px = cols.rawFrom != null && cols.t[i] < cols.rawFrom ? serverPrice : truthPrice   // adjusted: PR7's
  return {
    t: cols.t[i], o: px(cols.o[i]), h: px(cols.h[i]), l: px(cols.l[i]), c: px(cols.c[i]),
    v: serverVolume(cols.v[i]),
  }
}

/** The history feed the APP's store is built with (index.js getBarStore): a feed unless this browser
 *  says '0' (or, in the test runner, unless a suite says '1'); null otherwise. */
export function appHistoryFeed(mode, make = createHistoryFeed) {
  return historyLakeEnabled({ byDefault: lakeOnByDefault(mode) }) ? make() : null
}

/** The lake series of a BarStore key, or null when the lake does not carry it. A windowed (`@to=`) key carries its
 *  window's end `to` (epoch s: 23:59:59 ET of the window's ET date, the origin's `to=` cutoff); a plain key `to: null`. */
export function lakeSeriesOfKey(key) {
  const p = parseKey(key)
  if (!p || !isIntradayTf(p.tf)) return null
  const extended = p.cacheTf === '60e'
  const to = p.window ? windowEndOf(p.window.to) : null
  if (p.window && to == null) return null
  const dayStart = p.window ? etMidnightEpoch(etDateOf(p.window.to)) : null
  return { sym: p.sym, tf: p.tf, extended, series: seriesFor(p.tf, { extended }), to, dayStart }
}

/** ⭐ THE ORIGIN'S `to=` CUTOFF (api/services/bars_fetch `_get_bars_to_response`: `to_key` = 23:59:59 America/New_York
 *  of the `to` date) for a window whose `to` is `toUnix` (its ET date, network.barsUrl `etDateOf`). Null when unknown. */
export function windowEndOf(toUnix) {
  const iso = etDateOf(toUnix)
  if (!iso) return null
  const next = new Date(`${iso}T12:00:00Z`)
  next.setUTCDate(next.getUTCDate() + 1)
  try { return etMidnightEpoch(next.toISOString().slice(0, 10)) - 1 } catch { return null }   // (a DST day is 23 or 25 h)
}

/**
 * (2026-12-22) Does window `key` hold rows keyed AFTER its own cutoff? No window read answers such a row: they are the
 * series' first rows, landed because the window's date lies before the series starts (network `_beforeStartRows`). The
 * date box frames them as "the earliest" (StockChart `anchorEarliest`); a REPLAY, which never shows a bar after its
 * cutoff, reads the window as the empty one it is (useBarSnapshotBars). False for a plain key, or an unreadable window.
 */
export function windowHeldPastEnd(key, bars) {
  const to = parseKey(key)?.window?.to
  if (to == null || !Array.isArray(bars) || !bars.length) return false
  const end = windowEndOf(to)
  return end != null && bars[0].t > end
}

/**
 * @param {{ source?: ReturnType<typeof createHistorySource> }} o
 */
export function createHistoryFeed({ source = createHistorySource(), now = () => Date.now() } = {}) {
  // ⭐ PRIMED AT OPEN (2026-11-17). The first lake window of a chart is asked when its first server
  // answer lands (network `_noteAnswered`: it needs the oldest bar's time), so on a symbol this page
  // had not opened the deep history arrived a whole edge round trip after the first paint (index, then
  // pieces: ~150-400 ms). `prime` starts that round trip AT the open, in parallel with the server's:
  // the index (kept for the page's life) and the series' newest pieces into the browser's HTTP cache,
  // the very URLs the window then reads. Once per key per page; a few hundred keys at most.
  // ⚡ (2026-12-02, review of #3776 F1) key -> { ac, askers, pinned }: ONE prime per key, shared by every caller that asks
  // it. One caller's abort ends it only when no other caller still wants it (`askers` empty, none unsignalled: `pinned`),
  // so a chart leaving a symbol never cancels the pieces another chart on that symbol asked for.
  const primed = new Map()
  // ⭐ ENOUGH PIECES FOR THE WHOLE FIRST PAINT (2026-11-17): the handoff now loads the chart's whole
  // depth (historyPrepend.lakeTargetBars) at Enter, so the prime warms the newest pieces until they hold
  // that many bars (at least PRIME_PIECES), not just the newest two.
  // `signal` (PR 1.2's date warm: a newer text gives the older date up): an aborted prime asks nothing more and is
  // forgotten, so the same key primes again when it is asked again
  // `wanted`: is a chart waiting on it now? Only its newest pieces, a first frame's, are ever that (source `warmPieces`).
  function prime(key, { pieces = PRIME_PIECES, bars: wantBars, signal = null, wanted = null } = {}) {
    const ls = lakeSeriesOfKey(key)
    if (!ls || !ls.series || signal?.aborted) return
    const held = primed.get(key)
    if (held) { _ask(key, held, signal); return }                       // asked already: this caller joins it
    // a window warms the pieces its own read takes (windowBars: the newest WINDOW_PRIME_BARS before its end)
    const bars = wantBars ?? (ls.to != null ? WINDOW_PRIME_BARS : lakeTargetBars(ls.tf))
    // its own controller, aborted when the LAST asker goes (an unsignalled first asker: never, as before)
    const ac = signal && typeof AbortController === 'function' ? new AbortController() : null
    const entry = { ac, askers: new Set(), pinned: false }
    primed.set(key, entry)
    _ask(key, entry, signal)
    if (primed.size > PRIME_MAX_KEYS) primed.delete(primed.keys().next().value)
    const own = ac ? ac.signal : null
    Promise.resolve().then(() => source.loadIndex(ls.sym)).then((index) => {
      if (!index || !source.warmPieces || own?.aborted || !windowInLake(index, ls)) return undefined
      const entries = ls.to != null ? windowPieces(index, ls, bars) : depthPieces(index, ls.series, pieces, bars)
      const opts = own || wanted ? { ...(own ? { signal: own } : {}), ...(wanted ? { wanted, first: PRIME_PIECES } : {}) } : undefined
      // ⚡ (review of #6030 F2) and the 15m pieces the read of those takes beside them (a split-adjusted 30 / 60 / 60e
      // volume, historyLake/adjust.js rolledVolumes), so a window's first paint never waits on a cold 15m piece
      const base = rollBaseFor(index, ls.series, entries)
      return Promise.all([source.warmPieces(ls.sym, ls.series, entries, opts),
        base.length ? source.warmPieces(ls.sym, ROLL_BASE, base, opts) : null]).then(() => undefined)
    }).catch(() => {})
  }
  /** `signal` asks `key`'s prime: its abort ends the prime only if it was the last live asker (then the key is forgotten,
   *  so the next ask primes again). An unsignalled asker pins it for the page. */
  function _ask(key, entry, signal) {
    if (!signal) { entry.pinned = true; return }
    if (entry.askers.has(signal)) return
    entry.askers.add(signal)
    signal.addEventListener?.('abort', () => {
      entry.askers.delete(signal)
      if (entry.pinned || entry.askers.size) return
      entry.ac?.abort()
      if (primed.get(key) === entry) primed.delete(key)
    }, { once: true })
  }

  // `wanted`: is a chart waiting on these rows now (historyLake/source `loadBars`)? One that says nothing: yes. `rank`:
  // whose they are when none is (1 a shown chart's, 2 a row around it). Both go to the source as they are (`use`).
  async function olderBars(key, beforeT, { bars: want = 2000, signal, yieldTask, wanted, rank } = {}) {
    const ls = lakeSeriesOfKey(key)
    if (!ls || !ls.series || !Number.isFinite(beforeT)) return { bars: [], exhausted: true }
    // (2026-12-04) the index promise is shared with every reader of the symbol (windowBars' rule, below): now that a
    // chart leaving a symbol aborts its own reads (network `_payShown`, the switch's prepare), an abort handed to the
    // index request would fail another chart's read of the same symbol. The pieces still take it (`barsBefore`).
    const index = await source.loadIndex(ls.sym)
    if (!index) return { bars: [], exhausted: true }
    return barsBefore(ls, index, beforeT, want, signal, yieldTask, _use(wanted, rank))
  }

  /** ⭐ (2027-01-01, persist.heldFromListing) The first second the lake holds of `key`'s series, by the index this page HAS READ; nothing is asked.
   *  ⛔ Null wherever that index cannot say it today: none read, read on another day, its stamp LAKE_SPLITS_STALE_DAYS old, no such series. */
  function lakeFrom(key) {
    const ls = lakeSeriesOfKey(key)
    const held = ls?.series && ls.to == null ? source.heldIndex?.(ls.sym) : null
    const sec = now() / 1000
    if (!held || etDateOf(held.at / 1000) !== etDateOf(sec)) return null
    if (!(sec - Date.parse(`${held.index.splits_as_of}T00:00:00Z`) / 1000 <= LAKE_SPLITS_STALE_DAYS * 86400)) return null
    return periodsFor(held.index, ls.series)[0]?.first ?? null
  }

  const _use = (wanted, rank) => ({ ...(wanted ? { wanted } : {}), ...(rank ? { rank } : {}) })
  /** How many periods the index holds for a series (0: the lake does not carry it). */
  function periodsAll(index, series) { return periodsFor(index, series).length }

  /** The newest `want` bars strictly older than `beforeT` (plus the one AT it, the seam bar), from the newest pieces. */
  async function barsBefore(ls, index, beforeT, want, signal, yieldTask, use) {
    const periods = periodsFor(index, ls.series, { to: beforeT })
    // Newest first, take pieces until they hold `want` bars older than beforeT. A piece that
    // reaches beforeT holds only part of its bars before it: counted as half, so a short count
    // asks one piece too many rather than one too few.
    const pick = []
    let have = 0
    for (let i = periods.length - 1; i >= 0 && have < want; i--) {
      const e = periods[i]
      if (e.first >= beforeT) { if (e.first === beforeT) pick.unshift(e); continue }   // the seam bar only
      pick.unshift(e)
      have += e.last < beforeT ? e.bars : Math.ceil(e.bars / 2)
    }
    // ⭐ (2026-11-28, zoomed-out short shadows) `complete`: the index was read and every piece older than `beforeT` was
    // taken, so these rows are ALL the lake holds before it (a missing index or a failed load is never complete)
    // (an index without this series, a symbol the lake does not carry at this timeframe, is never complete)
    if (!pick.some((e) => e.first < beforeT)) return { bars: [], exhausted: true, complete: periodsAll(index, ls.series) > 0 }
    const got = await source.loadBars(ls.sym, ls.tf, { from: pick[0].first, to: beforeT, extended: ls.extended, signal, ...(yieldTask !== undefined ? { yieldTask } : {}), ...use })
    if (!got || !got.t.length) return { bars: [], exhausted: true }
    const { t } = got
    // the last index with t <= beforeT, and the first of the newest `want` strictly older
    let end = t.length
    while (end > 0 && t[end - 1] > beforeT) end--
    const seam = end > 0 && t[end - 1] === beforeT ? 1 : 0
    const start = Math.max(0, end - seam - want)
    const rows = []
    for (let i = start; i < end; i++) rows.push(lakeBar(got, i))
    // `complete` against the index as it is NOW (loadBars re-reads it when a piece was stale): no older piece than the
    // first one asked, and every row of the load kept
    let reachedOldest = false
    try {
      const now = await source.loadIndex(ls.sym, { signal })
      const p2 = periodsFor(now, ls.series, { to: beforeT })
      reachedOldest = p2.length > 0 && pick.length > 0 && p2[0].first >= pick[0].first
    } catch { reachedOldest = false }
    return { bars: rows, exhausted: false, complete: reachedOldest && start === 0 }
  }

  /**
   * ⭐⭐ A CHART AT A PAST DATE READS THE LAKE (2026-11-28, zero-network plan PR 1.1; owner: charts "in 2006"). An intraday
   * chart anchored at a date reads the WINDOW key (`@to=`, chart/viewWindow), and every such key went to the origin's
   * `/api/bars?to=` (95-130 ms server-cold; a store miss is a vendor replay, seconds) although the lake at the edge holds
   * the same history, 2003-09 to its last published session. This answers that read from the lake, exactly as the origin
   * would: the newest `want` bars at or before the origin's cutoff (23:59:59 ET of the window's date), oldest first, in the
   * lake's split-adjusted basis (historyLake/adjust.js: the present basis, the origin's), a bar with a non-positive price
   * dropped as the origin's serve does (bars_fetch `_fmt_sqlite_bars`).
   *
   * Resolves `{ bars, through }` (`through`: the lake's newest bar of the series), or NULL when the origin must answer:
   *   - the lake has no index or no such series for the symbol;
   *   - ⛔ THE LAKE HAS NOT REACHED THE WINDOW'S DAY (its newest bar is older than that ET day's midnight). The lake is
   *     published a session behind (a holiday or a missed daily build: more); a window it does not hold whole is the origin's;
   *   - nothing at or before the cutoff (before the listing, or before 2003-09).
   * Rejects as the source does (an error, an abort): the caller falls back on anything but an abort.
   */
  // `newest` (review of #2986, residual): also read the series' NEWEST session (`newest`: its bars), beside the window, so
  // the caller can check the lake's basis against the present key it holds. `splitsStale`: the index's `splits_as_of`
  // lags its newest bar by more than LAKE_SPLITS_STALE_DAYS (a split table that stopped being stamped).
  // `wanted`, `rank`: olderBars'.
  async function windowBars(key, { bars: want, signal, yieldTask, newest = false, wanted, rank } = {}) {
    const use = _use(wanted, rank)
    const ls = lakeSeriesOfKey(key)
    if (!ls || !ls.series || ls.to == null || !(want > 0)) return null
    // (the index promise is shared with every reader of the symbol: an abort of this read must not reject theirs)
    const index = await source.loadIndex(ls.sym)
    if (signal?.aborted) throw signal.reason ?? new DOMException('The load was aborted', 'AbortError')
    if (!index) return null
    const through = lakeThrough(index, ls.series)
    if (through == null || !(through >= ls.dayStart)) return null
    // (review of #2986, F-G) a newest read that FAILED (an R2 error, a 5xx) or came back EMPTY while the lake says it has
    // bars through `through` is NOT KNOWN, the same as one that timed out: the caller must not take an unchecked basis
    const UNKNOWN = {}
    const newestP = newest
      ? newestSession(ls, index, through, signal, use).then((rows) => (rows && rows.length ? rows : UNKNOWN), () => (signal?.aborted ? null : UNKNOWN))
      : null
    const { rows: bars, all, gapless } = await windowRows(ls, index, want, signal, yieldTask, use)
    if (!bars.length) return null
    const asOf = typeof index.splits_as_of === 'string' ? Date.parse(`${index.splits_as_of}T00:00:00Z`) / 1000 : NaN
    // (review of #2986, F-C) measured against the wall clock too: a lake whose publishing stopped stalls its newest bar
    // AND its stamp together, and through - asOf alone would never see it
    // ⭐ (2026-12-15) ...AND THE TWO ARE NAMED APART. `splitsStale`: the table lags the lake's OWN newest bar (a split the
    // lake's rows already show may be missing from it): no window, whatever else agrees. `publishStopped`: the table is
    // current for every bar the lake holds, but nothing was published for days (the cloud refresh failing on R2 403 since
    // 2026-12-09 refused EVERY date window, 243 of 243 in the 12-14/12-15 sweeps). The only split it can miss is one AFTER
    // the lake's newest bar, which moves the present key's bars of that newest session by its ratio: the caller takes such
    // a window only where that comparison was actually made (network `_windowSeamOk`: shared bars, a server answer).
    const lag = (x) => Number.isFinite(asOf) && x - asOf > LAKE_SPLITS_STALE_DAYS * 86400
    const splitsStale = lag(through)
    // `complete` (2026-12-26, the date sweeps' "rows-back-short"): the read took EVERY piece the index names at or before
    // the cutoff and none came back empty, so a window short of `want` is all the LAKE holds before the date. Not by itself
    // a proof that nothing older exists anywhere (a lake that starts later than the origin): network `_listingWhole` adds it
    // `contiguous` (review of #6552, item 4): ...and the pieces read name every calendar period from the oldest to the
    // cutoff's (no month / quarter / year skipped: `periodsContiguous`). `complete` alone says every piece the index
    // NAMES was read, not that the index names every period: a young name's skipped quarter would be a hole in a window
    // landed as whole. A piece is written for every period with at least one bar, so a period with no piece is either no
    // trade at all or a hole the index cannot tell apart: either way not proven, and the caller asks the origin.
    const out = { bars, through, splitsStale, ...(all && bars.length < want ? { complete: true, ...(gapless ? { contiguous: true } : {}) } : {}), ...(!splitsStale && lag(now() / 1000) ? { publishStopped: true } : {}) }
    // (F-A) the newest-session read is bounded like the window's wait: no answer in time, no check (the other checks stand)
    if (newestP) {
      let t = null
      const TIMED_OUT = {}
      const cap = new Promise((resolve) => { t = setTimeout(() => resolve(TIMED_OUT), NEWEST_SESSION_MAX_MS) })
      try {
        const got = await Promise.race([newestP, cap])
        // (review of #2986, F-F) timed out is NOT "no newest rows": the caller must not take an unchecked basis
        if (got === TIMED_OUT || got === UNKNOWN) out.newestUnknown = true
        else out.newest = got || null
      } finally { clearTimeout(t) }
    }
    return out
  }
  /** The bars of the series' newest day in the lake (the last piece's tail), or null. */
  async function newestSession(ls, index, through, signal, use) {
    const all = periodsFor(index, ls.series, {})
    if (!all.length) return null
    const from = Math.max(all[all.length - 1].first, through - 86400)
    const got = await source.loadBars(ls.sym, ls.tf, { from, to: through, extended: ls.extended, signal, ...use })
    if (!got || !got.t.length) return null
    const out = []
    for (let k = 0; k < got.t.length; k++) out.push(lakeBar(got, k))
    return out
  }

  /** ⛔ EXACTLY the newest `want` bars at or before `ls.to` (the origin's count, not scroll-back's "about that many"). The
   *  piece the cutoff falls in holds only part of its bars before it: estimated by its share of the piece's span, and when
   *  the read comes up short with older pieces left, the deficit is read from them (oldest pieces first, prepended).
   *  `{ rows, all }`: `all` when every piece at or before the cutoff was read (none came back empty, the passes' cap unspent). */
  async function windowRows(ls, index, want, signal, yieldTask, use) {
    const periods = periodsFor(index, ls.series, { to: ls.to })
    const ok = (b) => b.o > 0 && b.h > 0 && b.l > 0 && b.c > 0   // the origin's serve drops a non-positive price
    let rows = []
    let i = periods.length - 1
    let broke = false
    for (let pass = 0; pass < 8 && i >= 0 && rows.length < want; pass++) {
      const pick = []
      let have = rows.length
      for (; i >= 0 && have < want; i--) { pick.unshift(periods[i]); have += barsAtOrBefore(periods[i], ls.to) }
      const to = rows.length ? rows[0].t - 1 : ls.to
      const got = await source.loadBars(ls.sym, ls.tf, { from: pick[0].first, to, extended: ls.extended, signal, ...(yieldTask !== undefined ? { yieldTask } : {}), ...use })
      if (signal?.aborted) throw signal.reason ?? new DOMException('The load was aborted', 'AbortError')
      if (!got || !got.t.length) { broke = true; break }
      const { t } = got
      const more = []
      for (let k = 0; k < t.length; k++) {
        if (t[k] > to) break
        const b = lakeBar(got, k)
        if (ok(b)) more.push(b)
      }
      rows = more.concat(rows)
    }
    return { rows: rows.length > want ? rows.slice(rows.length - want) : rows, all: !broke && i < 0, gapless: periodsContiguous(periods) }
  }
  /** Does the lake hold `sym` at all (its index exists)? A 404 is "no such ticker": the typed warm's
   *  second authority when the daily pack does not know a real ticker. Never rejects. */
  function hasSymbol(sym) {
    return Promise.resolve().then(() => source.loadIndex(sym)).then((i) => !!i).catch(() => false)
  }
  // ⭐ THE EDGE WARM (2026-11-18). Owner's standard: a ticker opened on 1h, zoomed out, shows its whole
  // history at once. Measured live (cold ticker, 1h): index ~130 ms, then 8 pieces 300-950 ms because
  // nothing in that data center had read them yet; once the edge holds them all 8 land in ~70 ms, so the
  // whole depth joins inside the open's wait (LAKE_JOIN_WAIT_MS) and paints once. This loads the index
  // into the page (kept for its life: the open skips that hop too) and HEADs the pieces of the chart's
  // whole depth (the same pieces `prime` would fetch), so the edge keeps them; no body comes back.
  // Resolves the pieces asked (0 when the lake has nothing, or the key was warmed on this page), or
  // EDGE_WARM_REFUSED (-1) when the edge refused the member (401/403). Never rejects.
  // The warm's signal never reaches loadIndex: that promise is shared with a chart's own read, which an
  // aborted warm must not reject (review of #1880).
  const edgeWarmed = new Set()
  function edgeWarm(key, { signal } = {}) {
    const ls = lakeSeriesOfKey(key)
    if (!ls || !ls.series || !source.warmEdge || edgeWarmed.has(key) || signal?.aborted) return Promise.resolve(0)
    edgeWarmed.add(key)
    if (edgeWarmed.size > EDGE_WARM_MAX_KEYS) edgeWarmed.delete(edgeWarmed.values().next().value)
    return Promise.resolve().then(() => source.loadIndex(ls.sym)).then((index) => {
      if (!index || signal?.aborted || !windowInLake(index, ls)) return 0
      const entries = ls.to != null ? windowPieces(index, ls, WINDOW_PRIME_BARS) : depthPieces(index, ls.series, PRIME_PIECES, lakeTargetBars(ls.tf))
      const base = rollBaseFor(index, ls.series, entries)          // (and the 15m the read takes beside them: prime's rule)
      return Promise.all([source.warmEdge(ls.sym, ls.series, entries, { signal }),
        base.length ? source.warmEdge(ls.sym, ROLL_BASE, base, { signal }) : 0]).then(([a, b]) => a + b)
    }).catch((err) => {
      edgeWarmed.delete(key)
      return err?.status === 401 || err?.status === 403 ? -1 : 0
    })
  }
  // ⭐ THE EDGE HOLDS A TYPED DATE'S PIECES BEFORE ITS YEAR IS WHOLE (2026-12-22). The date sweeps of 12-20/12-21 (387 scored
  // jumps on builds holding #5461 and #5524): 68 of the 113 late ones waited on a window's rows that were not on the page at
  // Enter. The read-ahead starts when the year is whole, ~205 ms before Enter; a piece the edge's data center had never read
  // took 100-640 ms to its first byte, one it holds ~20 ms (the same pieces asked twice: CPER 5m at 2016-06-14). The month and
  // the day are typed BEFORE the year, and every window the draft can still become (one a year) already names its pieces:
  // they are HEADed while the year is typed (no body comes back; edge history.js keeps a piece it validated), so the
  // read-ahead reads a warm edge. `windowKeys`: windows of ONE symbol and series, the likeliest first. Each piece once a
  // page, at most EDGE_WARM_WINDOWS_MAX an ask, EDGE_WARM_WINDOWS_PARALLEL at a time. Resolves the pieces asked; never
  // rejects. A warm given up (`signal`) forgets what it had not finished, so the same draft asks again.
  // `whole`: ALL OR NOTHING. A draft whose day (or month) is not typed yet names many windows; where their pieces not
  // asked yet are more than EDGE_WARM_WINDOWS_OPEN_MAX the draft is still too open, and NOTHING is asked (the next key
  // narrows it). A 15-60m series is a piece a year: all of it fits at the first key; a 1m series waits for the month.
  const edgeWarmedPieces = new Set()
  function edgeWarmWindows(windowKeys, { bars = WINDOW_PRIME_BARS, signal, whole = false } = {}) {
    const list = (windowKeys || []).map(lakeSeriesOfKey).filter((ls) => ls && ls.series && ls.to != null)
    if (!list.length || !source.warmEdge || signal?.aborted) return Promise.resolve(0)
    const { sym, series } = list[0]
    const want = bars > 0 ? bars : WINDOW_PRIME_BARS
    const cap = whole ? EDGE_WARM_WINDOWS_OPEN_MAX : EDGE_WARM_WINDOWS_MAX
    const mine = []
    return Promise.resolve().then(() => source.loadIndex(sym)).then((index) => {
      if (!index || signal?.aborted) return 0
      const pick = []
      const seen = new Set()
      for (const ls of list) {
        if (ls.sym !== sym || ls.series !== series || !windowInLake(index, ls)) continue
        // (the newest piece of a window first: its read's first pass, and the one the date itself falls in)
        for (const e of windowPieces(index, ls, want).reverse()) {
          const id = `${sym}|${series}|${e.sym ?? ''}|${e.period}|${e.crc}`
          if (edgeWarmedPieces.has(id) || seen.has(id)) continue
          if (pick.length >= cap) { if (whole) return 0; break }
          seen.add(id); pick.push(e)
        }
      }
      // (and the 15m pieces the reads of those take beside them: prime's rule, each once a page as well)
      const base = rollBaseFor(index, series, pick).filter((e) => {
        const id = `${sym}|${ROLL_BASE}|${e.sym ?? ''}|${e.period}|${e.crc}`
        if (edgeWarmedPieces.has(id) || seen.has(id)) return false
        seen.add(id)
        return true
      })
      for (const id of seen) { edgeWarmedPieces.add(id); mine.push(id) }
      while (edgeWarmedPieces.size > EDGE_WARM_MAX_KEYS) edgeWarmedPieces.delete(edgeWarmedPieces.values().next().value)
      return Promise.all([pick.length ? source.warmEdge(sym, series, pick, { limit: EDGE_WARM_WINDOWS_PARALLEL, signal }) : 0,
        base.length ? source.warmEdge(sym, ROLL_BASE, base, { limit: EDGE_WARM_WINDOWS_PARALLEL, signal }) : 0]).then(([a, b]) => a + b)
    }).then((n) => { if (signal?.aborted) for (const id of mine) edgeWarmedPieces.delete(id); return n })
      .catch(() => { for (const id of mine) edgeWarmedPieces.delete(id); return 0 })
  }
  /** (2026-12-22, review of #5884 item 3b) The identity plan the symbol's index was published under (`identity`:
   *  `{ since, cut, stitched }`, tools/history_lake/identity.py `apply`), or null: no plan in it, no index, or not a lake
   *  key. seriesStart.js `withSeriesFloor` takes a stitched symbol's rows before its own start only from such an index.
   *  A FAILED index read rejects (TERM-033: it was swallowed into the same null as "no plan"); its one caller,
   *  `provenLakeFloor`, reads a rejection as unproven and keeps the floor every other source has. */
  function identityOf(key) {
    const ls = lakeSeriesOfKey(key)
    if (!ls || !ls.series) return Promise.resolve(null)
    return Promise.resolve().then(() => source.loadIndex(ls.sym)).then((index) => {
      const id = index && index.identity
      return id && typeof id === 'object' ? id : null
    })
  }
  return { olderBars, lakeFrom, windowBars, prime, hasSymbol, edgeWarm, edgeWarmWindows, identityOf, raise: () => source.raise?.() }
}

/** A lake period's place on its calendar (FORMAT.md: `YYYY-MM` a month, `YYYYQn` a quarter, `YYYY` a year), or null.
 *  (The three calendars' numbers never meet: a year is ~2,000, a quarter ~8,000, a month ~24,000, so a mixed list is never
 *  one step apart and no unit needs comparing.) */
export function periodOrdinal(period) {
  const s = typeof period === 'string' ? period : ''
  let m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(s)
  if (m) return Number(m[1]) * 12 + Number(m[2]) - 1
  m = /^(\d{4})Q([1-4])$/.exec(s)
  if (m) return Number(m[1]) * 4 + Number(m[2]) - 1
  m = /^(\d{4})$/.exec(s)
  return m ? Number(m[1]) : null
}
/** (review of #6552, item 4) Do `periods` (oldest first, periodsFor) follow one another on ONE calendar with none
 *  skipped and none twice (a stitched predecessor's piece of the same period: not proven either)? False for none, or any
 *  period name it cannot read. */
export function periodsContiguous(periods) {
  if (!Array.isArray(periods) || !periods.length) return false
  let prev = null
  for (const e of periods) {
    const o = periodOrdinal(e?.period)
    if (o == null || (prev != null && o !== prev + 1)) return false
    prev = o
  }
  return true
}

/** The newest bar time the lake holds for `series` (null: none). */
function lakeThrough(index, series) {
  let through = null
  for (const e of periodsFor(index, series, {})) if (through == null || e.last > through) through = e.last
  return through
}
/** Does the lake hold the window of `ls` (always true for a plain key)? Its day reached: windowBars' rule. */
function windowInLake(index, ls) {
  if (ls.to == null) return true
  const through = lakeThrough(index, ls.series)
  return through != null && through >= ls.dayStart
}

/** How many of piece `e`'s bars lie at or before `to`: all of them, or (the piece the cutoff falls in) its share of the
 *  piece's span, an estimate a short read corrects (`windowRows`' next pass). */
function barsAtOrBefore(e, to) {
  if (e.last <= to) return e.bars
  const span = e.last - e.first
  return span > 0 ? Math.floor(e.bars * (to - e.first) / span) : 0
}
/** The pieces window read `ls` takes first for `want` bars (its prime and edge warm warm exactly these), oldest first. */
function windowPieces(index, ls, want) {
  const periods = periodsFor(index, ls.series, { to: ls.to })
  const pick = []
  let have = 0
  for (let i = periods.length - 1; i >= 0 && have < want; i--) { pick.unshift(periods[i]); have += barsAtOrBefore(periods[i], ls.to) }
  return pick
}

/** The newest pieces of `series` holding at least `bars` bars (and at least `pieces` pieces), oldest first. */
function depthPieces(index, series, pieces, bars) {
  const all = periodsFor(index, series, {})
  let have = 0
  let from = all.length
  while (from > 0 && (all.length - from < pieces || have < bars)) { from--; have += all[from].bars || 0 }
  return all.slice(from)
}

/** Bars a window's prime and edge warm reach back (its read asks the chart's first-paint count, or a warm's 4,000). */
export const WINDOW_PRIME_BARS = 4000

/** Keys `edgeWarm` remembers per page (and the pieces `edgeWarmWindows` does). */
export const EDGE_WARM_MAX_KEYS = 2000
/** Pieces one `edgeWarmWindows` ask HEADs at most: two a year of the lake's 24 years (a 1m window's month and the one
 *  before it, a 5m window's quarter and the one before), every yearly piece of a 15-60m series. */
export const EDGE_WARM_WINDOWS_MAX = 96
/** ...and of an ALL OR NOTHING ask (`whole`: a draft whose day is not typed yet): two rounds of them. Every yearly piece
 *  of a 15-60m series fits (24 years); a 5m or 1m series fits once the month is typed (a piece or two a year). */
export const EDGE_WARM_WINDOWS_OPEN_MAX = 48
/** ...and how many of them at a time: one round for a 15-60m series, as a load's own pieces go (source MAX_PARALLEL). */
export const EDGE_WARM_WINDOWS_PARALLEL = 24

/** Pieces `prime` warms per key: the newest two hold the first lake window of every series (a month
 *  of 1m, a quarter of 5m, a year of 15-60m each, against a ~6,000-bar window). */
export const PRIME_PIECES = 2
/** Keys `prime` remembers (a page that opens more starts forgetting the oldest). */
export const PRIME_MAX_KEYS = 500
/** (review of #2986) A lake index whose `splits_as_of` lags its newest bar by more than this many days has a stale split
 *  table: its windows are the origin's. */
export const LAKE_SPLITS_STALE_DAYS = 7
/** (review of #2986, F-A) The newest-session read beside a window waits at most this long. */
export const NEWEST_SESSION_MAX_MS = 800
