// app/src/lib/offlineSnapshot.js — the member's last-seen pages for the phone app's offline cold start.
//
// uct-ios bridge v11 'offline-snapshot' (lane R3; uct-ios docs/offline-and-orientation.md). Robinhood opens with no
// network and shows the last numbers it had, marked as old. The site has no caching service worker by charter, so the
// app cannot open the real site offline; instead, while online, the page hands the app small DISPLAY-ONLY pages and the
// app's bundled shell draws them read-only ("Offline. Showing data from 9:41 AM.") until the live site loads.
//
// Three pages, built from data this session already has (no new request, no new polling site):
//   today      the Wire's lead (SWR '/api/rundown') + the member's first list with prices
//   watchlist  the member's lists (SWR USER_LISTS_URL), up to 5 lists x 25 rows, with prices
//   chart      the last phone chart: symbol, timeframe, price, up to 300 candles (registerOfflineChart)
// Prices are the live price store's last values. The shape (and its caps) is the shell's
// (uct-ios shell/src/lib/offline-snapshot.js): the facade re-checks every field before anything reaches native.
//
// ⛔ Privacy: only for a signed-in member (OfflineSnapshotWriter mounts in the member Layout and sets the account);
// display words and numbers only, never a token, email, note or journal text; forgetOfflineMember() at sign-out and
// account deletion wipes the app's copy (native also wipes when the session cookie goes, and refuses a save without
// one). A no-op in a browser, the desktop app and a phone app older than v11.
import { hasNativeCapability, saveOfflinePage, clearOfflinePages } from './nativeBridge'
import { USER_LISTS_URL, userListRows } from '../hooks/useUserTickerSet'
import { wireLead } from '../pages/today/wireLead'

/** At most one save per page this often (plus one when the app leaves the screen, if the page changed). */
export const SAVE_EVERY_MS = 60_000
export const MAX_LISTS = 5
export const MAX_LIST_ROWS = 25
export const TODAY_ROWS = 8
export const MAX_CHART_BARS = 300

let account = null
const lastSaved = new Map() // kind -> { at, json }
let chartSource = null
let lastChart = null

/** The signed-in member (their id), or null. A different member forgets everything kept for the last one. */
export function setOfflineMember(id) {
  const next = id == null || id === '' ? null : String(id)
  if (next === account) return
  account = next
  lastSaved.clear()
  lastChart = null
}

/** Sign-out and account deletion: stop saving and wipe the app's copy. */
export function forgetOfflineMember() {
  account = null
  lastSaved.clear()
  chartSource = null
  lastChart = null
  clearOfflinePages()
}

const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
export function fmtPrice(v) {
  if (v == null) return ''
  return v >= 1000 ? v.toLocaleString('en-US', { maximumFractionDigits: 0 }) : v.toFixed(v < 1 ? 4 : 2)
}

function quoteRow(sym, prices, name) {
  const q = prices && typeof prices === 'object' ? prices[sym] : null
  const row = { label: sym }
  if (name) row.name = String(name).slice(0, 60)
  const px = num(q?.price)
  if (px != null && px > 0) row.value = fmtPrice(px)
  const chg = num(q?.change_pct)
  if (chg != null) row.change = chg
  return row
}

function listSymbols(wl) {
  const items = Array.isArray(wl?.items) ? wl.items : []
  return [...new Set(items.map((it) => String(it?.sym || it?.ticker || '').toUpperCase()).filter(Boolean))]
}

/** The member's own lists that hold tickers (newest-edited first, as the server sends them). */
function memberLists(lists) {
  return userListRows(lists).filter((wl) => wl && typeof wl === 'object' && listSymbols(wl).length > 0)
}

/** Today: the Wire's lead and the member's first list with prices. null when there is nothing to show. */
export function buildTodayPage({ rundownHtml, lists, prices, now = Date.now() }) {
  const sections = []
  const lead = wireLead(rundownHtml)
  if (lead) sections.push({ title: 'Morning Wire', text: lead })
  const first = memberLists(lists)[0]
  if (first) {
    sections.push({ title: String(first.name || 'Watchlist'), rows: listSymbols(first).slice(0, TODAY_ROWS).map((s) => quoteRow(s, prices)) })
  }
  return sections.length ? { kind: 'today', savedAt: now, title: 'Today', sections } : null
}

