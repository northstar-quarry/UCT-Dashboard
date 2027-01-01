// useTickerSuggest — debounced predictive ticker search over /api/ticker-search.
//
// Extracted so the watchlist add-bar combobox (and any future inline ticker
// input) shares ONE debounce/abort/fallback implementation.
//
// SymbolSearch.jsx deliberately keeps its own copy rather than adopting this:
// its forwardRef `openWith()` surface is load-bearing for ChartWidget's
// type-to-search (see CLAUDE.md "Critical invariants"), and refactoring it to
// consume a hook is risk with no user-visible payoff. This hook is additive.
import { useState, useEffect, useRef, useMemo } from 'react'
import { buildingRatio, ratioRows, COMMON_LEGS } from '../components/chart/ratioSearch'
import { parseRatio } from '../lib/ratioSymbol'
import { POPULAR_RESULTS } from '../components/chart/symbolSearchModel'
import { localSuggestionRows, mergeServerRows, typedFirst } from '../components/chart/localSuggestions'
import { ensureTickerUniverse, ensureCommonShares, ensureEtfs } from '../lib/tickerUniverse'
import { searchListsNow } from '../lib/searchListsAhead'
import { historyScore } from '../lib/typedHistory'

// Shown when the query is empty. Names are baked in so the dropdown is never
// bare on a cold ticker_meta cache (same rationale as SymbolSearch's list).
export const POPULAR_TICKERS = [
  { ticker: 'SPY', name: 'SPDR S&P 500 ETF Trust' },
  { ticker: 'QQQ', name: 'Invesco QQQ Trust' },
  { ticker: 'NVDA', name: 'NVIDIA Corp.' },
  { ticker: 'AAPL', name: 'Apple Inc.' },
  { ticker: 'MSFT', name: 'Microsoft Corp.' },
  { ticker: 'AMZN', name: 'Amazon.com Inc.' },
  { ticker: 'META', name: 'Meta Platforms Inc.' },
  { ticker: 'GOOGL', name: 'Alphabet Inc. Class A' },
  { ticker: 'TSLA', name: 'Tesla Inc.' },
  { ticker: 'AVGO', name: 'Broadcom Inc.' },
  { ticker: 'AMD', name: 'Advanced Micro Devices' },
  { ticker: 'PLTR', name: 'Palantir Technologies' },
]

const DEBOUNCE_MS = 150

/**
 * @param {string} query      raw user input
 * @param {object} opts
 * @param {boolean} opts.enabled  skip fetching entirely when false (menu closed)
 * @param {number}  opts.limit    max server results
 * @param {boolean} opts.ratios   a ratio typed (`QQQ/SP`) searches its last symbol and lists whole formulas
 * @param {boolean} opts.likeSymbolSearch  rows the way the chart's symbol search builds them (the watchlist widget's add
 *   menu, owner 12-27: "a smaller version of our main symbol search"): its popular list for an empty text, the tickers
 *   the text can become from this browser's universe AT THE KEYSTROKE (localSuggestions.js), the server's answer merged
 *   in (names, types, what the browser does not hold) without moving the top row, and its typed-text-first order.
 * @returns {{results: Array<{ticker, name, _typed?}>, loading: boolean}}
 */
