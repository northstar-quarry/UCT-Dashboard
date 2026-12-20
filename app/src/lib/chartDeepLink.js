// ─── ONE PLACE THAT KNOWS HOW TO POINT THE CHARTS PAGE AT SOMETHING ─────────
//
// The reverse direction of the capture flow. Captures have always travelled
// charts → journal; nothing went back, so an embed was a dead end: you could
// read March's AMD 15m in a note but not open it on the real charts page to
// keep working.
//
// The link a surface BUILDS and the params ChartsWorkspace READS are the same
// fact, spelled once here — the screenShareLink.js / noteShareLink.js idiom.
// A hand-typed `?sym=` on one side and a hand-typed `p.get('symbol')` on the
// other agree the day they are written and silently stop agreeing later.
//
// ⛔ Deliberately NOT a new state channel: the workspace applies these through
// the authorities it already has (setGroupSym for the ticker, applyTfToCharts
// for the timeframe) and then STRIPS the params, so the URL is a one-shot
// instruction rather than a second source of truth competing with the saved
// workspace.

export const CHARTS_PATH = '/charts'

/** Param names — read by ChartsWorkspace, written by every "open on charts"
 *  surface. Values: sym = ticker, tf = bars-API timeframe code. */
export const CHART_LINK_PARAMS = { sym: 'sym', tf: 'tf' }

/** ⭐ X1 / D3 (owner, 2026-12-20): `alert=<id>` — the chart opens with that price alert's line
 *  highlighted and the alert editable (`alertSpotlight.js`, `AlertSpotlightCard.jsx`). Every
 *  price-alert notification links here (server: `api/services/view_urls.py`, the same names;
 *  `tests/test_view_urls.py` fails when the two disagree). Kept OUT of `CHART_LINK_PARAMS`, which
 *  names the symbol/timeframe params only (symbolLinkChannels.test.js derives its watch list from it). */
export const CHART_ALERT_PARAM = 'alert'

/** The continuity contract (§3.5) and the native quick actions spell the ticker `symbol=`. The chart
 *  READS it as well as `sym=` (and strips both); every link built here keeps writing `sym=`. */
export const CHART_SYMBOL_ALIAS = 'symbol'

/** X7 (2026-12-20): `sheet=<tracingId>` — the chart opens on that tracing sheet (drawingsStore `setActiveTracing`,
 *  the same switch the Tracings panel makes). An id this device does not hold is ignored. */
export const CHART_SHEET_PARAM = 'sheet'

/** In-app path that opens the charts workspace on a symbol/timeframe (and, X1, on one alert). */
export function chartsLinkPath({ symbol, tf, alert, sheet } = {}) {
  const p = new URLSearchParams()
  const s = String(symbol || '').trim().toUpperCase()
  if (s) p.set(CHART_LINK_PARAMS.sym, s)
  const t = String(tf ?? '').trim()
  if (t) p.set(CHART_LINK_PARAMS.tf, t)
  const a = String(alert ?? '').trim()
  if (a) p.set(CHART_ALERT_PARAM, a)
  const sh = String(sheet ?? '').trim()
  if (sh) p.set(CHART_SHEET_PARAM, sh)
  const q = p.toString()
  return q ? `${CHARTS_PATH}?${q}` : CHARTS_PATH
}

/** The absolute URL (for copy-to-clipboard). */
export function chartsLinkUrl(args) {
  const origin = typeof window !== 'undefined' && window.location ? window.location.origin : ''
  return `${origin}${chartsLinkPath(args)}`
}

/** Read the instruction out of a query string. Returns null when there is
 *  nothing to apply, so the caller can skip the whole path. */
export function readChartsLink(search) {
  const p = new URLSearchParams(String(search || ''))
  const symbol = (p.get(CHART_LINK_PARAMS.sym) || p.get(CHART_SYMBOL_ALIAS) || '').trim().toUpperCase()
  const tf = (p.get(CHART_LINK_PARAMS.tf) || '').trim()
  const alert = (p.get(CHART_ALERT_PARAM) || '').trim()
  const sheet = (p.get(CHART_SHEET_PARAM) || '').trim()
  if (!symbol && !tf && !alert && !sheet) return null
  const out = { symbol: symbol || null, tf: tf || null }
  // only when present, so every caller that compares the {symbol, tf} shape is unchanged
  if (alert && /^[A-Za-z0-9_-]{1,64}$/.test(alert)) out.alert = alert
  if (sheet && /^[A-Za-z0-9_.:-]{1,80}$/.test(sheet)) out.sheet = sheet
  return out
}

/** ⭐ A1.3 (D6, C3) — the share link's chart state (`?state=<encoded>`, minted by
 *  StockChart's Share). */
export const SHARE_STATE_PARAM = 'state'

let _shareClaimed = false
/** ⭐ ONE-SHOT, ONE CHART. Returns the encoded share state to the FIRST caller per page load
 *  and strips the param from the URL (keeping `history.state`, so the router's key and index
 *  survive). Every later caller — every other chart on the page, and every reload, since the
 *  param is gone — gets null. Before A1 the param was never stripped and every StockChart on
 *  the page applied it, again on every reload. */
export function claimShareState() {
  if (_shareClaimed) return null
  let encoded = null
  try {
    const p = new URLSearchParams(window.location.search)
    encoded = p.get(SHARE_STATE_PARAM)
    if (!encoded) return null
    _shareClaimed = true
    p.delete(SHARE_STATE_PARAM)
    const q = p.toString()
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${q ? `?${q}` : ''}${window.location.hash || ''}`)
  } catch { /* no window / history: nothing to claim or strip */ }
  return encoded
}
/** Test-only. */
export function _resetShareClaimForTests() { _shareClaimed = false }

/** The same query string with the instruction REMOVED — so applying it once
 *  doesn't survive a refresh and fight the user's own later changes. */
export function stripChartsLink(search) {
  const p = new URLSearchParams(String(search || ''))
  for (const k of [...Object.values(CHART_LINK_PARAMS), CHART_SYMBOL_ALIAS, CHART_ALERT_PARAM, CHART_SHEET_PARAM]) p.delete(k)
  const q = p.toString()
  return q ? `?${q}` : ''
}
