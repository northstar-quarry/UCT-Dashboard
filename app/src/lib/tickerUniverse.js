// ⭐⭐ (2026-11-27, owner: "close to 30MS for everything always") THE TICKER UNIVERSE, IN THE BROWSER, FOR THE KEYSTROKE.
//
// The chart's symbol search learned that typed text IS a ticker only from a /api/ticker-search answer, and at a typist's
// pace (150-250 ms a key) that debounced answer is aborted by the next key before it lands: the typed ticker was warmed
// 140 ms after the last key (the typing pause), 10 ms before a typical Enter, against a cold page of 100-350 ms. With the
// list here, the exact ticker is known on its LAST KEY, and a prefix with one completion names it on the prefix.
//
// The list is `/api/ticker-universe` (the cap universe /api/ticker-search ranks, ~3,600 symbols, ~27 KB, ~10 KB gzip),
// fetched LAZILY (the first time a symbol search opens: never on any page's first open) and kept in localStorage under
// its version, refreshed in the background once a day. Every reader is synchronous and answers null while nothing is
// loaded, so a caller falls back to what it did before (the typing pause).

const STORE_KEY = 'uct.tickerUniverse'
const FRESH_MS = 24 * 60 * 60 * 1000
const URL = '/api/ticker-universe'
// ⭐ (2026-11-28, the typed A/B: 132 of 168 typed presses had NOTHING asked before Enter) THE COMMON SHARES BEYOND THE CAP
// UNIVERSE. A ticker below the cap universe's $300M (a small cap a member opens) was unknown at the keystroke, so its
// typed warm waited for the typing pause and lost the race to Enter. This second list is every symbol of the search
// index Massive types as a common share (raw CS / ADRC: /api/ticker-universe/common-stocks, served from the index in
// memory), kept beside the cap list: those symbols are KNOWN and complete like the cap universe's, ranked after them
// (no popularity rank). Loaded with the cap list, kept in this browser for a day; a "not ready" answer is never kept.
const COMMON_STORE_KEY = 'uct.tickerUniverse.common'
const COMMON_URL = '/api/ticker-universe/common-stocks'

let _list = null        // sorted upper-case symbols, or null (not loaded)
let _v = null           // the held list's version (the server's `v`)
let _set = null
// (2026-11-28, zero-network plan 1.4) SYM -> the market's popularity rank (1 = the busiest by 20-session dollar volume,
// the order /api/ticker-search breaks its ties by). Additive: an answer or a cached copy without `pop` ranks A-Z.
let _pop = new Map()
let _loading = null
let _checkedAt = 0
let _cap = null          // the cap universe's own sorted symbols (the server's list), or null
let _common = null       // the common shares beyond it (sorted), or null
// (2026-12-06, typed trace on production: DJSZ, KIXTR, OHACU... nothing asked before Enter, first bars 70-190 ms after it)
// EVERY OTHER SYMBOL OF THE SEARCH INDEX (units, warrants, rights, preferreds, funds: the common-shares answer's `other`).
// KNOWN at the keystroke (isKnownTicker), so their typed warm leaves on the last key like a stock's; never a completion
// (a prefix still completes to shares and ETFs only, as before). (2026-12-23) The EXACT text is listed (rankedCompletions),
// so the device lane reads it at the keystroke like a share (`exactOther`: never the visible list).
let _other = null
let _commonLoading = null
let _commonAt = 0
/** (review of #3129) A "not ready" (or failed) answer is asked again only after this: never on every search open. */
export const COMMON_RETRY_MS = 60 * 1000
let _commonMissAt = 0
// (2026-11-29) THE ETFS of the search index (/api/ticker-universe/etfs): the cap universe and the common shares are
// stocks only, so ETF text (GLD, SLV) completed to a stock that starts with it (GLDD, SLVM). Kept beside them like the
// common shares: known and completed, ranked after the ranked names, a day in this browser, "not ready" never kept.
const ETF_STORE_KEY = 'uct.tickerUniverse.etfs'
const ETF_URL = '/api/ticker-universe/etfs'
let _etf = null
let _etfLoading = null
let _etfAt = 0
let _etfMissAt = 0   // a not-ready / failed ETF answer: asked again after COMMON_RETRY_MS, as the common shares are