export default function useTickerSuggest(query, { enabled = true, limit = 12, ratios = false, likeSymbolSearch = false } = {}) {
  // Only SERVER results are state. The empty-query case is derived below rather
  // than written into state — a synchronous setState in an effect body causes a
  // cascading render (and trips react-hooks/set-state-in-effect).
  const [fetched, setFetched] = useState([])
  const [served, setServed] = useState([])           // the answer as the server gave it (likeSymbolSearch merges it)
  const [fetchedFor, setFetchedFor] = useState('')   // the query `fetched` answers: until the next answer lands it is an older one
  const [loading, setLoading] = useState(false)
  const abortRef = useRef(null)
  // Belt-and-suspenders alongside AbortController (mirrors CommandPalette.jsx/
  // SecuritySymbolInput.jsx's own reqIdRef): a real fetch() honors the abort
  // signal, but this guard means correctness never depends on that -- a stale
  // response can never land even if something in the chain ignores the signal.
  const reqIdRef = useRef(0)
  const typed = (query || '').trim().toUpperCase()
  const building = useMemo(() => (ratios ? buildingRatio(typed) : null), [ratios, typed])
  const q = building ? building.leg : typed

  // likeSymbolSearch: the universe the local rows come from (the chart's search holds it too; each loads once a page)
  useEffect(() => {
    if (!likeSymbolSearch || !enabled) return
    try { searchListsNow(); ensureTickerUniverse(); ensureCommonShares(); ensureEtfs() } catch { /* the server still answers */ }
  }, [likeSymbolSearch, enabled])
  // ...and the rows the text can become, at the keystroke (null: no universe held, or not ticker-shaped)
  const localRows = useMemo(
    () => (likeSymbolSearch && q && !building ? localSuggestionRows(q, { score: historyScore, k: limit }) : null),
    [likeSymbolSearch, q, building, limit],
  )

  useEffect(() => {
    if (!enabled || !q) return

    if (abortRef.current) abortRef.current.abort()
    const ctl = new AbortController()
    abortRef.current = ctl
    const myReqId = ++reqIdRef.current

    const t = setTimeout(() => {
      setLoading(true)
      fetch(`/api/ticker-search?q=${encodeURIComponent(q)}&limit=${limit}`, { signal: ctl.signal })
        .then(r => (r.ok ? r.json() : Promise.reject(r.status)))
        .then(j => {
          if (reqIdRef.current !== myReqId) return
          const arr = Array.isArray(j?.results) ? j.results : []
          // Always keep a literal "add {q}" escape hatch so a ticker outside the
          // $300M cap universe (or a brand-new listing) can still be added.
          const hasExact = arr.some(r => r.ticker === q)
          setFetched(hasExact ? arr : [...arr, { ticker: q, name: null, _typed: true }])
          setServed(arr)
          setFetchedFor(q)
          setLoading(false)
        })
        .catch(err => {
          if (reqIdRef.current !== myReqId) return
          if (err?.name === 'AbortError') return
          // Network/4xx — degrade to the typed value so Enter still works.
          setFetched([{ ticker: q, name: null, _typed: true }])
          setServed([])
          setFetchedFor(q)
          setLoading(false)
        })
    }, DEBOUNCE_MS)

    return () => { clearTimeout(t); ctl.abort() }
  }, [q, enabled, limit])

  // Drop any in-flight request when the consumer unmounts.
  useEffect(() => () => { if (abortRef.current) abortRef.current.abort() }, [])

  const ratioResults = useMemo(() => {
    if (!building) return null
    const whole = parseRatio(typed)?.symbol
    const rows = ratioRows(q ? (fetchedFor === q ? fetched : []) : COMMON_LEGS, building)
    // what was typed, when it is a whole formula (`(XLK+XLC)/SPY`), is always on offer
    return whole && !rows.some((r) => parseRatio(r.ticker)?.symbol === whole) ? [...rows, { ticker: whole, name: null, _typed: true }] : rows
  }, [building, typed, q, fetched, fetchedFor])

  // likeSymbolSearch (SymbolSearch's own order): the typed text's row first, the universe's rows at the key, the answer
  // merged in when it lands (a failed or empty answer takes nothing off the screen)
  const searchResults = useMemo(() => {
    if (!likeSymbolSearch || building) return null
    if (!q) return POPULAR_RESULTS
    const typedRow = [{ ticker: q, name: null, _typed: true }]
    if (fetchedFor !== q) return localRows || typedRow
    if (localRows) return mergeServerRows(localRows, served, { typed: q })
    return served.length ? typedFirst(served, q) : typedRow
  }, [likeSymbolSearch, building, q, fetchedFor, localRows, served])

  return {
    results: ratioResults ?? searchResults ?? (q ? fetched : POPULAR_TICKERS),
    loading: q ? loading : false,
    // the rows answer an OLDER query than the text: Enter must take the text, never their first row
    stale: !!q && fetchedFor !== q,
  }
}
