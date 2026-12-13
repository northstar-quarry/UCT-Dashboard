// app/src/data/deviceStore/piece.js — ONE symbol's window from the edge, held by the device engine like a one-row pack
// (2026-12-12, docs/charts/ROADMAP-100.md section 3 class 3: "tickers outside the packs").
//
// WHY. A device answers a chart from the packs it HOLDS: the main pack (the cap universe, ~3,600 symbols) and the EXT pack
// (the rest of the published universe, ~9,000 more). A browser that does not hold the file a symbol lives in (a new device
// before its downloads finish, a device whose ext packs were removed for room, a page with the ext packs switched off) sent
// every switch to such a symbol to the network. The nightly build's packs are already readable one symbol at a time at the
// edge (`/api/seed/v1/<build>/<tf>/sym/<s-SYMBOL>`, edge/bars-edge-router/seed_piece.js: the main pack first, then the ext
// pack, the bytes validated before they are sent). This fetches that piece on the member's own read and hands it to the
// engine, which serves it with EVERY rule of a held pack: the split guard (with the manifest's next-session list), the
// proof of the pack it came from (`complete.proven`), today's overlay, the seed-only rules. Nothing here decides what a
// chart paints: the bar store does, from the copy, exactly as for a pack's row.
//
// ⛔ NEVER A SECOND AUTHORITY. A piece is consulted only where the device holds no file that could answer: a symbol a held
// pack names is always answered from the pack (engine.js `_lookup`), and a held ext pack that lacks the symbol is the
// build's word that it is not published ('missing', no piece is asked).
// ⛔ NEVER STAGED BY CONSTRUCTION: the piece IS a row of the build's pack (the edge reads it out of the same object the
// device would have downloaded, and its column CRC is checked again on decode here), so a copy built from it is the copy a
// device holding that pack would have built.
//
// OFF BY DEFAULT: the page sends `piece: true` on its URGENT reads only when `localStorage['uct.deviceStore.piece']` is '1'
// (client.js PIECES_KEY) or PIECES_DEFAULT is true. The edge answers only with its `SEED_PIECE=1` variable (404 otherwise:
// counted here as a miss, the network answers as before).

import { parseTrailer, SEED_FIELDS, SEED_TUNIT, DeviceFormatError } from './codec'
import { encodeSymbol } from '../historyLake/piece'

/** The timeframes a piece exists for (the edge's seed_piece.js TUNIT): the seed's intraday packs and D. */
export const PIECE_TFS = Object.freeze(['1', '5', '15', '30', '60', 'D'])
/** Pieces the engine holds at most (insertion order; the oldest goes first). */
export const PIECES_MAX = 64
/** ...and their bodies' bytes at most (a full-depth D piece is up to ~0.1 MB raw; an intraday one ~10 KB). */
export const PIECES_MAX_BYTES = 8 * 1024 * 1024
/** A held piece is asked again after this long (a later build may have been published). */
export const PIECE_TTL_MS = 30 * 60_000
/** Piece fetches in flight at once (a typed ticker on a few linked timeframes); more are not asked. */
export const PIECE_MAX_INFLIGHT = 4
/** A piece fetch not answered by then is aborted (the network answers the chart in the meantime anyway). */
export const PIECE_TIMEOUT_MS = 3000
/** A symbol the edge answered 404 for is not asked again for this long (the edge's own answer is cached 300 s). */
export const PIECE_MISS_TTL_MS = 5 * 60_000
/** The manifest the pieces are named by is read again after this long. */
export const PIECE_MANIFEST_TTL_MS = 5 * 60_000
/** The engine reads that leave a symbol to a piece: no file of its timeframe, or no ext pack of it held. */
export const PIECE_WANTED = Object.freeze(['no-file', 'no-ext-file'])

const BUILD_RE = /^\d{8}T\d{4}Z$/
const ENTRY_HEADER = 'x-ffseed-entry'

/** A one-row "file" over a body held in memory: the handle shape engine.js `_decodeRow` reads through. */
function memHandle(bytes) {
  return {
    size: () => bytes.length,
    read(buf, off) {
      const n = Math.max(0, Math.min(buf.length, bytes.length - off))
      buf.set(bytes.subarray(off, off + n))
      return n
    },
    close() {},
  }
}

