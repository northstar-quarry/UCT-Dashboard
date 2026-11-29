/**
 * THE EDGE-WINDOW SHADOW WEEK (zero-network A, 2026-11-29). OFF unless `localStorage['uct.ewShadow'] === '1'` (the rig
 * sets that key in its own browser; there is no build flag).
 *
 * WHAT. When a chart's FULL `/api/bars` answer lands (the network's `beforeAnswer`, barStore/index.js), this asks the
 * edge for the same symbol's seed window (`/api/seed/v1/<build>/<tf>/sym/<s-SYMBOL>`, edge/bars-edge-router/
 * seed_piece.js), decodes it exactly as a downloaded pack is read (historyLake/piece.js `decodeBody`), and COMPARES it
 * with the answer the chart painted: every bar of the window must be in the answer with the same o/h/l/c/v (Object.is),
 * and the answer must hold no regular-session bar inside the window's span that the window lacks.
 *
 * ⛔⛔ IT NEVER PAINTS, NEVER DISPATCHES, NEVER WRITES A STORE. The answer is read, never changed; the only outputs are
 * counters (on `window.__uctEwShadow`, and one `kind: "ew"` perf beacon per page when it is hidden or left). The
 * client paints from the edge window only after a week of these counters reads clean (a later, separate change).
 *
 * BOUNDS. One check per key per page (`MAX_KEYS` remembered), at most `MAX_INFLIGHT` piece reads at once, after
 * the answer (a microtask later: never inside the dispatch), and every failure is a counted outcome, never a throw.
 */
import { parseKey } from '../barStore/types'
import { decodeBody, encodeSymbol } from '../historyLake/piece'
import { isRthBar } from '../../components/chart/barTime'
import { ewShadowEnabled, EW_SHADOW_KEY } from './ewShadowFlag'

export { ewShadowEnabled, EW_SHADOW_KEY }
export const EW_MANIFEST = '/api/seed/v1/latest.json'
export const SEED_TFS = Object.freeze(['1', '5', '15', '30', '60', 'D'])
export const OUTCOMES = Object.freeze(['ok', 'mismatch', 'missing', 'extra', 'absent', 'refused', 'error', 'nopack'])
export const MAX_KEYS = 500
export const MAX_INFLIGHT = 2
export const MANIFEST_TTL_MS = 30 * 60_000
const ENTRY_HEADER = 'x-ffseed-entry'
const FIELDS = ['o', 'h', 'l', 'c', 'v']

/** IDLE TIME, never the answer's task (review of #3179, F2): the copy, the piece reads and the decode wait for an
 *  idle slot (requestIdleCallback, at most IDLE_TIMEOUT_MS late), so none of it competes with a switch or a paint. */
export const IDLE_TIMEOUT_MS = 2000
export function idleSlot(fn) {
  const ric = globalThis.requestIdleCallback
  if (typeof ric === 'function') return ric(() => fn(), { timeout: IDLE_TIMEOUT_MS })
  return setTimeout(fn, 300)
}
const idleP = (idle) => new Promise((res) => idle(res))

/** The build a manifest names for `tf` (its per-timeframe url `/api/seed/v1/<build>/<tf>.ffs`), or null. */
export function buildFor(manifest, tf) {
  const e = manifest && manifest.tfs ? manifest.tfs[tf] : null
  const src = e ? String(e.url || e.key || '') : ''
  const m = /(\d{8}T\d{4}Z)\/(1|5|15|30|60|D)\.ffs$/.exec(src)
  return m && m[2] === tf ? m[1] : null
}

/** The piece's rows, as `/api/bars` serves them (D: "YYYY-MM-DD"), from its entry header and body bytes. */
export function pieceRows(entry, body) {
  const d = decodeBody({ bars: entry.bars, first: entry.first, last: entry.last, tunit: entry.tunit,
    vscale: entry.vscale, body: entry.body, crc: entry.crc }, body)
  const out = new Array(d.t.length)
  for (let i = 0; i < d.t.length; i++) {
    out[i] = {
      t: entry.tf === 'D' ? new Date(d.t[i] * 1000).toISOString().slice(0, 10) : d.t[i],
      o: d.o[i] / entry.pscale, h: d.h[i] / entry.pscale, l: d.l[i] / entry.pscale, c: d.c[i] / entry.pscale,
      v: entry.vscale === 1 ? d.v[i] : d.v[i] / entry.vscale,
    }
  }
  return out
}

/** Compare the window with the painted answer's rows. Pure. -> {outcome, checked, missing, mismatch, extra, field} */
export function compareWindow(rows, answerRows, tf) {
  const byT = new Map()
  for (const r of answerRows || []) if (r && r.t != null) byT.set(r.t, r)
  let missing = 0
  let mismatch = 0
  let field = null
  for (const w of rows) {
    const a = byT.get(w.t)
    if (!a) { missing++; continue }
    for (const k of FIELDS) {
      if (!Object.is(Number(a[k]), w[k])) { mismatch++; field = field || k; break }
    }
  }
  let extra = 0
  if (rows.length) {
    const lo = rows[0].t
    const hi = rows[rows.length - 1].t
    const inWindow = new Set(rows.map((w) => w.t))
    for (const a of answerRows || []) {
      if (!a || a.t == null || a.t < lo || a.t > hi || inWindow.has(a.t)) continue
      // intraday: the window is the regular-session view, so only a regular-session bar it lacks is a difference
      if (tf !== 'D' && !isRthBar(a.t)) continue
      extra++
    }
  }
  const outcome = mismatch ? 'mismatch' : missing ? 'missing' : extra ? 'extra' : 'ok'
  return { outcome, checked: rows.length, missing, mismatch, extra, field }
}