/** Watchlist: the member's lists with prices. */
export function buildWatchlistPage({ lists, prices, now = Date.now() }) {
  const sections = memberLists(lists).slice(0, MAX_LISTS).map((wl) => ({
    title: String(wl.name || 'Watchlist'),
    rows: listSymbols(wl).slice(0, MAX_LIST_ROWS).map((s) => quoteRow(s, prices)),
  }))
  return sections.length ? { kind: 'watchlist', savedAt: now, title: 'Watchlists', sections } : null
}

function barTime(t) {
  if (typeof t === 'number' && Number.isFinite(t)) return t < 1e11 ? t * 1000 : t
  if (typeof t === 'string') { const ms = Date.parse(t); return Number.isFinite(ms) ? ms : null }
  return null
}

/** The chart's candles ({ t, o, h, l, c }) as [ms, o, h, l, c], newest MAX_CHART_BARS. */
export function barRows(bars) {
  if (!Array.isArray(bars)) return []
  const out = []
  for (const b of bars.slice(-MAX_CHART_BARS)) {
    const t = barTime(b?.t)
    const o = num(b?.o); const h = num(b?.h); const l = num(b?.l); const c = num(b?.c)
    if (t == null || [o, h, l, c].some((x) => x == null || !(x > 0))) continue
    out.push([t, o, h, l, c])
  }
  return out
}

/** Chart: the last phone chart's symbol, price and candles. null without at least two candles. */
export function buildChartPage({ symbol, tf, bars, prices, now = Date.now() }) {
  const sym = typeof symbol === 'string' ? symbol.trim().toUpperCase() : ''
  const rows = barRows(bars)
  if (!sym || rows.length < 2) return null
  return {
    kind: 'chart', savedAt: now, title: sym, sections: [{ title: '', rows: [quoteRow(sym, prices)] }],
    chart: { symbol: sym, tf: typeof tf === 'string' ? tf : String(tf ?? ''), bars: rows },
  }
}

/**
 * The phone chart registers what it shows: `getter()` -> { symbol, tf, bars }. The returned unregister keeps a last copy
 * (leaving the chart for Today still leaves the chart in the snapshot). A no-op without the capability.
 */
export function registerOfflineChart(getter) {
  if (typeof getter !== 'function' || !hasNativeCapability('offline-snapshot')) return () => {}
  chartSource = getter
  return () => {
    if (chartSource !== getter) return
    try { const c = getter(); if (c && Array.isArray(c.bars) && c.bars.length > 1) lastChart = c } catch { /* keep the older copy */ }
    chartSource = null
  }
}

function currentChart() {
  if (chartSource) {
    try {
      const c = chartSource()
      if (c && Array.isArray(c.bars) && c.bars.length > 1) lastChart = c
    } catch { /* the chart is going away */ }
  }
  return lastChart
}

/**
 * Build every page from what the session holds and hand the changed ones to the app. `cache` = SWR's cache (a Map-like
 * with get(key) -> { data }); `prices` = the live price store's snapshot. `force` (the app is leaving the screen) skips
 * the once-a-minute wait. Resolves with the kinds it saved.
 */
export async function saveOfflineSnapshots({ cache, prices, now = Date.now(), force = false }) {
  if (account == null || !hasNativeCapability('offline-snapshot')) return []
  const data = (k) => { try { return cache?.get?.(k)?.data } catch { return undefined } }
  const lists = data(USER_LISTS_URL)
  const chart = currentChart()
  const pages = [
    buildTodayPage({ rundownHtml: data('/api/rundown')?.html, lists, prices, now }),
    buildWatchlistPage({ lists, prices, now }),
    chart ? buildChartPage({ ...chart, prices, now }) : null,
  ].filter(Boolean)
  const who = account
  const saved = []
  for (const page of pages) {
    const json = JSON.stringify({ ...page, savedAt: 0 })
    const last = lastSaved.get(page.kind)
    if (last && last.json === json) continue // nothing new to keep
    if (last && !force && now - last.at < SAVE_EVERY_MS) continue
    lastSaved.set(page.kind, { at: now, json })
    const r = await saveOfflinePage({ account: who, page })
    if (account !== who) break // signed out (or another member) meanwhile: stop
    if (r?.saved) saved.push(page.kind)
    else lastSaved.delete(page.kind) // try again next time
  }
  return saved
}

/** Test-only reset. */
export function __resetOfflineSnapshotForTest() {
  account = null
  lastSaved.clear()
  chartSource = null
  lastChart = null
}
