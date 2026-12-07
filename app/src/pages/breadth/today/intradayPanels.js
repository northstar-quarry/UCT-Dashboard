/**
 * ⭐ The Today tab's intraday panels (owner 2026-12-01: "Today should be an intraday section where it
 * shows all the live intraday ticks"). Six panels in a 3 × 2 grid by default, each drawing one breadth
 * metric (or a paired two-line metric) across the whole session, 9:30 → 4:00 ET, with the prior
 * session's close as a dotted line. Members swap any panel's metric, add and remove panels; the
 * choice is stored on this device under PANELS_STORAGE_KEY.
 *
 * Framework-free: the catalog, the persistence sanitizer, the session axis, the y-scale, the day
 * range / prior close / change readout, and the tag placement are all pure so they are testable
 * without rendering (`intradayPanels.test.js`).
 */
import { formatNumber } from '../../../lib/presentation/presentationPrimitives'
import { etMinutes } from './sessionGeometry'
import { SERIES } from '../signature/sigFormat'
import { CHART_SWATCHES } from '../../../components/chart/chartSwatches'
import { MONITOR_UNIVERSES, DEFAULT_UNIVERSE } from '../monitorUniverses'

export const PANELS_STORAGE_KEY = 'uct.breadth.today.panels.v4'
/** Earlier formats, migrated once on load and then removed: v3 (no universe), v2 (a list of ids). */
export const LEGACY_PANELS_KEY_V3 = 'uct.breadth.today.panels.v3'
export const LEGACY_PANELS_KEY = 'uct.breadth.today.panels.v2'
export const MAX_PANELS = 8

export const SESSION_OPEN_MIN = 9 * 60 + 30
export const SESSION_CLOSE_MIN = 16 * 60
export const SESSION_SECONDS = (SESSION_CLOSE_MIN - SESSION_OPEN_MIN) * 60

/** The session-path route thins each metric to this many points — one a minute for a full session. */
export const PANEL_POINT_LIMIT = 400

/**
 * Every metric a panel can draw — the session-path route's PANEL_METRICS
 * (api/services/breadth_intraday.py), each a LIVE reading of the stored minute sample (the carried
 * daily-only fields would draw flat lines and are not offered).
 *
 *   `group`      the section it is listed under in the metric menu (GROUPS order)
 *   `series`     one line, or a paired two-line panel (`tone` 'up' / 'down' = the theme's colors)
 *   `kind`       number format: 'pct' (one decimal, %), 'score' (one decimal), 'count' (whole,
 *                grouped), 'net' (whole, signed), 'osc' (one decimal, signed), 'ratio' (two
 *                decimals), 'price' (two decimals)
 *   `zero`       draws a dashed zero line
 *   `uctOnly`    the US / NYSE / Nasdaq live rows do not publish it (breadth_live_universes
 *                ._published_metrics / _NEVER_PUBLISH)
 *   `market`     a market-wide reading (SPY / QQQ): the same on every universe, read from UCT
 *   `note`       a short caveat shown in the menu
 */
export const GROUPS = ['Participation', 'Momentum', 'Highs & lows', 'Trend', 'Volume', 'Price']

const one = (id, label, kind, group, extra = {}) => ({ id, label, kind, group, series: [{ key: id, label }], ...extra })
const pair = (id, label, kind, group, up, down, extra = {}) => ({
  id, label, kind, group,
  series: [{ key: up[0], label: up[1], tone: 'up' }, { key: down[0], label: down[1], tone: 'down' }],
  ...extra,
})

