import { useEffect, useState } from 'react'

// The ETF-symbol universe (Massive reference type=ETF), fetched once from
// /api/etf/symbols and cached module-wide so the chart can decide whether to show
// the "View Holdings" button without a per-mount request. Mirrors useBreadthSymbols.

// ⭐ (2026-11-30, zero shifts) REMEMBERED ON THE DEVICE. The list is the device's last answer (localStorage
// ETF_SYMBOLS_STORE_NAME) from the first render, so a repeat profile knows a fund's ▾ before any request; the page still
// asks once and adopts the answer (a changed list re-renders the readers). A failed or empty answer never replaces it.
export const ETF_SYMBOLS_STORE_NAME = 'uct.etfSymbols.v1'
function _readStored() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(ETF_SYMBOLS_STORE_NAME) : null
    const arr = raw ? JSON.parse(raw) : null
    return Array.isArray(arr) && arr.length ? new Set(arr.map((s) => String(s).toUpperCase())) : null
  } catch { return null }
}
let _cache = _readStored()   // Set<string> (uppercased tickers), or null until known
let _fresh = false           // this page has the server's answer
let _promise = null
const _subs = new Set()

function _load() {
  if (_fresh) return Promise.resolve(_cache)
  if (_promise) return _promise
  if (typeof fetch !== 'function') {          // jsdom / SSR — no network
    _fresh = true
    if (!_cache) _cache = new Set()
    return Promise.resolve(_cache)
  }
  _promise = fetch('/api/etf/symbols', { credentials: 'include' })
    .then(r => (r.ok ? r.json() : { symbols: [] }))
    .then(data => {
      const list = (data.symbols || []).map(s => String(s).toUpperCase())
      _fresh = true
      if (list.length) {
        const same = _cache && _cache.size === list.length && list.every((s) => _cache.has(s))
        if (!same) {
          _cache = new Set(list)
          try { localStorage.setItem(ETF_SYMBOLS_STORE_NAME, JSON.stringify(list)) } catch { /* full or blocked */ }
          _subs.forEach(fn => fn(_cache))
        }
      } else if (!_cache) { _cache = new Set(); _subs.forEach(fn => fn(_cache)) }
      return _cache
    })
    .catch(() => {
      _fresh = true
      if (!_cache) _cache = new Set()
      return _cache
    })
  return _promise
}

/** Tests only: forget the module state and re-read the device's copy. */
export function __resetEtfSymbolsForTests() { _cache = _readStored(); _fresh = false; _promise = null; _subs.clear() }

/** Returns { ready, isEtf(sym) }. */
export default function useEtfSymbols() {
  const [set, setSet] = useState(_cache)
  useEffect(() => {
    if (_fresh) return            // this page has the server's answer (seeded via the useState initializer)
    let alive = true
    const fn = (s) => { if (alive) setSet(s) }
    _subs.add(fn)
    _load()
    return () => { alive = false; _subs.delete(fn) }
  }, [])
  return {
    ready: !!set,
    isEtf: (sym) => !!set && !!sym && set.has(String(sym).toUpperCase()),
  }
}
