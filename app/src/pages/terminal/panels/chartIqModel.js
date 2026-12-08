// CIQ's pure half (2026-11-28): Chart IQ's read of one daily chart, in words and lists. No React.
//
// GET /api/chart-iq/{SYM} (api/routers/chart_iq.py; the engine is api/services/chart_iq): the drawn objects
// (`clean`: levels, zones, trendlines, bases, double bottoms), the thesis, the read box (`card`), the context
// line, key candles, cycle stages, buy days at support, unfilled gaps, what is setting up (`watches`) and the
// market line. The chart's own Chart IQ toggle draws the same answer over StockChart; this panel lists it.
//
// Gates, read per call on the server: CHART_IQ_ENABLED (unset: 404 for everyone) and CHART_IQ_MEMBERS_ENABLED
// (paid members too; without it only admins). The sign-in payload carries the same answer (`chartIqEnabled`,
// api/routers/auth.py::_chart_iq_flag), so the panel says "switched off" without asking the route at all.
// 402: not a paid plan. 404 once allowed: the engine could not read this chart (too little daily history, no
// recent trading). 503: the engine is busy (2 reads at once, 25 s each); ask again.
//
// ⛔ EDUCATION ONLY: automated pattern recognition, not advice. The panel says so, as the chart does.
// ⛔ A level the engine did not give a price is left out, never drawn at 0.

export const CIQ_CODE = 'CIQ'
export const CIQ_WHAT = 'Chart IQ'
export const CIQ_SOURCE = "UCT Chart IQ (pattern recognition over UCT's stored daily bars)"
export const ciqUrl = (sym) => {
  const s = String(sym || '').trim().toUpperCase()
  // The route's default is now v6 (a different payload); this panel reads the v4 shape, so it names v4 until it is ported.
  return s ? `/api/chart-iq/${encodeURIComponent(s)}?engine=v4` : null
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const fin = (v) => typeof v === 'number' && Number.isFinite(v)
const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null)
const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)

/** '$123.45'. */
export const priceText = (v) => (fin(v) ? `$${v.toFixed(2)}` : null)

/** Plain words for a failed read. */
export function ciqFailure(err) {
  const status = err?.status
  if (status === 401) return { state: 'signed_out', kind: 'error', retry: true, title: 'You are signed out, so Chart IQ cannot read this chart. Sign in again.' }
  if (status === 402 || status === 403) return { state: 'plan', kind: 'locked', retry: false, title: 'Chart IQ needs a paid plan.' }
  if (status === 404) {
    return { state: 'no_read', kind: 'empty', retry: false, title: 'Chart IQ has no read for this symbol.',
      hint: 'It reads about six months of daily bars or more, and only a symbol still trading. A fund or a stock with a short or stale history has none.' }
  }
  if (status === 503) return { state: 'busy', kind: 'error', retry: true, title: 'Chart IQ is still reading this chart.', hint: 'A first read can take up to 25 seconds. Retry in a moment.' }
  if (err?.timedOut) return { state: 'timeout', kind: 'error', retry: true, title: 'Chart IQ did not answer within 30 seconds.' }
  return { state: 'error', kind: 'error', retry: true, title: 'Chart IQ could not read this chart just now.' }
}

const resistance = (o) => o.role === 'Resistance' || /Resistance|Swing high/i.test(o.ptype || '')

/** The engine's price levels, highest first: [{ key, what, side, price, priceText, note }]. Trendlines are counted
 *  apart (a sloped line has no one price): `{ levels, trendlines }`. */
export function ciqLevels(clean) {
  const levels = []
  let trendlines = 0
  const add = (what, side, price, note = null, top = null) => {
    if (!fin(price)) return
    levels.push({ key: `${what} ${price} ${levels.length}`, what, side, price, priceText: top != null && fin(top) ? `${priceText(price)} to ${priceText(top)}` : priceText(price), note })
  }
  for (const o of Array.isArray(clean) ? clean : []) {
    if (!isObj(o)) continue
    if (o.kind === 'trendline') { trendlines += 1; continue }
    const name = str(o.ptype)
    if (o.kind === 'hline') add(name || (resistance(o) ? 'Resistance' : 'Support'), resistance(o) ? 'Resistance' : 'Support', o.price)
    else if (o.kind === 'zone' && fin(o.bot)) add(`${name || (resistance(o) ? 'Resistance' : 'Support')} zone`, resistance(o) ? 'Resistance' : 'Support', o.bot, null, o.top)
    else if (o.kind === 'base') {
      const buy = fin(o.buy_point) ? o.buy_point : o.line
      add(`${name || 'Base'}: buy point`, 'Buy point', buy, isDay(o.start) ? `Base from ${o.start}${isDay(o.end) ? ` to ${o.end}` : ''}` : null)
      if (fin(o.low)) add(`${name || 'Base'}: low`, 'Support', o.low)
    } else if (o.kind === 'double_bottom') add(`${name || 'Double bottom'}: pivot`, 'Buy point', o.pivot)
  }
  levels.sort((a, b) => b.price - a.price)
  return { levels, trendlines }
}