/** One page's shadow: `observe(key, answer)` (index.js beforeAnswer). Everything injectable for the rails. */
export function createEwShadow({ fetchImpl = (u, o) => fetch(u, o), enabled = ewShadowEnabled, now = () => Date.now(),
                                 idle = idleSlot, win = globalThis.window } = {}) {
  const seen = new Set()
  const counts = {}               // `${tf}:${outcome}` -> n
  const samples = []              // the first few differences, for a person reading window.__uctEwShadow
  let manifest = null
  let manifestAt = -Infinity
  let manifestP = null
  let inflight = 0
  const bump = (tf, outcome) => { const k = `${tf}:${outcome}`; counts[k] = (counts[k] || 0) + 1 }

  async function _manifest() {
    if (manifest && now() - manifestAt < MANIFEST_TTL_MS) return manifest
    if (!manifestP) {
      manifestP = (async () => {
        try {
          const r = await fetchImpl(EW_MANIFEST, { credentials: 'same-origin', cache: 'no-store' })
          if (r.ok) { manifest = await r.json(); manifestAt = now() }
        } catch { /* no manifest: nothing to compare */ }
        manifestP = null
        return manifest
      })()
    }
    return manifestP
  }

  async function _check(p, answerRows) {
    const m = await _manifest()
    const build = buildFor(m, p.tf)
    if (!build) { bump(p.tf, 'nopack'); return }
    let r
    try {
      r = await fetchImpl(`/api/seed/v1/${build}/${p.tf}/sym/${encodeSymbol(p.sym)}`, { credentials: 'same-origin' })
    } catch { bump(p.tf, 'error'); return }
    if (r.status === 404) { bump(p.tf, 'absent'); return }
    if (r.status === 409) { bump(p.tf, 'refused'); return }
    if (!r.ok) { bump(p.tf, 'error'); return }
    let rows
    try {
      const entry = JSON.parse(r.headers.get(ENTRY_HEADER) || 'null')
      if (!entry || entry.tf !== p.tf) throw new Error('entry')
      const bytes = new Uint8Array(await r.arrayBuffer())
      await idleP(idle)                          // the decode, in an idle slot of its own
      rows = pieceRows(entry, bytes)
    } catch { bump(p.tf, 'error'); return }
    const res = compareWindow(rows, answerRows, p.tf)
    bump(p.tf, res.outcome)
    if (res.outcome !== 'ok' && samples.length < 20) samples.push({ key: p.key, ...res })
  }

  function observe(key, answer) {
    try {
      if (!enabled()) return
      const p = parseKey(key)
      if (!p || p.window || p.cacheTf === '60e' || !SEED_TFS.includes(p.tf)) return
      if (!answer || answer.delta || answer.no_data || answer.error || !Array.isArray(answer.bars) || !answer.bars.length) return
      if (seen.has(key)) return
      if (inflight >= MAX_INFLIGHT) return
      seen.add(key)
      if (seen.size > MAX_KEYS) seen.delete(seen.values().next().value)
      const bars = answer.bars                    // a REFERENCE: nothing is copied in the answer's task
      inflight++
      idle(() => {
        let rows
        try { rows = bars.slice() } catch { inflight--; bump(p.tf, 'error'); return }   // the COPY, in idle time
        _check(p, rows).catch(() => bump(p.tf, 'error')).finally(() => { inflight-- })
      })
    } catch { /* the shadow owes the chart nothing */ }
  }

  function report() { return { v: 1, counts: { ...counts }, samples: samples.slice() } }
  if (win && typeof win === 'object') {
    try { Object.defineProperty(win, '__uctEwShadow', { configurable: true, get: report }) } catch { /* read-only window */ }
  }
  return { observe, report, _state: () => ({ inflight, seen: seen.size }) }
}

let _shadow = null
/** The page's one shadow (ewShadowFlag.js `ewShadowHook` forwards here once the module is loaded). */
export function ewShadowObserve(key, answer) {
  if (!_shadow) {
    if (!ewShadowEnabled()) return
    _shadow = createEwShadow()
    _armBeacon()
  }
  _shadow.observe(key, answer)
}

/** One `kind: "ew"` perf beacon when the page is hidden or left (api/services/perf_beacon.py validates it). */
function _armBeacon() {
  try {
    const doc = globalThis.document
    const nav = globalThis.navigator
    if (!doc || !nav || typeof nav.sendBeacon !== 'function') return
    let sent = false
    const send = () => {
      if (sent || !_shadow) return
      const { counts } = _shadow.report()
      if (!Object.keys(counts).length) return
      sent = true
      const body = { page: '/charts', client: 'browser', kind: 'ew', ew: { v: 1, counts } }
      try { nav.sendBeacon('/api/perf/beacon', new Blob([JSON.stringify(body)], { type: 'application/json' })) } catch { sent = false }
    }
    doc.addEventListener('visibilitychange', () => { if (doc.visibilityState === 'hidden') send() })
    globalThis.addEventListener?.('pagehide', send)
  } catch { /* no beacon: the counters stay on window.__uctEwShadow */ }
}