/** The readers' list: the cap universe and the common shares, one sorted array (a symbol once). */
function _rebuild() {
  if (!_cap && !_common && !_etf) { _list = null; _set = null; return }
  const set = new Set([...(_cap || []), ...(_common || []), ...(_etf || [])])
  _list = [...set].sort()
  _set = _other ? new Set([...set, ..._other]) : set
}

function _adopt(symbols, pop = null) {
  if (!Array.isArray(symbols) || !symbols.length) return false
  const pm = new Map()
  symbols.forEach((s, i) => {
    const r = Array.isArray(pop) ? Number(pop[i]) : 0
    if (typeof s === 'string' && s && Number.isFinite(r) && r > 0) pm.set(s.toUpperCase(), r)
  })
  const list = symbols.filter((s) => typeof s === 'string' && s).map((s) => s.toUpperCase())
  list.sort()
  _cap = list
  _pop = pm
  _rebuild()
  return true
}

function _readCache() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORE_KEY) : null
    if (!raw) return null
    const c = JSON.parse(raw)
    return c && Array.isArray(c.symbols) ? c : null
  } catch { return null }
}

function _adoptCommon(symbols, other = null) {
  if (!Array.isArray(symbols) || !symbols.length) return false
  _common = [...new Set(symbols.filter((s) => typeof s === 'string' && s).map((s) => s.toUpperCase()))].sort()
  _other = Array.isArray(other) && other.length ? [...new Set(other.filter((s) => typeof s === 'string' && s).map((s) => s.toUpperCase()))] : null
  _rebuild()
  return true
}

/**
 * Load the common shares beyond the cap universe (this browser's copy at once, else the server, once a day). Resolves
 * true when they are held. Never rejects. An answer that is not `ready` (the server's index without raw types yet) is
 * not adopted nor kept: the next search asks again.
 */
export function ensureCommonShares({ fetchImpl } = {}) {
  if (!_common) {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(COMMON_STORE_KEY) : null
      const c = raw ? JSON.parse(raw) : null
      if (c && Array.isArray(c.symbols) && _adoptCommon(c.symbols, c.other)) _commonAt = Number(c.at) || 0
    } catch { /* no copy */ }
  }
  if (_common && Date.now() - _commonAt < FRESH_MS) return Promise.resolve(true)
  if (_commonLoading) return _commonLoading
  if (_commonMissAt && Date.now() - _commonMissAt < COMMON_RETRY_MS) return Promise.resolve(!!_common)
  const f = fetchImpl || (typeof fetch === 'function' ? fetch : null)
  if (!f) return Promise.resolve(!!_common)
  _commonLoading = Promise.resolve()
    .then(() => f(COMMON_URL, { credentials: 'same-origin' }))
    .then((r) => (r && r.ok ? r.json() : null))
    .then((j) => {
      if (!j || j.ready !== true || !Array.isArray(j.rows)) { _commonMissAt = Date.now(); return !!_common }
      const syms = j.rows.map((r) => (Array.isArray(r) ? r[0] : r)).filter((s) => typeof s === 'string')
      if (_adoptCommon(syms, j.other)) {
        _commonMissAt = 0
        _commonAt = Date.now()
        try { localStorage.setItem(COMMON_STORE_KEY, JSON.stringify({ at: _commonAt, symbols: _common, other: _other || [] })) } catch { /* memory only */ }
      }
      return !!_common
    })
    .catch(() => { _commonMissAt = Date.now(); return !!_common })
    .finally(() => { _commonLoading = null })
  return _commonLoading
}