/** What is setting up: [{ kind, text, trigger, stop, risk, atr }] (prices as given; nothing invented). */
export function ciqWatches(watches) {
  return (Array.isArray(watches) ? watches : []).filter(isObj).map((w, i) => ({
    key: `${w.kind || 'watch'} ${i}`,
    kind: str(w.kind) || 'Setup',
    text: str(w.text),
    trigger: fin(w.trigger) ? priceText(w.trigger) : str(w.trigger),
    stop: fin(w.stop) ? priceText(w.stop) : str(w.stop),
    risk: fin(w.risk_pct) ? `${w.risk_pct}% risk` : null,
    atr: fin(w.dist_atr) ? `${w.dist_atr} ATR away` : null,
  }))
}

/** The newest events: key candles, cycle stages (the ones the chart shows), buy days and unfilled gaps, newest first. */
export function ciqEvents(body, { limit = 8 } = {}) {
  const out = []
  for (const c of Array.isArray(body.candles) ? body.candles : []) {
    if (isObj(c) && isDay(c.d) && str(c.name)) out.push({ d: c.d, what: 'Key candle', name: c.name, note: str(c.why), bear: !!c.bear })
  }
  for (const c of Array.isArray(body.cycle) ? body.cycle : []) {
    if (isObj(c) && isDay(c.d) && str(c.stage) && c.shown !== false) out.push({ d: c.d, what: 'Cycle', name: c.stage, note: str(c.why), bear: !!c.bear })
  }
  for (const b of Array.isArray(body.buydays) ? body.buydays : []) {
    if (!isObj(b) || !isDay(b.d) || !str(b.name)) continue
    const held = b.held === true ? 'its low has held' : isDay(b.failed_on) ? `closed below its low on ${b.failed_on}` : null
    out.push({ d: b.d, what: b.best ? 'Best buy day' : 'Buy day', name: b.name, note: [priceText(b.price) && `close ${priceText(b.price)}`, held].filter(Boolean).join(', ') || null, bear: false })
  }
  for (const g of Array.isArray(body.gaps) ? body.gaps : []) {
    if (!isObj(g) || !isDay(g.d) || !fin(g.top) || !fin(g.bot)) continue
    const state = g.state === 'support' ? 'tested and held as support' : g.state === 'resistance' ? 'tested and held as resistance' : 'not tested yet'
    out.push({ d: g.d, what: 'Unfilled gap', name: `${g.up ? 'Gap up' : 'Gap down'} ${priceText(g.bot)} to ${priceText(g.top)}`, note: state, bear: !g.up })
  }
  out.sort((a, b) => b.d.localeCompare(a.d))
  return { events: out.slice(0, limit), more: Math.max(0, out.length - limit) }
}

/** The answer -> what the panel draws. `bad_shape` for an answer that is not the route's. */
export function ciqRead(body) {
  if (!isObj(body) || !isDay(body.asof)) return { state: 'bad_shape' }
  const { levels, trendlines } = ciqLevels(body.clean)
  const card = (Array.isArray(body.card) ? body.card : []).filter((p) => Array.isArray(p) && str(String(p[0] ?? '')) && p[1] != null)
    .map(([k, v]) => ({ k: String(k), v: String(v) }))
  return {
    state: 'ok',
    ticker: str(body.ticker),
    asof: body.asof,
    thesis: str(body.thesis),
    context: str(body.context),
    market: str(body.market),
    watches: ciqWatches(body.watches),
    levels,
    trendlines,
    card,
    ...ciqEvents(body),
    version: str(body.version),
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** '2026-10-30' -> 'Oct 30 close' (every read is built from a finished session). */
export function closeWords(asof) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(asof || '')
  return m ? `${MONTHS[+m[2] - 1]} ${+m[3]}, ${m[1]} close` : ''
}
