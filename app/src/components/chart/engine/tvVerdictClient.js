// app/src/components/chart/engine/tvVerdictClient.js
//
// ⭐⭐ G10 — the browser's ONE reader of the served TradingView capture verdict (`GET /api/pine/tv-verdict`,
// `api/services/tv_capture_verdict.py`). Asked once per (script hash, ledger lane) per page, cached, and announced
// to subscribers when it lands. Nothing is decided here: the answer is the server's, the ledger's freshness rule
// is the ledger's. A failed read is `unavailable`, never a match.

export const TV_VERDICT_PATH = '/api/pine/tv-verdict'
const STATES = new Set(['match', 'diverge', 'stale', 'unproven', 'none'])

const _answers = new Map()
const _listeners = new Set()
let _fetcher = defaultFetcher

// ⛔ Disarmed under the test runner: suites that count `fetch` calls never meet a GET they did not arm; a rail arms
// its own with `__setTvVerdictFetcherForTests`. (This module is never in the runtime lane's compute closure.)
const TEST_RUN = (() => { try { return import.meta.env.MODE === 'test' } catch { return false } })()

function defaultFetcher(shas, lane) {
  if (TEST_RUN || typeof window === 'undefined' || typeof fetch !== 'function') return Promise.resolve(null)
  const q = shas.map((s) => `sha=${encodeURIComponent(s)}`).join('&')
  return Promise.resolve(fetch(`${TV_VERDICT_PATH}?${q}&lane=${encodeURIComponent(lane)}`, { credentials: 'include' }))
    .then((r) => (r && r.ok ? r.json() : null))
}

const keyOf = (identity) => `${identity.lane}|${[...identity.shas].sort().join(',')}`

function announce() {
  for (const fn of [..._listeners]) {
    try { fn() } catch { /* a listener may not take the others down */ }
  }
}

/** The answer for `identity` (`proofBadges.pineIdentityOf`): the served verdict, `{state: 'checking'}` while it is
 *  asked (asking it now), `{state: 'unavailable'}` when it could not be read, or null for no identity. */
export function tvVerdictFor(identity) {
  if (!identity || !Array.isArray(identity.shas) || !identity.shas.length) return null
  const k = keyOf(identity)
  if (_answers.has(k)) return _answers.get(k)
  const checking = Object.freeze({ state: 'checking' })
  _answers.set(k, checking)
  let p
  try { p = Promise.resolve(_fetcher(identity.shas, identity.lane)) } catch { p = Promise.resolve(null) }
  p.then((d) => (d && STATES.has(d.state) && d.lane === identity.lane ? Object.freeze({ ...d }) : Object.freeze({ state: 'unavailable' })),
    () => Object.freeze({ state: 'unavailable' }))
    .then((answer) => { _answers.set(k, answer); announce() })
  return checking
}

/** Subscribe to answers landing; returns the unsubscribe. */
export function onTvVerdictChange(fn) {
  _listeners.add(fn)
  return () => { _listeners.delete(fn) }
}

/** Rails only: replace the fetcher (`(shas, lane) => Promise<body|null>`) and forget every answer. */
export function __setTvVerdictFetcherForTests(fn) {
  _fetcher = typeof fn === 'function' ? fn : defaultFetcher
  _answers.clear()
}