/** Load the ETFs of the search index (this browser's copy at once, else the server, once a day). Never rejects. */
export function ensureEtfs({ fetchImpl } = {}) {
  if (!_etf) {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(ETF_STORE_KEY) : null
      const c = raw ? JSON.parse(raw) : null
      if (c && Array.isArray(c.symbols) && c.symbols.length) { _etf = [...new Set(c.symbols.map((s) => String(s).toUpperCase()))].sort(); _etfAt = Number(c.at) || 0; _rebuild() }
    } catch { /* no copy */ }
  }
  if (_etf && Date.now() - _etfAt < FRESH_MS) return Promise.resolve(true)
  if (_etfLoading) return _etfLoading
  if (_etfMissAt && Date.now() - _etfMissAt < COMMON_RETRY_MS) return Promise.resolve(!!_etf)
  const f = fetchImpl || (typeof fetch === 'function' ? fetch : null)
  if (!f) return Promise.resolve(!!_etf)
  _etfLoading = Promise.resolve()
    .then(() => f(ETF_URL, { credentials: 'same-origin' }))
    .then((r) => (r && r.ok ? r.json() : null))
    .then((j) => {
      if (!j || j.ready !== true || !Array.isArray(j.rows) || !j.rows.length) { _etfMissAt = Date.now(); return !!_etf }
      const syms = j.rows.map((r) => (Array.isArray(r) ? r[0] : r)).filter((s) => typeof s === 'string' && s)
      if (syms.length) {
        _etf = [...new Set(syms.map((s) => s.toUpperCase()))].sort()
        _etfMissAt = 0
        _etfAt = Date.now()
        _rebuild()
        try { localStorage.setItem(ETF_STORE_KEY, JSON.stringify({ at: _etfAt, symbols: _etf })) } catch { /* memory only */ }
      }
      return !!_etf
    })
    .catch(() => { _etfMissAt = Date.now(); return !!_etf })
    .finally(() => { _etfLoading = null })
  return _etfLoading
}

function _writeCache(v, symbols) {
  const pop = symbols.map((s) => _pop.get(s) || 0)
  try { localStorage.setItem(STORE_KEY, JSON.stringify({ v, at: Date.now(), symbols, pop })) } catch { /* a full store: memory only */ }
}

/**
 * Load the universe (from this browser's copy at once, then from the server when that copy is missing or a day old).
 * Resolves true when a list is held. Never rejects; safe to call on every open of a search.
 */
export function ensureTickerUniverse({ fetchImpl } = {}) {
  if (!_list) {
    const c = _readCache()
    if (c) { _adopt(c.symbols, c.pop); _checkedAt = Number(c.at) || 0; _v = c.v ?? null }
  }
  if (_list && Date.now() - _checkedAt < FRESH_MS) return Promise.resolve(true)
  if (_loading) return _loading
  const f = fetchImpl || (typeof fetch === 'function' ? fetch : null)
  if (!f) return Promise.resolve(!!_list)
  _loading = Promise.resolve()
    .then(() => f(URL, { credentials: 'same-origin' }))
    .then((r) => (r && r.ok ? r.json() : null))
    .then((j) => {
      _checkedAt = Date.now()
      if (j && _adopt(j.symbols, j.pop)) { _v = j.v ?? null; _writeCache(_v, _cap) }
      return !!_list
    })
    .catch(() => !!_list)
    .finally(() => { _loading = null })
  return _loading
}

// ⭐⭐ (2026-12-23, owner: every crypto chart under 100 ms) A COIN'S PAIR IS A NAME TOO. The lists are stocks and funds, so a
// typed BTCUSD was "no ticker": nothing was asked before Enter, and every coin's first chart waited out the whole trip
// (82 ms of network under a 3 ms answer). Its shape says it whole (lib/cryptoPairs isPairShaped, restated so this module
// pulls in no price reader): no list needed, and none of its prefixes match.
const PAIR = /^[A-Z0-9]{3,20}USD$/