/**
 * The held form of one piece: {index, handle, scratch, bad, build, proven, sym, tf, bytes}, or null when the entry header
 * and the body do not describe one window of timeframe `tf` exactly. The index is the CODEC's (parseTrailer over a one-row
 * trailer built from the entry), so every check a downloaded pack's trailer passes, this passes too; the body's column CRC
 * is checked when a read decodes it (codec.decodeRecord), as for a pack's row.
 * `body`: the bytes received. The edge sends a gzip pack's blob with `Content-Encoding: gzip`, which the browser inflates,
 * so it is normally the raw body (`entry.body` bytes); a body still compressed (`entry.len` bytes) is read as gzip.
 */
export function pieceFileOf(tf, sym, { entry, body, proven = false } = {}) {
  const T = String(tf)
  if (!PIECE_TFS.includes(T) || typeof sym !== 'string' || !sym) return null
  if (!entry || typeof entry !== 'object' || !(body instanceof Uint8Array)) return null
  if (String(entry.tf) !== T || entry.tunit !== SEED_TUNIT[T] || !BUILD_RE.test(String(entry.build || ''))) return null
  if (typeof entry.sym === 'string' && entry.sym.toUpperCase() !== sym.toUpperCase()) return null
  let comp = null
  if (body.length === entry.body) comp = 'raw'
  else if (entry.comp === 'gzip' && body.length === entry.len) comp = 'gzip'
  if (!comp) return null
  const S = sym.toUpperCase()
  const symAsof = entry.sym_asof ?? entry.asof
  const row = [0, body.length, entry.bars, entry.first, entry.last, symAsof, entry.crc, entry.body, entry.pscale, entry.vscale]
  const tr = { v: 1, kind: 'ffseed', tf: T, tunit: entry.tunit, comp, build: entry.build, fields: [...SEED_FIELDS], symbols: { [S]: row } }
  // the trailer's own facts about this symbol, when the edge sends them (seed_piece.js); absent: none is claimed
  if (entry.whole === true) { tr.whole = true; tr.partial = [] }
  if (entry.rth_whole === true) tr.rth_whole = [S]
  if (Number.isSafeInteger(entry.series_from) && entry.series_from >= 0) tr.series_from = { [S]: entry.series_from }
  let index
  try {
    index = parseTrailer(new TextEncoder().encode(JSON.stringify(tr)), body.length, { tf: T })
  } catch (e) {
    if (e instanceof DeviceFormatError) return null
    throw e
  }
  return { index, handle: memHandle(body), scratch: new Uint8Array(0), bad: 0, build: entry.build, proven: proven === true,
    pack: entry.pack === 'ext' ? 'ext' : 'main', sym: S, tf: T, bytes: body.length }
}

/** The build a manifest names for `tf` (its per-timeframe `url` / `key`: `.../<build>/<tf>.ffs`), or null. */
export function pieceBuildOf(manifest, tf) {
  const e = manifest && manifest.tfs ? manifest.tfs[String(tf)] : null
  const src = e ? String(e.url || e.key || '') : ''
  const m = /(\d{8}T\d{4}Z)\/(1|5|15|30|60|D)\.ffs$/.exec(src)
  return m && m[2] === String(tf) ? m[1] : null
}