export const PANEL_CATALOG = [
  // Participation
  one('pct_above_5sma', '% above 5-day', 'pct', 'Participation'),
  one('pct_above_10sma', '% above 10-day', 'pct', 'Participation'),
  one('pct_above_20sma', '% above 20-day', 'pct', 'Participation'),
  one('pct_above_20ema', '% above 20-day EMA', 'pct', 'Participation', { uctOnly: true }),
  one('pct_above_40sma', '% above 40-day', 'pct', 'Participation'),
  one('pct_above_50sma', '% above 50-day', 'pct', 'Participation'),
  one('pct_above_100sma', '% above 100-day', 'pct', 'Participation'),
  one('pct_above_150sma', '% above 150-day', 'pct', 'Participation'),
  one('pct_above_200sma', '% above 200-day', 'pct', 'Participation'),
  one('breadth_score', 'Health', 'score', 'Participation', { uctOnly: true }),
  // (owner 2026-12-02) one card for advancers and decliners: it draws the net (what "Net advancers" drew — the
  // stored adv_decline IS advancing − declining) with both counts beside it; "Both lines" splits them.
  pair('adv_dec', 'Advancers vs decliners', 'count', 'Participation', ['advancing', 'Advancers'], ['declining', 'Decliners']),
  pair('from_open', 'Up vs down from the open', 'count', 'Participation',
    ['up_from_open', 'Up from open'], ['down_from_open', 'Down from open'], { uctOnly: true }),
  // Momentum
  pair('up_down_4pct', '4% up vs 4% down', 'count', 'Momentum', ['up_4pct_today', 'Up 4%'], ['down_4pct_today', 'Down 4%']),
  pair('up_down_20pct_5d', '20% up vs down in 5 days', 'count', 'Momentum',
    ['up_20pct_5d', 'Up 20%'], ['down_20pct_5d', 'Down 20%']),
  one('mcclellan_osc', 'McClellan oscillator', 'osc', 'Momentum', { zero: true, uctOnly: true }),
  // Highs & lows
  pair('highs_lows', 'New 52w highs vs lows', 'count', 'Highs & lows', ['new_52w_highs', 'New highs'], ['new_52w_lows', 'New lows']),
  pair('highs_lows_20d', 'New 20-day highs vs lows', 'count', 'Highs & lows',
    ['new_20d_highs', '20-day highs'], ['new_20d_lows', '20-day lows']),
  one('near_52w_high', 'Near a 52w high', 'count', 'Highs & lows'),
  one('new_ath', 'New all-time highs', 'count', 'Highs & lows', { uctOnly: true }),
  pair('stages', 'Stage 2 vs stage 4', 'count', 'Trend', ['stage2_count', 'Stage 2'], ['stage4_count', 'Stage 4']),
  // Volume
  pair('on_volume', 'Up vs down on volume', 'count', 'Volume',
    ['up_on_volume', 'Up on volume'], ['down_on_volume', 'Down on volume'], { uctOnly: true }),
  one('up_vol_ratio', 'Up-volume ratio', 'ratio', 'Volume', { uctOnly: true, note: 'Partial session: builds through the day' }),
  // Price
  one('spy_close', 'SPY', 'price', 'Price', { market: true }),
  one('qqq_close', 'QQQ', 'price', 'Price', { market: true }),
]
export const PANEL_BY_ID = Object.fromEntries(PANEL_CATALOG.map(p => [p.id, p]))

/**
 * Custom breadth metrics (owner 2026-12-04): a member's own, built in plain English (useCustomMetrics.js,
 * api/services/breadth_custom.py). Ids are `custom:<12 hex>`; their defs join PANEL_BY_ID once the member's list
 * has loaded, and a stored panel keeps its custom id meanwhile (a placeholder def draws it until then).
 */