/** Is `text` a ticker of the universe, or a coin's pair? true / false, or null while no list is held (the caller decides as
 *  before). */
export function isKnownTicker(text) {
  const t = String(text || '').trim().toUpperCase()
  if (PAIR.test(t)) return true
  if (!_set) return null
  return _set.has(t)
}

// ⭐ (2026-12-24, his /charts board: a coin opened right after typing took 276 to 989 ms, a stock 261 to 528) ...AND ITS LAST
// LETTERS ARE KNOWN BEFORE THEY ARE TYPED. A stock is named from its prefix (NVD: NVDA); a pair completed nothing, so it was
// asked for at its last key and Enter often came before the answer. Three letters or more and the start of USD (ATOMU,
// ATOMUS), which no ticker of the lists is or starts with, can only become the pair.
const PAIR_BEGUN = /^[A-Z0-9]{3,17}US?$/
function _pairBegun(p) {
  if (!PAIR_BEGUN.test(p) || isKnownTicker(p) !== false || hasLongerCompletion(p) !== false) return null
  return p.endsWith('US') ? `${p}D` : `${p}SD`
}

/**
 * The ONE ticker that starts with `prefix`, or null: none, several (GOO: GOOG and GOOGL), or no list held. The prefix
 * itself counts as one of them when it is a ticker (GOOG: GOOG and GOOGL, so null; the exact answer is isKnownTicker).
 */
export function uniqueCompletion(prefix) {
  if (!_list) return null
  const p = String(prefix || '').trim().toUpperCase()
  if (!p) return null
  let lo = 0, hi = _list.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (_list[mid] < p) lo = mid + 1; else hi = mid }
  if (lo >= _list.length || !_list[lo].startsWith(p)) return _pairBegun(p)   // (no ticker starts with it: a pair begun, or none)
  if (lo + 1 < _list.length && _list[lo + 1].startsWith(p)) return null
  return _list[lo]
}

/** (review of #2938) The server named its list's version (every /api/ticker-search answer carries it): a held list of
 *  another version is replaced now, not after its day. Never throws. */
export function noteTickerUniverseVersion(v, opts = {}) {
  if (!v || !_list || v === _v || _loading) return
  _checkedAt = 0
  ensureTickerUniverse(opts)
}

/** (2026-12-17) The market's popularity rank of `sym` (1 = busiest), or null: not ranked, or no list held. */
export function tickerRank(sym) {
  const r = _pop.get(String(sym || '').trim().toUpperCase())
  return Number.isFinite(r) && r > 0 ? r : null
}

/** Does a LONGER ticker start with `text` (AM: AMZN)? null while no list is held. */
export function hasLongerCompletion(text) {
  if (!_list) return null
  const p = String(text || '').trim().toUpperCase()
  if (!p) return false
  let lo = 0, hi = _list.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (_list[mid] <= p) lo = mid + 1; else hi = mid }
  return lo < _list.length && _list[lo].startsWith(p)
}

/**
 * ⭐ (2026-11-28, zero-network plan 1.4) THE TICKERS THE TYPED TEXT CAN STILL BECOME, best first: at most `k` of the
 * universe's tickers that START WITH `prefix` (prefix only: never a contains match), ranked
 *   exact text > this member's own score (`score(sym)`, lib/typedHistory: what they open, decayed) > the market's
 *   popularity (`pop`, 1 = busiest) > shorter > A-Z.
 * [] while no list is held, for empty text, or when nothing starts with it. `exclude`: a symbol never returned (the one
 * the chart already shows).
 * ⭐ (2026-12-23, typed gap T2: all 7 slow normal-PC typed rows for units, warrants, rights and preferreds, APLMW, PTORU,
 * HSCSW, IDACU, SCIIU, CRANU, BIDWR, were painted by the intent lane, never the device lane) ...AND THE TEXT ITSELF WHEN IT IS
 * ONE OF THE INDEX'S OTHER SYMBOLS (`_other`: known since 2026-12-06, never a completion). The device lane (chart/typedLocal
 * typedLocalList) and the candidate pool (SymbolSearch) list only what this returns, so a typed IDACU read nothing from the
 * device at its keystroke and named no hidden layer: the switch waited for the intent lane's server answer. Only the EXACT
 * text: a prefix still completes to shares and ETFs alone (KIX never becomes KIXTR). The test is one lookup in `_set`
 * (built once when a list is adopted, `_rebuild`), never a list built on the keystroke. ONLY FOR A CALLER THAT ASKS
 * (`exactOther: true`, review of #6108): the visible suggestion list (chart/localSuggestions) keeps its rows as before
 * ("Go to IDACU", then the server's answer).
 */