/** The piece's URL beside the manifest's (`.../latest.json` -> `.../<build>/<tf>/sym/<s-SYMBOL>`). */
export function pieceUrlOf(manifestUrl, build, tf, sym) {
  const root = String(manifestUrl || '/api/seed/v1/latest.json').replace(/latest\.json(?:[?#].*)?$/, '')
  return `${root}${build}/${tf}/sym/${encodeSymbol(String(sym).toUpperCase())}`
}

/**
 * ⭐ (2026-12-12) THE KEYSTROKE'S PIECE WINS THE PLACE. The typed text's top name is read URGENTLY at every keystroke
 * (components/chart/typedLocal.js, useSoloSwitch onTypedLocal: prefetch.deviceWarm), so with the switch on each keystroke
 * that names a symbol no held file answers asks its piece: "N", "NV", "NVD", "NVDA". A cold piece takes ~300 ms, so a fast
 * typist's earlier guesses still held all PIECE_MAX_INFLIGHT places when the last one came, and the one Enter opens was the
 * one refused. So an urgent ask at the cap ABORTS the oldest fetch in flight of ANOTHER symbol (`superseded`): the member's
 * newest ask is the one that matters. A fetch of the SAME symbol (its other linked timeframes) is never aborted for it.
 * ⭐ THE NEIGHBOURS' PIECES, IN THE BACKGROUND. A background read (the rows around the selection a list warms, the row a
 * pointer rests on, the typed text's second and third completions) asks a piece too, but never waits for it (the read
 * answers from what is held now, so the device's background lane is never held by the network) and never competes with
 * the member: one at a time, `priority: 'low'`, none while an urgent fetch is in flight, at most PIECE_BG_BUDGET per
 * PIECE_BG_WINDOW_MS, and the first to go when an urgent ask needs the place. The next urgent read finds it held.
 */
/** Background piece fetches in flight at once. */
export const PIECE_BG_MAX_INFLIGHT = 1
/** Background piece fetches per window, at most (a list warm names ~80 keys; this bounds it to ~0.1-1 MB). */
export const PIECE_BG_BUDGET = 24
export const PIECE_BG_WINDOW_MS = 5 * 60_000

/**
 * The leader's piece fetcher. `engine`: the device engine (holdPiece / pieceWanted). `manifestUrl()`: the seed manifest's
 * URL (the page's own, once an ingest asked). `seen()`: the manifest the leader's ingest read last, {at, m} or null (read
 * first, so no second manifest request while it is fresh). Every failure is a counted miss, never a throw.
 */
export function createPieceFetcher({ engine, fetchFn, now = () => Date.now(), manifestUrl = () => null, seen = () => null,
  setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (h) => clearTimeout(h) } = {}) {
  const inflight = new Map()     // `${tf}|${SYM}` -> {p, ctl, sym, bg}, in the order asked
  const misses = new Map()       // `${tf}|${SYM}` -> when the edge said 404
  const bgAt = []                // when each background fetch of the window was asked
  let manifest = null            // {at, m, url}
  let manifestP = null
  const stats = { asked: 0, held: 0, miss: 0, failed: 0, busy: 0, aborted: 0, superseded: 0, bg: 0, bgSkipped: 0, manifestFailed: 0, ms: [] }
  /** A manifest read that failed: COUNTED (TERM-033), then no piece is asked until the next read succeeds. */
  const _manifestFailed = () => { stats.manifestFailed++; return null }

  const _url = () => manifestUrl() || '/api/seed/v1/latest.json'
  async function _manifest() {
    const s = seen()
    if (s && s.m && now() - s.at < PIECE_MANIFEST_TTL_MS) return s.m
    if (manifest && now() - manifest.at < PIECE_MANIFEST_TTL_MS && manifest.url === _url()) return manifest.m
    if (!manifestP) {
      const url = _url()
      manifestP = (async () => {
        const r = await fetchFn(url, { credentials: 'same-origin' })
        if (!r || !r.ok) return _manifestFailed()
        const m = await r.json()
        if (!m || m.v !== 1 || m.kind !== 'ffseed' || !m.tfs) return _manifestFailed()
        manifest = { at: now(), m, url }
        return m
      })().catch(_manifestFailed).finally(() => { manifestP = null })
    }
    return manifestP
  }

  async function _get(S, tf, ctl, bg) {
    const m = await _manifest()
    if (ctl?.signal.aborted) return 'aborted'
    const build = m ? pieceBuildOf(m, tf) : null
    if (!build) return 'failed'
    const timer = ctl ? setTimer(() => ctl.abort(), PIECE_TIMEOUT_MS) : null
    try {
      const r = await fetchFn(pieceUrlOf(_url(), build, tf, S), { credentials: 'same-origin', ...(ctl ? { signal: ctl.signal } : {}),
        ...(bg ? { priority: 'low' } : {}) })
      if (r && r.status === 404) { misses.set(`${tf}|${S}`, now()); return 'miss' }
      if (!r || !r.ok) return 'failed'
      const raw = r.headers && typeof r.headers.get === 'function' ? r.headers.get(ENTRY_HEADER) : null
      const entry = raw ? JSON.parse(raw) : null
      const body = new Uint8Array(await r.arrayBuffer())
      if (ctl?.signal.aborted) return 'aborted'
      if (!entry || entry.build !== build) return 'failed'
      const side = entry.pack === 'ext' ? m.ext?.[tf] : m.tfs?.[tf]
      return engine.holdPiece(tf, S, { entry, body, proven: side?.complete?.proven === true, splits: m.splits }) ? 'held' : 'failed'
    } catch (e) {
      if (ctl?.signal.aborted) return 'aborted'
      throw e
    } finally { if (timer != null) clearTimer(timer) }
  }

  /** Abort the fetch held under `k` and give its place up now (its own promise resolves false). */
  function _abort(k, why) {
    const f = inflight.get(k)
    if (!f) return
    inflight.delete(k)
    stats[why]++
    try { f.ctl?.abort() } catch { /* gone */ }
  }
  /** Make a place for an URGENT ask of `S`: background fetches go first, then the oldest fetch of another symbol. */
  function _room(S) {
    for (const [k, f] of inflight) { if (inflight.size < PIECE_MAX_INFLIGHT) return true; if (f.bg) _abort(k, 'aborted') }
    for (const [k, f] of inflight) { if (inflight.size < PIECE_MAX_INFLIGHT) return true; if (f.sym !== S) _abort(k, 'superseded') }
    return inflight.size < PIECE_MAX_INFLIGHT
  }
  /** May a BACKGROUND fetch start now (see the header)? */
  function _bgRoom() {
    const t = now()
    while (bgAt.length && t - bgAt[0] >= PIECE_BG_WINDOW_MS) bgAt.shift()
    if (bgAt.length >= PIECE_BG_BUDGET) return false
    let n = 0
    for (const f of inflight.values()) { if (!f.bg) return false; n++ }
    return n < PIECE_BG_MAX_INFLIGHT
  }

  return {
    /**
     * Fetch and hold `sym`'s piece of `tf` when the engine wants one; resolves true when one is held now. `background`: a
     * background read's ask (see the header): started only when there is room, never awaited by the caller.
     */
    async want(sym, tf, { ext = true, background = false } = {}) {
      const T = String(tf)
      if (!engine || typeof sym !== 'string' || !sym || !PIECE_TFS.includes(T)) return false
      if (!engine.pieceWanted(sym, T, { ext })) return false
      const S = sym.toUpperCase()
      const k = `${T}|${S}`
      const cur = inflight.get(k)
      if (cur) {
        // an urgent ask of a symbol only the background is fetching: it is the member's now (never aborted as background)
        if (!background) cur.bg = false
        return cur.p
      }
      const missAt = misses.get(k)
      if (missAt != null && now() - missAt < PIECE_MISS_TTL_MS) return false
      if (background) {
        if (!_bgRoom()) { stats.bgSkipped++; return false }
        bgAt.push(now())
        stats.bg++
      } else if (!_room(S)) { stats.busy++; return false }
      stats.asked++
      const t0 = now()
      const ctl = typeof AbortController === 'function' ? new AbortController() : null
      const f = { p: null, ctl, sym: S, bg: background === true }
      f.p = _get(S, T, ctl, f.bg).catch(() => 'failed').then((out) => {
        if (out !== 'aborted') stats[out]++
        if (out === 'held') { stats.ms.push(now() - t0); if (stats.ms.length > 50) stats.ms.shift() }
        return out === 'held'
      }).finally(() => { if (inflight.get(k) === f) inflight.delete(k) })
      inflight.set(k, f)
      return f.p
    },
    /** Diagnostics: asked / held / miss (the edge's 404) / failed / busy (no place) / aborted (a background fetch given up
     *  for an urgent one) / superseded (an older symbol's fetch given up for the newest ask) / bg (background fetches
     *  started) / bgSkipped / manifestFailed, and the newest held fetches' times (ms, ask to held). */
    stats() { return { ...stats, ms: [...stats.ms], held_now: engine?.piecesHeld?.() ?? 0 } },
  }
}