export const CUSTOM_GROUP = 'Custom'
export const CUSTOM_ID_RE = /^custom:[0-9a-f]{12}$/
export const isCustomId = id => typeof id === 'string' && CUSTOM_ID_RE.test(id)
// (owner 2026-12-06) a median / mean reads with 2 signed decimals ('avg'), a ratio with 2 decimals
const CUSTOM_KIND = { count: 'count', pct: 'pct', net: 'net', ratio: 'ratio', median: 'avg', mean: 'avg' }
// (owner 2026-12-05) `better: 'lower'` (fewer stocks at their low is good news) turns the line's colors and its ▲▼ the
// other way; `lateStart`: a line measured against the day's own high / low starts at 9:35 (the server drops the first
// minutes, when every stock's range is a few cents wide), so its change reads "since 9:35".
// (owner 2026-12-06) a metric counts its OWN universe (set when it is built): the card reads it from the metric, never
// from the card's universe chip, and `startMin` says when its line starts (9:35 day range, 9:45 a 15-minute range…).
export const customDefOf = m => ({
  id: m.key, label: m.name, kind: CUSTOM_KIND[m.measure] ?? 'count', group: CUSTOM_GROUP,
  series: [{ key: m.key, label: m.name, ...(m.better === 'lower' ? { better: 'lower' } : {}) }],
  custom: true, about: m.readback, universe: m.universe || 'uct', ...(m.by ? { by: m.by } : {}),
  // the chip's words: the member's list / scan by name, else the universe
  universeLabel: m.within?.name || universeShort(m.universe || 'uct'),
  ...(m.measure === 'net' ? { zero: true } : {}),
  ...(m.late_start ? { lateStart: true, startMin: Number(m.start_min) || 5 } : {}),
})
/** "9:35" for a line that starts 5 minutes after the open. */
export const startClock = (min = 5) => {
  const t = 9 * 60 + 30 + min
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`
}
let customIds = []
/** The member's custom metrics, as panel defs (replaces the previous set). */
export function setCustomDefs(metrics) {
  for (const id of customIds) delete PANEL_BY_ID[id]
  customIds = []
  for (const m of metrics ?? []) {
    if (!m || !isCustomId(m.key)) continue
    PANEL_BY_ID[m.key] = customDefOf(m)
    customIds.push(m.key)
  }
}
export const customCatalog = () => customIds.map(id => PANEL_BY_ID[id]).filter(Boolean)
const customPlaceholder = id => ({
  id, label: 'Custom metric', kind: 'count', group: CUSTOM_GROUP, series: [{ key: id, label: 'Custom metric' }],
  custom: true, pending: true,
})
/** The def a panel id draws: a catalog metric, a loaded custom one, or a custom one still loading. */
export const panelDef = id => PANEL_BY_ID[id] ?? (isCustomId(id) ? customPlaceholder(id) : undefined)

/** Owner 2026-12-01: two on top, two in the middle, two on the bottom. */
export const DEFAULT_PANELS = Object.freeze([
  'pct_above_50sma', 'pct_above_20ema',
  'adv_dec', 'breadth_score',
  'up_down_4pct', 'highs_lows',
])

// ── per-panel settings (v3, owner 2026-12-01: "customize the colors … adjust labels") ─────────────

/**
 * The default line colors: the app theme's chart averages (set on the Today root by todayLook.js as
 * --today-line-1…4), each falling back to a Signature data color when the theme has no chart twin.
 */
export const THEME_LINES = Object.freeze([0, 1, 2, 3].map(i => `var(--today-line-${i + 1}, ${SERIES[i]})`))

/** The chart color pickers' 16 presets (components/chart/chartSwatches.js), still accepted as stored colors. */
export const SWATCHES = CHART_SWATCHES

/**
 * A line color a member may store (owner 2026-12-01: "our full UCT color palette", the chart section's ColorPanel with
 * its 72-cell palette, saved colors and custom picker): any #rrggbb or #rrggbbaa, or a preset / theme line. Anything
 * else (a url(), an expression) is dropped and the line keeps its default.
 */
export const isLineColor = c => typeof c === 'string'
  && (/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(c) || SWATCHES.includes(c) || THEME_LINES.includes(c))

/** What each panel draws, unless the member turned it off (or on). */
// Calm cards (owner 2026-12-01, direction A): no y-axis labels and no value tag by default — the big
// header value replaces the tag. Only the DEFAULTS flipped: a member's stored explicit choice is kept
// (sanitizePanel stores only what differs from the default, so an explicit `true` stored before this
// change would have been dropped as default; nobody could have stored one).
export const DEFAULT_OPTS = Object.freeze({
  // (owner 2026-12-01) the y-axis is ON: the prior-close line was the only scale reference; `both` OFF: a paired card
  // draws its NET line against the prior net (one line like every other card), both raw lines on request
  smooth: true, area: true, prior: true, tag: false, hilo: false, grid: true, yaxis: true, spy: false, both: false,
})
export const OPT_LABELS = Object.freeze({
  // (owner 2026-12-02) no "Value tag": the current value is the axis chip on every card (`tag` stays a stored no-op)
  smooth: 'Smooth line', area: 'Area fill', prior: 'Prior close line',
  hilo: 'Day high / low marks', grid: 'Gridlines', yaxis: 'Y-axis labels', spy: 'SPY beneath', both: 'Both lines, not the net',
})

/** The derived series key of a paired card's net line. */
export const NET_KEY = '__net'

/**
 * A card's own up / down colors (owner 2026-12-02: "change the up and down color for each of these charts"), stored
 * in `colors` beside the per-line ones. The card sets them as its --br-up / --br-down, so its line split, fills,
 * change pill, cursor dots and a pair's up / down lines all follow; unset = the app theme's.
 */
export const UP_KEY = '__up'
export const DOWN_KEY = '__down'
/** The CSS custom properties a card sets from its own up / down colors (none when it follows the theme). */
export const toneVars = p => ({
  ...(p?.colors?.[UP_KEY] ? { '--br-up': p.colors[UP_KEY] } : {}),
  ...(p?.colors?.[DOWN_KEY] ? { '--br-down': p.colors[DOWN_KEY] } : {}),
})

/**
 * A paired card's net path: up − down at each up sample, the down series read at or before that time (the two are
 * sampled together; a missing down sample carries the last one). Empty when either side has none.
 */
export function netPath(up, down) {
  if (!up?.length || !down?.length) return []
  const out = []
  let j = 0
  for (const [t, u] of up) {
    while (j + 1 < down.length && down[j + 1][0] <= t) j++
    if (down[j][0] > t) continue
    out.push([t, u - down[j][1]])
  }
  return out
}

export const TITLE_MAX = 40

// ── universes (owner 2026-12-01: "UCT, Nasdaq, NYSE, or US stocks") ─────────────────────────────

export const UNIVERSE_IDS = MONITOR_UNIVERSES.map(u => u.id)
/** (owner 2026-12-06) the stocks a custom metric counts (the builder's and the Lab's dropdown). */
// (owner 2026-12-06) a custom metric can also count an index's members
export const INDEX_UNIVERSES = [
  { id: 'sp500', label: 'S&P 500' }, { id: 'ndx', label: 'Nasdaq-100' }, { id: 'dow', label: 'Dow' },
  { id: 'r2k', label: 'Russell 2000' },
]
export const UNIVERSE_CHOICES = [...MONITOR_UNIVERSES, ...INDEX_UNIVERSES].map(u => ({ value: u.id, label: u.label }))
export const universeShort = id => [...MONITOR_UNIVERSES, ...INDEX_UNIVERSES].find(u => u.id === id)?.label ?? 'UCT'

/** Can `def` be drawn over universe `u`? Market-wide panels read UCT's feed on any universe. */
export const metricInUniverse = (def, u) => !!def && (u === DEFAULT_UNIVERSE || !def.uctOnly || !!def.market || !!def.custom)

/** The universe whose feed a panel reads: its own, except a market-wide panel (always UCT) and a custom metric (its
 *  line joins UCT's session path whatever universe it counts; owner 2026-12-06). */
export const feedUniverse = p => {
  const def = panelDef(p?.id)
  return def?.market || def?.custom ? DEFAULT_UNIVERSE : (p?.universe ?? DEFAULT_UNIVERSE)
}

/**
 * A series' default color, in the app theme's own chart colors (owner 2026-12-01: on Slate the lines use
 * Slate's green and red):
 *   a paired panel's up / down line  → the theme's up / down
 *   any other line                   → by direction, like a stock's day: up (or flat) vs the prior close
 *                                      → the theme's up, below it → the theme's down
 *   no change known yet              → the theme's first line color
 */
export function defaultColor(s, i = 0, change = null) {
  if (s.tone === 'up') return 'var(--br-up)'
  if (s.tone === 'down') return 'var(--br-down)'
  if (Number.isFinite(change)) return (change < 0) !== (s.better === 'lower') ? 'var(--br-down)' : 'var(--br-up)'
  return THEME_LINES[i] ?? THEME_LINES[0]
}

/** Retired panel ids → the card that replaced them (saved lists and layouts move over on read). */
export const MERGED_PANELS = Object.freeze({ adv_decline: 'adv_dec' })   // "Net advancers" (owner 2026-12-02)

/** One stored panel, made safe: a known metric, colors that are plain hex (isLineColor), booleans only, a short title. */
export function sanitizePanel(raw) {
  const given = typeof raw === 'string' ? { id: raw } : raw
  const p = given && typeof given === 'object' && MERGED_PANELS[given.id] ? { ...given, id: MERGED_PANELS[given.id] } : given
  if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !panelDef(p.id)) return null
  const def = panelDef(p.id)
  const out = { id: p.id }
  // A universe only where it can be drawn; UCT (the default) is never written.
  if (typeof p.universe === 'string' && p.universe !== DEFAULT_UNIVERSE && UNIVERSE_IDS.includes(p.universe)
      && !def.market && !def.custom && metricInUniverse(def, p.universe)) out.universe = p.universe
  if (typeof p.title === 'string' && p.title.trim()) out.title = p.title.trim().slice(0, TITLE_MAX)
  if (p.colors && typeof p.colors === 'object') {
    const colors = {}
    for (const key of [...def.series.map(s => s.key), UP_KEY, DOWN_KEY]) {
      const c = p.colors[key]
      if (isLineColor(c)) colors[key] = c.toLowerCase().startsWith('#') ? c.toLowerCase() : c
    }
    if (Object.keys(colors).length) out.colors = colors
  }
  if (p.opts && typeof p.opts === 'object') {
    const opts = {}
    for (const k of Object.keys(DEFAULT_OPTS)) {
      if (typeof p.opts[k] === 'boolean' && p.opts[k] !== DEFAULT_OPTS[k]) opts[k] = p.opts[k]
    }
    if (Object.keys(opts).length) out.opts = opts
  }
  return out
}

export const defaultPanels = () => DEFAULT_PANELS.map(id => ({ id }))

/** A stored panel list, made safe: known panels only, at most MAX_PANELS, never empty. */
export function sanitizePanels(raw) {
  if (!Array.isArray(raw)) return defaultPanels()
  const list = raw.map(sanitizePanel).filter(Boolean).slice(0, MAX_PANELS)
  return list.length ? list : defaultPanels()
}

export const panelOpts = p => ({ ...DEFAULT_OPTS, ...(p?.opts ?? {}) })
export const panelColor = (p, s, i, change = null) => p?.colors?.[s.key] ?? defaultColor(s, i, change)
export const isCustomized = p => !!(p.title || p.colors || p.opts || (p.universe && p.universe !== DEFAULT_UNIVERSE))
export const isDefaultLayout = panels =>
  panels.length === DEFAULT_PANELS.length && panels.every((p, i) => p.id === DEFAULT_PANELS[i] && !isCustomized(p))

/** v4 first; a v3 list (no universe) or a v2 list of ids is migrated once and its key removed. */
export function loadPanels(storage = globalThis.localStorage) {
  try {
    const txt = storage?.getItem(PANELS_STORAGE_KEY)
    if (txt) return sanitizePanels(JSON.parse(txt))
    for (const legacyKey of [LEGACY_PANELS_KEY_V3, LEGACY_PANELS_KEY]) {
      const legacy = storage?.getItem(legacyKey)
      if (!legacy) continue
      const migrated = sanitizePanels(JSON.parse(legacy))
      storage.setItem(PANELS_STORAGE_KEY, JSON.stringify(migrated))
      storage.removeItem?.(LEGACY_PANELS_KEY_V3)
      storage.removeItem?.(LEGACY_PANELS_KEY)
      return migrated
    }
  } catch { /* private mode / garbage */ }
  return defaultPanels()
}

export function savePanels(panels, storage = globalThis.localStorage) {
  try { storage?.setItem(PANELS_STORAGE_KEY, JSON.stringify(sanitizePanels(panels))) } catch { /* private mode */ }
}

// ── the session axis ──────────────────────────────────────────────────────────────

/** Epoch seconds of 9:30 ET on a 'YYYY-MM-DD' session date (DST-correct, any viewer zone). */
export function sessionOpenEpoch(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? '')
  if (!m) return null
  // 14:30 UTC is 9:30 EST or 10:30 EDT; correct by whatever the ET clock reads.
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], 14, 30) / 1000
  return guess - (etMinutes(guess) - SESSION_OPEN_MIN) * 60
}

/**
 * The samples inside the session, oldest first: before-open dropped, after-close samples folded into
 * ONE closing point at 4:00 (so an evening view is not a flat tail past the axis).
 */
export function clipToSession(points, openEpoch) {
  if (!Array.isArray(points) || openEpoch == null) return []
  const close = openEpoch + SESSION_SECONDS
  const out = []
  let after = null
  for (const p of points) {
    const t = Number(p?.[0]), v = Number(p?.[1])
    if (!Number.isFinite(t) || !Number.isFinite(v) || p[1] == null) continue
    if (t < openEpoch) continue
    if (t <= close) out.push([t, v])
    else after = v
  }
  if (after != null) {
    if (out.length && out[out.length - 1][0] === close) out[out.length - 1] = [close, after]
    else out.push([close, after])
  }
  return out
}

/** Hour gridlines, 10:00 … 3:00 (the open and close are the plot's edges). */
export function hourTicks(openEpoch) {
  if (openEpoch == null) return []
  const out = []
  for (let min = 600; min < SESSION_CLOSE_MIN; min += 60) {
    const h = min / 60
    out.push({ t: openEpoch + (min - SESSION_OPEN_MIN) * 60, label: h > 12 ? `${h - 12}p` : h === 12 ? '12p' : `${h}a` })
  }
  return out
}

/** The card time axis (calm cards): 9:30 · 11:00 · 12:30 · 2:00 · 4:00, at their true positions. */
export const AXIS_MARKS = Object.freeze([[570, '9:30'], [660, '11:00'], [750, '12:30'], [840, '2:00'], [960, '4:00']])
export function axisTicks(openEpoch) {
  if (openEpoch == null) return []
  return AXIS_MARKS.map(([m, label]) => ({ t: openEpoch + (m - SESSION_OPEN_MIN) * 60, label }))
}

/** ET clock minute and whether it is a weekday, for a moment (ms). */
export function etClock(ms) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', weekday: 'short', hour12: false,
  }).formatToParts(new Date(ms))
  const get = t => parts.find(p => p.type === t)?.value
  const minutes = (+(get('hour') ?? 0) % 24) * 60 + +(get('minute') ?? 0)
  return { minutes, weekday: !['Sat', 'Sun'].includes(get('weekday')) }
}

/**
 * The header's session tile: share of 9:30 → 4:00 done while the market is open; "Opens 9:30" on a
 * weekday morning; otherwise "Closed" (a holiday reads closed all day: the feed says not open).
 */
export function sessionProgress(minutes, { open = false, weekday = true } = {}) {
  if (open) {
    const pct = Math.min(1, Math.max(0, (minutes - SESSION_OPEN_MIN) / (SESSION_CLOSE_MIN - SESSION_OPEN_MIN)))
    // (owner 2026-12-01) time left reads at a glance; a share of the session did not
    const left = Math.max(0, SESSION_CLOSE_MIN - minutes)
    const h = Math.floor(left / 60), m = left % 60
    return { state: 'live', pct, label: left <= 0 ? 'Closing' : `${h ? `${h}h ` : ''}${m}m to close` }
  }
  if (weekday && minutes < SESSION_OPEN_MIN) return { state: 'pre', pct: 0, label: 'Opens 9:30' }
  return { state: 'closed', pct: 1, label: 'Closed' }
}

/** The Health ring: the drawn arc of a 0–100 value on a circle of radius r. */
export function ringArc(value, r) {
  const c = 2 * Math.PI * r
  const v = Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0
  const dash = (v / 100) * c
  return { dash, gap: c - dash, c }
}

/**
 * A paired panel's net: the good side (the `up` series) minus the other, toned by which side leads.
 * Plain arithmetic, no words beyond "net".
 */
export function pairNet(kind, upNow, downNow) {
  if (!Number.isFinite(upNow) || !Number.isFinite(downNow)) return null
  const net = upNow - downNow
  return { net, tone: net > 0 ? 'gain' : net < 0 ? 'loss' : null, label: fmtChange(kind, net) || '0' }   // no "net" word (owner 2026-12-02): the sign and the card's "vs" say it
}

/** "10:42" in ET, for the shared cursor. */
export function clockLabel(epoch) {
  const mins = etMinutes(epoch)
  const h = Math.floor(mins / 60), m = mins % 60
  return `${h > 12 ? h - 12 : h}:${String(m).padStart(2, '0')}`
}

// ── values ────────────────────────────────────────────────────────────────────────

export function dayRange(points) {
  if (!points?.length) return null
  let lo = Infinity, hi = -Infinity, loT = null, hiT = null
  for (const [t, v] of points) {
    if (v < lo) { lo = v; loT = t }
    if (v > hi) { hi = v; hiT = t }
  }
  return { lo, hi, loT, hiT }
}

/**
 * The prior session's close for a metric: the newest STORED row dated before the session. A live row
 * (`_live`) is never a close; a session with no earlier stored row has none (null).
 */
export function priorCloseOf(rows, sessionDate, key) {
  if (!sessionDate || !Array.isArray(rows)) return null
  for (const r of rows) {
    if (!r || r._live || !(r.date < sessionDate)) continue
    const v = r[key]
    return v == null || !Number.isFinite(Number(v)) ? null : Number(v)
  }
  return null
}

/** One metric's readout: range, prior close, now and the change from the prior close (or the open). */
export function seriesStats(points, priorClose) {
  if (!points?.length) return null
  const range = dayRange(points)
  const now = points[points.length - 1][1]
  const base = priorClose ?? points[0][1]
  return { ...range, now, base, baseIsPrior: priorClose != null, change: now - base }
}

/** Round, readable gridline values covering [lo, hi]: about `count` of them. */
export function niceTicks(lo, hi, count = 4) {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return []
  if (hi === lo) { hi += 1; lo -= 1 }
  const raw = (hi - lo) / Math.max(1, count)
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map(f => f * mag).find(s => s >= raw) ?? 10 * mag
  const out = []
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(+v.toFixed(10))
  return out
}

/**
 * The y-domain: every value and the prior closes, padded. A zero-line panel pulls 0 in only when the
 * day comes near it (within one day-span) — a session spent far below zero would otherwise be drawn
 * as a flat line squashed against the bottom.
 */
export function yDomain(values, { zero = false, pad = 0.1 } = {}) {
  const vs = values.filter(Number.isFinite)
  if (zero && vs.length && zeroInView(vs)) vs.push(0)
  if (!vs.length) return { lo: 0, hi: 1 }
  let lo = Math.min(...vs), hi = Math.max(...vs)
  if (hi === lo) { const d = Math.abs(hi) * 0.05 || 1; hi += d; lo -= d }
  const p = (hi - lo) * pad
  return { lo: lo - p, hi: hi + p }
}

/** Is zero close enough to the values to share the panel? (0 inside the range, or within one span.) */
export function zeroInView(values) {
  const vs = values.filter(Number.isFinite)
  if (!vs.length) return false
  const lo = Math.min(...vs), hi = Math.max(...vs)
  if (lo <= 0 && hi >= 0) return true
  const span = Math.max(hi - lo, 1e-9)
  return Math.min(Math.abs(lo), Math.abs(hi)) <= span
}

/** Index of the sample at or just before `epoch`; null before the first or well past the last. */
export function indexAt(points, epoch) {
  if (!points?.length || epoch == null) return null
  if (epoch < points[0][0] - 30) return null
  const last = points[points.length - 1][0]
  if (epoch > last + 90) return null
  let lo = 0, hi = points.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (points[mid][0] <= epoch) lo = mid
    else hi = mid - 1
  }
  return lo
}

/**
 * Where the last-point value tag goes: right of the dot when it fits inside the chart (plot + the
 * right axis gutter), otherwise left of it.
 */
export function tagSide(x, tagW, chartW, gap = 6) {
  return x + gap + tagW <= chartW ? 'right' : 'left'
}

/**
 * Two (or more) value tags at the same height would sit on top of each other. Push them apart to at
 * least `minGap` px, kept inside [top, bottom], preserving their order. Input and output are center ys.
 */
export function spreadTags(ys, minGap, top, bottom) {
  const order = ys.map((y, i) => ({ y, i })).sort((a, b) => a.y - b.y)
  for (let k = 1; k < order.length; k++) {
    if (order[k].y - order[k - 1].y < minGap) order[k].y = order[k - 1].y + minGap
  }
  const overflow = order.length ? order[order.length - 1].y - bottom : 0
  if (overflow > 0) for (const o of order) o.y -= overflow
  for (let k = 0; k < order.length; k++) {
    const floor = k === 0 ? top : order[k - 1].y + minGap
    if (order[k].y < floor) order[k].y = floor
  }
  const out = new Array(ys.length)
  for (const o of order) out[o.i] = o.y
  return out
}

// ── number formats ────────────────────────────────────────────────────────────────

export function fmtPanel(kind, v) {
  if (v == null || !Number.isFinite(Number(v))) return '—'
  const n = Number(v)
  if (kind === 'pct') return `${formatNumber(n, { decimals: 1, grouping: false })}%`
  if (kind === 'score') return formatNumber(n, { decimals: 1, grouping: false })
  if (kind === 'osc') return `${n > 0 ? '+' : n < 0 ? '−' : ''}${formatNumber(Math.abs(n), { decimals: 1, grouping: false })}`
  if (kind === 'ratio') return formatNumber(n, { decimals: 2, grouping: false })
  if (kind === 'avg') return `${n > 0 ? '+' : n < 0 ? '−' : ''}${formatNumber(Math.abs(n), { decimals: 2, grouping: false })}`
  if (kind === 'price') return formatNumber(n, { decimals: 2 })
  const whole = formatNumber(Math.round(Math.abs(n)))
  if (kind === 'net') return `${n > 0 ? '+' : n < 0 ? '−' : ''}${whole}`
  return `${n < 0 ? '−' : ''}${whole}`
}

/** A signed change: "+1.9" / "−2.4" for pct and score (points), "+120" / "−35" for counts. */
export function fmtChange(kind, d) {
  if (d == null || !Number.isFinite(d)) return ''
  const sign = d > 0 ? '+' : d < 0 ? '−' : ''
  const a = Math.abs(d)
  const body = kind === 'pct' || kind === 'score' || kind === 'osc'
    ? formatNumber(a, { decimals: 1, grouping: false })
    : kind === 'ratio' || kind === 'price' || kind === 'avg' ? formatNumber(a, { decimals: 2, grouping: false })
      : formatNumber(Math.round(a))
  return `${sign}${body}`
}

/** An axis label: compact, no % sign (the panel's name says it). */
export function fmtAxis(kind, v) {
  if (!Number.isFinite(v)) return ''
  if (kind === 'pct' || kind === 'score' || kind === 'osc' || kind === 'ratio' || kind === 'price' || kind === 'avg') {
    if (Number.isInteger(v)) return v < 0 ? `−${Math.abs(v)}` : String(v)
    const d = kind === 'ratio' || kind === 'price' || kind === 'avg' ? 2 : 1
    return `${v < 0 ? '−' : ''}${formatNumber(Math.abs(v), { decimals: d, grouping: false }).replace(/0$/, '').replace(/\.$/, '')}`
  }
  const a = Math.abs(v)
  const s = a >= 10_000 ? `${formatNumber(a / 1000, { decimals: 0, grouping: false })}k` : formatNumber(Math.round(a))
  return `${v < 0 ? '−' : ''}${s}`
}

/** The tone a series' change is read with: a lower-is-better custom metric reads like a bearish series. */
export const changeToneOf = s => (s?.better === 'lower' ? 'down' : s?.tone)

/** Change tone: a rise in a bearish series (4% down, new lows) is deterioration. */
export function changeTone(d, tone) {
  if (d == null || d === 0 || !Number.isFinite(d)) return null
  return (d > 0) !== (tone === 'down') ? 'gain' : 'loss'
}

// ── display smoothing (owner 2026-12-01: "% above 20-day EMA, Health, 4% up/down, new highs/lows are
//    choppy and blocky … adjust the line to look smoother") ─────────────────────────────────────────
//
// Those metrics are QUANTIZED: a percent or Health moves in 0.1 steps over a day range of a point or
// two, and the counts are whole numbers, so the raw path is flat runs joined by vertical jumps, with
// one-sample flickers (33.4 → 33.3 → 33.4). Net advancers moves by hundreds a session and already
// reads like a price chart. So the smoothing below is DISPLAY-ONLY and scales with how coarse a
// series is: a fine series passes through untouched. The first and last points are always the real
// values (the open, and the latest reading the tag, dot and "Now" show); hover reads raw samples.

/** Smallest nonzero step between consecutive samples (0 for a flat or single-point series). */
export function seriesQuantum(points) {
  let q = Infinity
  for (let i = 1; i < (points?.length ?? 0); i++) {
    const d = Math.abs(points[i][1] - points[i - 1][1])
    if (d > 1e-9 && d < q) q = d
  }
  return q === Infinity ? 0 : q
}

/**
 * How coarse a series reads, 0 (fine — leave it) … 1 (a staircase). Two signs, the stronger wins:
 * few distinct levels for the number of samples (a 0.1-step percent over a one-point day has ~10
 * levels in 390 minutes), or mostly flat steps between samples. Net advancers, with nearly every
 * minute a new value, reads 0.
 */
export function coarseness(points) {
  const n = points?.length ?? 0
  if (n < 4) return 0
  const r = dayRange(points)
  if (!(r.hi - r.lo > 0)) return 0
  const distinct = new Set(points.map(p => p[1])).size
  let flat = 0
  for (let i = 1; i < n; i++) if (Math.abs(points[i][1] - points[i - 1][1]) <= 1e-9) flat++
  const byLevels = Math.min(1, Math.max(0, (0.5 - distinct / n) / 0.4))   // ≤10% distinct → 1, ≥50% → 0
  const byFlat = Math.min(1, Math.max(0, (flat / (n - 1) - 0.2) / 0.5))  // ≥70% flat steps → 1
  return Math.max(byLevels, byFlat)
}

/**
 * The line as drawn. A coarse series: (b) one-sample flickers dropped, (a) every flat run collapsed
 * to its midpoint, (c) a centered Gaussian whose width grows with the coarseness, clamped to the
 * real day high / low. The first and last points stay the raw first and last samples.
 */
/**
 * (owner 2026-12-02: the net cards were "jagged next to the smooth percentages") A FINE series — a net or a count,
 * a new value nearly every minute — gets a light centered Gaussian (σ ≈ `sigma` samples), display only: the first
 * and last points stay real, the weights taper toward both ends, and the cursor still reads raw samples.
 * A coarse series is left to smoothForDisplay.
 */
export function lightSmooth(points, sigma = 2.5) {
  const n = points?.length ?? 0
  if (n < 5 || coarseness(points) >= 0.05) return points
  const reach = Math.ceil(sigma * 2.5)
  const out = new Array(n)
  out[0] = points[0]
  out[n - 1] = points[n - 1]
  for (let i = 1; i < n - 1; i++) {
    const r = Math.min(reach, i, n - 1 - i)   // tapers to nothing at both ends
    let sw = 0, sv = 0
    for (let j = -r; j <= r; j++) {
      const w = Math.exp(-(j * j) / (2 * sigma * sigma))
      sw += w
      sv += w * points[i + j][1]
    }
    out[i] = [points[i][0], sv / sw]
  }
  return out
}

export function smoothForDisplay(points, { strength = 1 } = {}) {
  const n = points?.length ?? 0
  const c = coarseness(points) * strength
  if (n < 4 || c < 0.05) return points
  const { lo, hi } = dayRange(points)
  const t = points.map(p => p[0])
  const v = points.map(p => p[1])

  // (b) a single sample that leaves a level and comes straight back is noise on a quantized feed.
  for (let i = 1; i < n - 1; i++) {
    if (v[i - 1] === v[i + 1] && v[i] !== v[i - 1]) v[i] = v[i - 1]
  }

  // (a) flat runs → their midpoints; the first and last samples stay as they are.
  const mid = [[t[0], points[0][1]]]
  let s = 0
  for (let i = 1; i <= n; i++) {
    if (i < n && v[i] === v[s]) continue
    const tm = (t[s] + t[i - 1]) / 2
    if (tm > mid[mid.length - 1][0] && tm < t[n - 1]) mid.push([tm, v[s]])
    s = i
  }
  mid.push([t[n - 1], points[n - 1][1]])
  if (mid.length < 3) return mid

  // (c) a light centered Gaussian. The runs are already collapsed to one point each, so σ stays near
  // one point (wider only for the coarsest series) — enough to round the corners, not to erase a
  // swing. It tapers to nothing toward both ends, so the open and the latest stretch follow the real
  // values instead of hooking into the raw last point.
  const sigma = 0.55 + 0.75 * Math.min(1, c)
  const last = mid.length - 1
  const out = mid.map(([tt], i) => {
    if (i === 0 || i === last) return mid[i]
    const sg = sigma * Math.min(1, Math.min(i, last - i) / 2)
    if (sg < 0.2) return mid[i]
    const rad = Math.ceil(sg * 2.5)
    let acc = 0, wt = 0
    for (let k = -rad; k <= rad; k++) {
      const j = i + k
      if (j < 0 || j > last) continue
      const w = Math.exp(-(k * k) / (2 * sg * sg))
      acc += mid[j][1] * w
      wt += w
    }
    return [tt, Math.min(hi, Math.max(lo, acc / wt))]
  })
  return out
}

/**
 * An SVG path through pixel points as a monotone cubic (Steffen, as d3's curveMonotoneX): smooth,
 * and never overshooting a point — so the curve stays inside the drawn values' own high and low.
 */
export function monotonePath(pts) {
  const n = pts?.length ?? 0
  if (!n) return ''
  const f = x => x.toFixed(1)
  if (n < 3) return pts.map(([x, y], i) => `${i ? 'L' : 'M'}${f(x)},${f(y)}`).join('')
  const sign = x => (x < 0 ? -1 : 1)
  const slope3 = (x0, y0, x1, y1, x2, y2) => {
    const h0 = x1 - x0, h1 = x2 - x1
    const s0 = h0 ? (y1 - y0) / h0 : 0, s1 = h1 ? (y2 - y1) / h1 : 0
    const p = (s0 * h1 + s1 * h0) / ((h0 + h1) || 1)
    return (sign(s0) + sign(s1)) * Math.min(Math.abs(s0), Math.abs(s1), 0.5 * Math.abs(p)) || 0
  }
  const tan = new Array(n)
  for (let i = 1; i < n - 1; i++) tan[i] = slope3(...pts[i - 1], ...pts[i], ...pts[i + 1])
  const end = (a, b, t1) => {
    const h = b[0] - a[0]
    return h ? (3 * (b[1] - a[1]) / h - t1) / 2 : t1
  }
  tan[0] = end(pts[0], pts[1], tan[1])
  tan[n - 1] = end(pts[n - 2], pts[n - 1], tan[n - 2])
  let d = `M${f(pts[0][0])},${f(pts[0][1])}`
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = pts[i], [x1, y1] = pts[i + 1]
    const dx = (x1 - x0) / 3
    d += `C${f(x0 + dx)},${f(y0 + dx * tan[i])},${f(x1 - dx)},${f(y1 - dx * tan[i + 1])},${f(x1)},${f(y1)}`
  }
  return d
}

/** Straight segments (the "Smooth line" toggle off). */
export function linearPath(pts) {
  return (pts ?? []).map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('')
}