export function rankedCompletions(prefix, k = 3, { score = null, exclude = null, exactOther = false } = {}) {
  if (!_list || !(k > 0)) return []
  const p = String(prefix || '').trim().toUpperCase()
  if (!p) return []
  const ex = exclude ? String(exclude).toUpperCase() : null
  let lo = 0, hi = _list.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (_list[mid] < p) lo = mid + 1; else hi = mid }
  const rows = []
  // `_set` is the readers' list and `_other` together: held there and not at `lo` means `_other` alone holds it
  if (exactOther === true && p !== ex && _list[lo] !== p && isKnownTicker(p)) rows.push({ s: p, exact: true, sc: 0, pop: Infinity })
  const pair = exactOther === true ? _pairBegun(p) : null      // (the typed lanes only, as above)
  if (pair) return pair === ex ? [] : [pair]
  for (let i = lo; i < _list.length && _list[i].startsWith(p); i++) {
    const s = _list[i]
    if (s === ex) continue
    let sc = 0
    if (typeof score === 'function') { try { sc = Number(score(s)) || 0 } catch { sc = 0 } }
    rows.push({ s, exact: s === p, sc, pop: _pop.get(s) || Infinity })
  }
  rows.sort((a, b) => (b.exact - a.exact) || (b.sc - a.sc) || (a.pop - b.pop) || (a.s.length - b.s.length) || (a.s < b.s ? -1 : a.s > b.s ? 1 : 0))
  return rows.slice(0, k).map((r) => r.s)
}

/** (2026-12-12, the pack presence probe) The `n` busiest tickers of the cap universe (popularity, 1 = busiest), [] while no
 *  list is held. Every bars pack carries them, so a sample of their keys says whether a pack's pre-seed is in the store. */
export function universeSample(n = 64) {
  if (!_cap || !(n > 0)) return []
  // (a tie, and every ticker with no popularity, stays A-Z: `_cap` is sorted and Array.prototype.sort is stable)
  return [..._cap].sort((a, b) => (_pop.get(a) || Infinity) - (_pop.get(b) || Infinity)).slice(0, n)
}
/** (review of #4854, L2) ...from what this browser already holds (memory, else its saved copy): NEVER a fetch, so a pack's
 *  presence probe adds no request on a first open and nothing that can hang the pack's lock. [] when neither is held. */
export function cachedUniverseSample(n = 64) {
  if (!_cap) {
    const c = _readCache()
    if (c) { _adopt(c.symbols, c.pop); _checkedAt = Number(c.at) || 0; _v = c.v ?? null }
  }
  return universeSample(n)
}

/** Tests: forget the list (and, with `cache`, this browser's copy). */
export function __resetTickerUniverseForTests({ cache = true } = {}) {
  _list = null; _set = null; _loading = null; _checkedAt = 0; _v = null; _pop = new Map()
  _cap = null; _common = null; _other = null; _commonLoading = null; _commonAt = 0; _commonMissAt = 0
  _etf = null; _etfLoading = null; _etfAt = 0; _etfMissAt = 0
  if (cache) { try { localStorage.removeItem(STORE_KEY); localStorage.removeItem(COMMON_STORE_KEY); localStorage.removeItem(ETF_STORE_KEY) } catch { /* */ } }
}
