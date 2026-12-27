// app/src/components/chart/chartIq/chartIqPlan.js — Chart IQ v6 payload -> what to draw (pure; no DOM, no chart).
//
// GET /api/chart-iq/{sym} answers the v6 engine's read of a DAILY chart (api/services/chart_iq/v6, contract.py). The engine
// owns WHAT is drawn: the marks of six areas, each ranked (`priority`), labelled from a closed vocabulary, with its hover
// words and `yields_to`. This file owns HOW MANY and WHICH TEXT: it applies the payload's `budget` (per area, then the
// global cap), resolves `yields_to` against the areas that are switched on, and decides which marks carry text (one label
// per bar, one turn one label, no at-mark text over the last 10 bars). The overlay owns pixels only.
//
// BUILD-PLAN rules implemented here: C3 (yields_to), C5 (label priority, one label per bar, one turn one label), C6 (edge
// and gutter zones), C7 (the tag column is S/R + pivot only), C8 (budget and the global drop order), weekly (horizontals
// only), log scale (trend hidden). Colours come from chartIqStyle.json (C11), the one style authority, equal to the
// engine's common.STYLE.
//
// Dates are 'YYYY-MM-DD' (the daily series' own key). `clip` holds a date inside the loaded bars: before the first bar ->
// the first bar, after the last -> the last; on a weekly chart a date maps to the week bar that holds it.
import STYLE from './chartIqStyle.json'

export { STYLE }

/** The switches, in the owner's words. All on by default (owner 12/08: candles and cycle were off and read as missing).
 * r19 B3 (v6.20): a seventh, the reference lines (anchored VWAP + weekly levels). A member's saved levels from before it
 * (uct.chartIq.sens without a `ref` key) keep every saved level and get the new switch at the default (loadAreas). */
export const AREAS = Object.freeze([
  { id: 'sr', label: 'Support & resistance', on: true },
  { id: 'trend', label: 'Trendlines & channels', on: true },
  { id: 'pattern', label: 'Patterns & setups', on: true },
  { id: 'candle', label: 'Candlesticks', on: true },
  { id: 'cycle', label: 'Cycle', on: true },
  { id: 'gap', label: 'Gaps', on: true },
  { id: 'ref', label: 'AVWAP & weekly levels', on: true },
  // r19 B7 (v6.22): the traders' named setups + IBD / Market School signals, each with its own on/off (layers.off)
  { id: 'concepts', label: 'Setups & signals', on: true },
])
const AREA_IDS = AREAS.map((a) => a.id)

/** The timeframes Chart IQ reads. The engine reads DAILY bars; a weekly chart shows the daily read's price levels. */
export const CHART_IQ_TFS = Object.freeze(['D', 'W'])

/** The payload carries its own budget (contract.py); this is only the fallback for a payload without one. */
export const BUDGET = Object.freeze({
  desktop: { sr: 4, trend: 2, pattern: 3, candle: 4, cycle: 6, gap: 3, ref: 3, concepts: 8, global: 12 },
  phone: { sr: 2, trend: 1, pattern: 2, candle: 1, cycle: 2, gap: 2, ref: 1, concepts: 2, global: 7 },
  // v6.13 (common.BUDGET["sens"]): how many marks an area shows at levels 1..5
  sens: {
    sr: [2, 3, 6, 9, 14], trend: [1, 2, 3, 5, 20], pattern: [1, 2, 3, 4, 16], candle: [1, 3, 5, 8, 14],
    cycle: [2, 4, 6, 9, 14], gap: [1, 2, 3, 6, 50],     // r15 H13 (common.BUDGET["sens"])
    ref: [1, 2, 3, 4, 4],                                 // r19 B3: event AVWAP, anchored AVWAP, a weekly level, the other
    concepts: [1, 3, 8, 20, 40],                          // r19 B7: the live concepts by 3, the window's history by 5
  },
})

// ---- sensitivity (v6.13; compose.py "sensitivity" is the reference, the two must agree) ---------------------------------
// Each area has a level: 0 = Off, 1..5 (owner 12/08: "5 different levels ... to show more stuff or less stuff"). Every mark
// carries `sens`, the lowest level it shows at; a mark without one (an older cached payload) counts as SENS_DEFAULT.
export const SENS_LEVELS = 5
export const SENS_DEFAULT = 3
export const GAP_SOLO_BOOST = 2     // compose.GAP_SOLO_BOOST: the Gaps view alone reads two levels higher (C13)

/** An area's level from a layers object: a number 0-5 (clamped), true = the default level, anything else off. */
export function levelOf(areas, id) {
  const v = areas ? areas[id] : undefined
  if (v === true) return SENS_DEFAULT
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0
  return Math.max(0, Math.min(SENS_LEVELS, Math.round(v)))
}

/** A mark's level (compose / contract.sens_of). */
export function sensOf(m) {
  return Number.isInteger(m && m.sens) ? m.sens : SENS_DEFAULT
}

/** compose.view_level: the level an area's marks are filtered at in one view. */
export function viewLevel(area, level, areas) {
  if (area === 'gap' && AREA_IDS.every((a) => a === 'gap' || !levelOf(areas, a))) return Math.min(SENS_LEVELS, level + GAP_SOLO_BOOST)
  return level
}

function ladder(budget, area) {
  const l = budget && budget.sens && budget.sens[area]
  return Array.isArray(l) && l.length === SENS_LEVELS ? l : BUDGET.sens[area]
}

/** compose.level_cap: an area's cap at a level. Up to the default level the budget; above it the ladder (desktop), or the
 * phone budget plus half the ladder's growth (never past the desktop number). `budget` is the payload's whole budget. */
export function levelCap(budget, area, level, phone = false) {
  const b = budget && budget.desktop ? budget : BUDGET
  const dev = (phone ? b.phone : b.desktop) || BUDGET[phone ? 'phone' : 'desktop']
  const cap = dev[area] ?? BUDGET.desktop[area]
  if (level <= SENS_DEFAULT) return cap
  const lad = ladder(b, area)
  const desk = Math.max(b.desktop[area] ?? BUDGET.desktop[area], lad[level - 1])
  if (!phone) return desk
  return Math.min(desk, cap + Math.floor((lad[level - 1] - lad[SENS_DEFAULT - 1] + 1) / 2))
}

/** compose.global_cap_at: the view's global cap, plus what each area above the default level adds to its own cap. */
export function globalCapAt(budget, areas, phone = false) {
  const b = budget && budget.desktop ? budget : BUDGET
  let g = ((phone ? b.phone : b.desktop) || {}).global ?? BUDGET.desktop.global
  for (const a of AREA_IDS) {
    const lv = levelOf(areas, a)
    if (lv > SENS_DEFAULT) g += levelCap(b, a, lv, phone) - levelCap(b, a, SENS_DEFAULT, phone)
  }
  return g
}

export const EDGE_BARS = 10       // C6: no at-mark text over the last 10 bars (compose.EDGE_BARS; v9: was 5)
export const GUTTER_BARS = 8      // C6: a gap this recent is labelled in the right gutter
export const TURN_BARS = 3        // C5: a candle and a cycle mark on one side within 3 bars are one turn
export const HORIZONTAL = Object.freeze(['level', 'band', 'pivot'])
// v9 display round (compose.py "View"; the two must agree): the default frame, the projection reach
export const DEFAULT_VIEW_BARS = 126  // ~6 months shown at first; the whole loaded history stays pannable / zoomable
export const VIEW_MAX_BARS = 200      // the frame widens to hold the current pattern, never past this
export const VIEW_PAD_BARS = 8        // sessions shown before the current pattern's first bar
export const SHORT_VIEW_BARS = 70     // compose.SHORT_VIEW_BARS (r13 fix 11): a current flag / wedge of at most
export const SHORT_PATTERN_BARS = 20  // SHORT_PATTERN_BARS sessions is framed at about 60-80 sessions
const SHORT_NAMES = ['Flag', 'PEG flag', 'High tight flag', 'Pennant', 'Falling wedge', 'Bull flag']
export const BAND_FILL_ATR = 2.0      // r13 fix 11: at most ONE filled band within this x ATR of the close (the rest as lines)
export const PROJ_MAX_BARS = 10       // a trend projection runs at most this far past the last bar (and stops at the pane;
                                      // v11: was 15, the judge's defect 2: projections flew off the chart)
// C5 label priority: pattern name > setup/catalyst (PEG, ER Gapper, HVE) > gap > trend > cycle > candle
export const LABEL_RANK = Object.freeze({ name: 0, setup: 1, gap: 2, trend: 3, cycle: 4, candle: 5 })

/** Every area at the default level (v6.13: a level 0-5 per area; 0 = off). */
export function defaultAreas() {
  return Object.fromEntries(AREAS.map((a) => [a.id, a.on ? SENS_DEFAULT : 0]))
}

// The levels persist (ui.md: "not reset on reload") under SENS_KEY. The pre-v6.13 on/off switches (AREAS_KEY, booleans)
// are migrated once: off -> Off, on -> the default level 3.
export const SENS_KEY = 'uct.chartIq.sens'
export const AREAS_KEY = 'uct.chartIq.areas'

function validLevel(v) {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= SENS_LEVELS
}

/** r19 B7: the concept kinds a member switched off (layers.off, saved with the levels). */
export function offKinds(areas) {
  const v = areas && areas.off
  return Array.isArray(v) ? [...new Set(v.filter((k) => typeof k === 'string' && k))].sort() : []
}

/** r19 B7: the concept kinds this chart has, plus any already off, as [{ kind, label, on }] (the panel's list). */
export function conceptKinds(payload, areas) {
  const off = new Set(offKinds(areas))
  const seen = new Map()
  const list = payload && payload.areas && Array.isArray(payload.areas.concepts) ? payload.areas.concepts : []
  for (const m of list) {
    const d = (m && m.detail) || {}
    if (typeof d.kind === 'string' && !seen.has(d.kind)) seen.set(d.kind, d.kind_label || d.kind)
  }
  for (const k of off) if (!seen.has(k)) seen.set(k, k.replace(/_/g, ' '))
  return [...seen].map(([kind, label]) => ({ kind, label, on: !off.has(kind) })).sort((a, b) => a.label.localeCompare(b.label))
}

export function loadAreas() {
  const out = defaultAreas()
  try {
    const raw = JSON.parse(window.localStorage.getItem(SENS_KEY) || 'null')
    if (raw && typeof raw === 'object') {
      for (const id of AREA_IDS) if (validLevel(raw[id])) out[id] = raw[id]
      const off = offKinds(raw)
      if (off.length) out.off = off
      return out
    }
  } catch { /* a bad value: try the old switches, else the defaults */ }
  try {
    const old = JSON.parse(window.localStorage.getItem(AREAS_KEY) || 'null')
    if (old && typeof old === 'object') for (const id of AREA_IDS) if (typeof old[id] === 'boolean') out[id] = old[id] ? SENS_DEFAULT : 0
  } catch { /* storage unavailable or a bad value: the defaults */ }
  return out
}

export function saveAreas(areas) {
  try {
    const keep = Object.fromEntries(AREA_IDS.map((id) => [id, levelOf(areas, id)]))
    const off = offKinds(areas)
    if (off.length) keep.off = off
    window.localStorage.setItem(SENS_KEY, JSON.stringify(keep))
  } catch { /* storage unavailable: the level simply does not stick */ }
}

/** The host's initial switch state (StockChart: `useState(defaultLayers)`): the saved switches, else the defaults, plus
 * `view: 'focus'` when the member picked Focus (owner ruling D2: Full stays the default, so a member who never picked
 * gets no `view` key at all). */
export function defaultLayers() {
  const out = loadAreas()
  if (loadView() === 'focus') out.view = 'focus'
  return out
}

// ---- the view: Focus | Full (roadmap item 1; compose.focus_marks is the reference, the two must agree) -----------------
export const VIEWS = Object.freeze(['full', 'focus'])
export const VIEW_KEY = 'uct.chartIq.view'
export const FOCUS_MAX = 4              // compose.FOCUS_MAX: items (the base + its pivot are one item)
export const FOCUS_AREAS = Object.freeze(['sr', 'pattern', 'gap', 'trend', 'ref'])   // no candle or cycle ink in Focus
export const FOCUS_REF_ATR = 1.0        // compose.FOCUS_REF_ATR (r19 B4): the one reference line nearest the close, within 1 ATR
/** compose._ref_price: an AVWAP's value on the last session (detail.now), a weekly level's price. */
export function refPrice(m) {
  if (m && m.detail && m.detail.kind === 'avwap') return fx(m.detail.now)
  return m ? fx(m.price) : null
}
export const FOCUS_TREND_MAX = 1        // compose.FOCUS_TREND_MAX (r13 fix 1): the top-priority trendline
export const FOCUS_SUPPORT2_ATR = 1.5   // compose.FOCUS_SUPPORT2_ATR (r13 fix 2): a second support this far from every drawn
export const FOCUS_SUPPORT2_DEPTH = 0.4 // horizontal, within this share of the close (compose.FOCUS_SUPPORT2_DEPTH)
export const FOCUS_DUP_ATR = 0.5        // compose.FOCUS_DUP_ATR (= LEVEL_DUP_ATR)
export const FOCUS_GAP_ATR = 2.0        // compose.FOCUS_GAP_ATR
export const FOCUS_GAPS_MAX = 2         // compose.FOCUS_GAPS_MAX

export function loadView() {
  try { return window.localStorage.getItem(VIEW_KEY) === 'focus' ? 'focus' : 'full' } catch { return 'full' }
}

export function saveView(view) {
  try { window.localStorage.setItem(VIEW_KEY, view === 'focus' ? 'focus' : 'full') } catch { /* does not stick */ }
}

/** The view a layers object asks for ('full' unless it says 'focus'). */
export function viewOf(areas) {
  return areas && areas.view === 'focus' ? 'focus' : 'full'
}

/** Price text, the engine's px(): 2 decimals at $1 and over, 4 under $1. A coin's (2026-12-26): four figures under a dime
 *  (0.000003612), and four decimals under $10, where the engine sends a price with that many (a stock's comes with two). */
export function px(p) {
  const n = Number(p)
  if (!Number.isFinite(n)) return ''
  const a = Math.abs(n)
  if (a > 0 && a < 0.1) return n.toFixed(Math.min(12, 3 - Math.floor(Math.log10(a)))).replace(/(\.\d{4}\d*?)0+$/, '$1')
  if (a >= 1 && a < 10 && n !== Number(n.toFixed(2)) && n === Number(n.toFixed(4))) return n.toFixed(4)
  return Math.abs(n) < 1 ? n.toFixed(4) : n.toFixed(2)
}

const fx = (n) => (typeof n === 'number' && Number.isFinite(n) ? n : null)

const T = STYLE.theme
const SR = STYLE.sr
const TR = STYLE.trend
const PT = STYLE.pattern
const CM = STYLE.candle_mark
const CY = STYLE.cycle
const GP = STYLE.gap
const RF = STYLE.ref

/** The Deepvue state of a gap band (v7 VISUAL.md section 4): untagged gray, tagged green (up) / red (down) once a wick
 * touched it, today's gap dotted cyan (up) / purple (down). Read from the gap area's detail.state, else derived. */
export function gapState(m) {
  const d = (m && m.detail) || {}
  const up = (d.dir || (m.role === 'resistance' ? 'down' : 'up')) === 'up'
  const st = String(d.state || '')
  if (st === 'today_up' || st === 'today_down') return st
  if (st === 'support') return 'tagged_up'
  if (st === 'resistance') return 'tagged_down'
  if (st === 'untagged') return 'untagged'
  if (d.tagged === true || m.status === 'partial') return up ? 'tagged_up' : 'tagged_down'
  return 'untagged'
}

/** The words a user may see for a gap-day event. Owner 12/07: never "EP" — PEG, ER Gapper or HVE (the engine's
 * words), and a stray old label becomes "Gap up" / "Gap down". */
const EP_RX = /\bEP\b/g                    // case-sensitive: "EPS" (earnings per share) is another word
const EPISODIC_RX = /episodic pivot/gi
export function scrubEP(s, repl = 'Gap') {
  return String(s == null ? '' : s).replace(EPISODIC_RX, repl).replace(EP_RX, repl)
}
export function displayLabel(m) {
  const lab = String((m && m.label) || '')
  if (lab === 'EP' || /episodic/i.test(lab)) {
    const ev = m.detail && (m.detail.tag_text || m.detail.kind)
    return ['PEG', 'ER Gapper', 'ER gap down', 'HVE'].includes(ev) ? ev : (m.role === 'bear' ? 'Gap down' : 'Gap up')
  }
  return lab
}

/** r19 B2: a health mark (engine v6/health.py) rides in the cycle area but is not a cycle turn: detail.kind 'health'. */
export function isHealth(m) {
  return !!(m && m.area === 'cycle' && m.detail && m.detail.kind === 'health')
}

/** Colour, width, dash and opacity of one mark (C11, v7 VISUAL.md). The only place a mark's look is decided. */
export function styleOf(m) {
  const a = m.area, t = m.type
  const broken = m.status === 'broken'
  if (a === 'sr') {
    const color = m.role === 'resistance' ? SR.resistance : SR.support
    return { color, width: SR.level_w, opacity: broken ? SR.broken_alpha : SR.level_alpha,
      fill: SR.band_fill * (broken ? 0.6 : 1), edgeWidth: SR.band_edge_w, edgeOpacity: SR.band_edge_alpha * (broken ? 0.6 : 1),
      dash: broken ? SR.broken_dash : null, dot: SR.test_dot_r }
  }
  if (a === 'pattern' && t === 'pivot') {
    return { color: PT.pivot, width: PT.pivot_w, opacity: broken ? 0.5 : 0.95, dash: PT.pivot_dash,
      fill: broken ? PT.buy_zone_fill / 2 : PT.buy_zone_fill, edgeOpacity: PT.buy_zone_edge_alpha }
  }
  if (a === 'pattern' && t === 'marker') {
    const c = (m.detail && m.detail.color) || (m.role === 'bear' ? PT.bear : PT.setup)
    return { color: c, width: 1, opacity: 1, dash: null, glyph: 'diamond' }
  }
  if (a === 'pattern') {
    const bear = m.role === 'bear'
    const unnamed = /^(Base|Consolidation)\b/.test(m.label || '')
    const forming = m.dash === true || unnamed || m.status === 'forming' || m.status === 'pending'
    const past = t === 'line' && !(m.detail && m.detail.current)
    return { color: bear ? PT.bear : PT.color, width: PT.width,
      opacity: (bear ? PT.bear_alpha : PT.alpha) * (past ? 0.6 : 1), dash: forming ? PT.forming_dash : null,
      fill: past ? 0 : 0.045 }
  }
  if (a === 'trend') {
    const isBroken = broken || m.dash === true
    const primary = !(m.detail && m.detail.tier === 'swing')
    return { color: TR.color, width: primary ? TR.width : 1.2, opacity: isBroken ? TR.broken_alpha : TR.alpha,
      dash: isBroken ? TR.broken_dash : null, fill: TR.channel_fill, projDash: TR.proj_dash, projOpacity: TR.proj_alpha,
      projWidth: TR.proj_w, midDash: TR.mid_dash, midOpacity: TR.mid_alpha, dot: TR.touch_dot_r, breakR: TR.break_mark_r }
  }
  if (a === 'candle') {
    const bear = m.role === 'bear' || (m.role !== 'bull' && m.at === 'high')
    const color = m.role === 'neutral' ? CM.neutral : bear ? CM.bear : CM.bull
    const now = m.detail && 'now' in m.detail ? !!m.detail.now : m.status === 'pending'
    return { color, width: 1, opacity: 1, dash: null, glyph: bear ? 'down' : 'up', size: CM.glyph_px,
      outline: now ? CM.pending_ring : null, outlineWidth: 1.2, hollow: now }
  }
  if (a === 'concepts') {
    // r19 B7: a named setup / signal, an amber (bull) or coral (bear) diamond at the bar
    const CX = STYLE.concepts
    const color = m.role === 'bear' ? CX.bear : m.role === 'neutral' ? CX.neutral : CX.bull
    return { color, width: 1, opacity: 1, dash: null, glyph: 'diamond', size: CX.glyph_px }
  }
  if (a === 'cycle' && isHealth(m)) {
    // r19 B2: a health mark (a dated holding fact: 50-day break, largest down day, ...) is its own glyph, a hollow
    // diamond in the bear colour over the bar, so it never reads as a cycle turn
    return { color: CY.bear, width: 1, opacity: 1, dash: null, glyph: 'diamond', hollow: true }
  }
  if (a === 'cycle') {
    const color = m.role === 'bear' ? CY.bear : m.role === 'bull' ? CY.bull : (m.at === 'high' ? CY.bear : CY.neutral)
    return { color, width: 1, opacity: broken ? 0.55 : 1, dash: null, glyph: 'dot', r: CY.dot_r,
      hollow: broken || m.status === 'pending' }
  }
  if (a === 'ref') {
    // r19 B3: an anchored VWAP is a pink (catalyst) or teal (high / low) curve, never an MA colour; a weekly level is the
    // S/R colour of its side, long-dashed (a broken daily level is short-dashed and faint), and its tag says W
    if (t === 'line') {
      const ev = (m.detail && m.detail.slot) === 'event'
      return { color: ev ? RF.avwap_event : RF.avwap_anchor, width: RF.avwap_w, opacity: RF.avwap_alpha, dash: null }
    }
    return { color: m.role === 'resistance' ? SR.resistance : SR.support, width: RF.weekly_w, opacity: RF.weekly_alpha,
      dash: RF.weekly_dash, dot: 0 }
  }
  // gap: Deepvue Drendel gaps
  const g = GP[gapState(m)] || GP.untagged
  return { color: g.edge, width: GP.edge_w, opacity: g.edge_alpha, fill: g.fill_alpha, fillColor: g.fill, dash: g.dash,
    minHeight: GP.min_px }
}

/** The engine's Wilder ATR at the last bar (v5 series.wilder_atr: a simple mean while warming up, then Wilder). */
export function wilderAtr(bars) {
  let a = null
  for (let k = 0; k < (bars || []).length; k += 1) {
    const b = bars[k]
    const tr = k === 0 ? b.h - b.l : Math.max(b.h - b.l, Math.abs(b.h - bars[k - 1].c), Math.abs(b.l - bars[k - 1].c))
    if (a == null) a = tr
    else if (k < 14) a = (a * k + tr) / (k + 1)
    else a = (a * 13 + tr) / 14
  }
  return a == null ? 0 : Math.max(a, 1e-9)
}

/** compose.near_price: a level's price; a band's edge on the side it guards (support: top, resistance: bottom). */
function edgePrice(m) {
  if (m.type === 'band') return fx(m.role === 'support' ? m.hi : m.lo)
  return fx(m.price)
}

function horizontalSpan(m) {
  if ((m.type === 'level' || m.type === 'pivot') && fx(m.price) != null) return [m.price, m.price]
  if (m.type === 'band' && fx(m.lo) != null && fx(m.hi) != null) return [m.lo, m.hi]
  return null
}

/** The Focus view (compose.focus_marks; the two must agree): the current base + its pivot, the plan's trigger, its
 * structural stop level, the nearest R then the nearest S (one within FOCUS_DUP_ATR of a drawn horizontal is that
 * horizontal), at most FOCUS_MAX items; then (r13) the top-priority trendline and a second support (the base floor /
 * breakout shelf: under the close, more than FOCUS_SUPPORT2_ATR from every drawn horizontal, within FOCUS_SUPPORT2_DEPTH of
 * the close, a structural one first, else the nearest); plus the unfilled gaps within FOCUS_GAP_ATR of the close. Areas
 * switched off stay off; candles and cycle never draw here (the now chip carries candle_now and cycle_now). */
export function focusMarks(payload, areas = defaultAreas()) {
  const A = (payload && payload.areas) || {}
  const bars = Array.isArray(payload && payload.bars) ? payload.bars : []
  if (!bars.length) return []
  const on = new Set(FOCUS_AREAS.filter((a) => areas && areas[a]))
  const close = bars[bars.length - 1].c
  const plan = (payload && payload.plan) || null
  const atr = (plan && fx(plan.atr) > 0 ? plan.atr : wilderAtr(bars)) || 1e-9
  // v6.13 (compose.default_areas): Focus reads the default level's marks; the gaps keep their own 2 ATR rule over all
  // r15 H8: a level held over from yesterday (detail.held) is Full-view continuity, not a Focus pick (compose agrees)
  const list = (a) => (Array.isArray(A[a]) ? A[a] : []).filter((m) => m && typeof m === 'object' && m.id
    && (a === 'gap' || sensOf(m) <= SENS_DEFAULT) && !(a === 'sr' && m.detail && m.detail.held))
  const pool = new Map()
  for (const a of AREA_IDS) if (on.has(a)) for (const m of list(a)) pool.set(m.id, m)
  const items = [], used = new Set(), prices = []
  const dup = (m) => { const p = edgePrice(m); return p != null && prices.some((q) => Math.abs(p - q) <= FOCUS_DUP_ATR * atr) }
  const add = (...ms) => {
    const keep = ms.filter((m) => m && !used.has(m.id))
    if (!keep.length) return
    items.push(keep)
    for (const m of keep) {
      used.add(m.id)
      if (HORIZONTAL.includes(m.type)) prices.push(edgePrice(m))
    }
  }
  if (on.has('pattern')) {
    const shape = list('pattern').find((m) => ['box', 'bowl', 'w'].includes(m.type) && !(m.detail && m.detail.current === false))
    add(shape, shape ? list('pattern').find((m) => m.type === 'pivot') : null)
  }
  const tid = plan && plan.trigger ? plan.trigger.mark_id : null
  let trig = tid ? pool.get(tid) : null
  if (!trig && !plan && on.has('sr')) trig = list('sr').find((m) => m.detail && m.detail.trigger) || null
  add(trig)
  const st = plan && Array.isArray(plan.stops) ? plan.stops.find((s) => s && s.kind === 'structure') : null
  let struct = st && st.mark_id ? pool.get(st.mark_id) : null
  if (!struct && !plan && on.has('sr')) {
    const sup = list('sr').filter((m) => m.role === 'support' && m.detail && m.detail.structural && edgePrice(m) != null && edgePrice(m) <= close)
    struct = sup.reduce((a, b) => (a == null || edgePrice(b) > edgePrice(a) ? b : a), null)
  }
  add(struct)
  if (on.has('sr')) {
    for (const role of ['resistance', 'support']) {
      const dist = (m) => { const s = horizontalSpan(m); return s && s[0] <= close && close <= s[1] ? 0 : Math.abs(edgePrice(m) - close) }
      const near = list('sr').filter((m) => m.role === role && edgePrice(m) != null)
        .reduce((a, b) => (a == null || dist(b) < dist(a) ? b : a), null)
      if (near && !used.has(near.id) && !dup(near)) add(near)   // the nearest one already drawn fills the slot
    }
  }
  const marks = items.slice(0, FOCUS_MAX).flat()
  if (on.has('trend') && FOCUS_TREND_MAX) {
    const best = list('trend').reduce((a, b) => (a == null || (b.priority || 0) > (a.priority || 0) ? b : a), null)
    if (best) marks.push(best)
  }
  if (on.has('sr')) {
    const drawn = marks.filter((m) => HORIZONTAL.includes(m.type) && edgePrice(m) != null).map(edgePrice)
    const have = new Set(marks.map((m) => m.id))
    const cand = list('sr').filter((m) => m.role === 'support' && !have.has(m.id) && edgePrice(m) != null
      && edgePrice(m) < close && (close - edgePrice(m)) / close <= FOCUS_SUPPORT2_DEPTH
      && drawn.every((q) => Math.abs(edgePrice(m) - q) > FOCUS_SUPPORT2_ATR * atr))
    const struct2 = cand.filter((m) => m.detail && m.detail.structural)
    const pick = (struct2.length ? struct2 : cand).reduce((a, b) => (a == null || edgePrice(b) > edgePrice(a) ? b : a), null)
    if (pick) marks.push(pick)
  }
  if (on.has('ref') && !marks.some((m) => m.area === 'ref')) {
    // r19 B4 (compose.focus_marks): the AVWAP behind an "AVWAP reclaim" trigger is already the trigger item; else the one
    // reference line nearest the close, within FOCUS_REF_ATR
    let best = null, bd = Infinity
    for (const m of list('ref')) {
      const p = refPrice(m)
      if (p == null) continue
      const d = Math.abs(p - close)
      if (d < bd) { best = m; bd = d }
    }
    if (best && bd <= FOCUS_REF_ATR * atr) marks.push(best)
  }
  if (on.has('gap')) {
    const gd = (m) => (m.lo <= close && close <= m.hi ? 0 : Math.min(Math.abs(close - m.lo), Math.abs(close - m.hi)))
    const gaps = list('gap').filter((m) => !(m.detail && m.detail.sliver) && fx(m.lo) != null && fx(m.hi) != null && gd(m) <= FOCUS_GAP_ATR * atr)
      .map((m, i) => [m, i]).sort((a, b) => gd(a[0]) - gd(b[0]) || a[1] - b[1]).map((x) => x[0])
    marks.push(...gaps.slice(0, FOCUS_GAPS_MAX))
  }
  return marks
}

// C3: a pattern catalyst marker (PEG / ER Gapper / HVE) that yields to its gap hides whole: the gap prints the word
const isWhole = (m) => m.area === 'pattern' && m.type === 'marker'
// v7: C4 is retired engine-side (every unfilled gap is drawn, Deepvue); a gap that still names a yield hides its zone
const isGeom = (m) => m.area === 'gap' 

function lastClose(payload) {
  const b = Array.isArray(payload && payload.bars) ? payload.bars : []
  const c = b.length ? b[b.length - 1] : null
  return c && fx(c.c) != null ? c.c : null
}

/** The price a horizontal mark is measured and tagged at: a level's price; a band's own price, else its edge nearer the
 * close (support: the top, resistance: the bottom). */
export function nearPrice(m) {
  if (fx(m.price) != null && m.type !== 'band') return m.price
  if (m.type === 'band') {
    if (fx(m.price) != null) return m.price
    return m.role === 'resistance' ? m.lo : m.hi
  }
  return fx(m.price)
}

function distance(m, close) {
  const p = nearPrice(m)
  return p == null || close == null ? 0 : Math.abs(p - close)
}

export const TREND_MAX_CHANNELS = 2   // compose.TREND_MAX_CHANNELS: the two must agree

/** One area's marks cut to its cap by priority (highest kept; ties keep the engine's order). Trend (v7, compose.cap_area):
 * the highest-priority marks up to the cap, at most 2 channels. Returned in the area's own order. */
export function capArea(area, marks, cap) {
  const order = marks.map((m, i) => [m, i]).sort((a, b) => (b[0].priority ?? 0) - (a[0].priority ?? 0) || a[1] - b[1])
  let keep = order
  if (area === 'trend') {
    let ch = 0
    keep = order.filter(([m]) => {
      if (m.type !== 'channel') return true
      ch += 1
      return ch <= TREND_MAX_CHANNELS
    })
  }
  const kept = new Set(keep.slice(0, cap).map((x) => x[1]))
  return marks.filter((_, i) => kept.has(i))
}

/** C8: over the global cap, drop oldest candle history -> oldest cycle -> farthest gap -> second trend line -> farthest S/R,
 * then the rest by lowest priority. The current pattern (its shape and pivot) and the nearest S/R per side are never
 * dropped. Returns the kept marks in their input order. */
export function globalCap(marks, cap, close) {
  if (marks.length <= cap) return marks
  const nearest = new Set()
  for (const role of ['support', 'resistance']) {
    const side = marks.filter((m) => m.area === 'sr' && m.role === role)
    if (side.length) nearest.add(side.reduce((a, b) => (distance(b, close) < distance(a, close) ? b : a)).id)
  }
  const protectedId = (m) => nearest.has(m.id) || (m.area === 'pattern' && m.type !== 'marker')
  const isNow = (m) => (m.detail && 'now' in m.detail ? !!m.detail.now : m.status === 'pending')
  const byDate = (a, b) => String(a.d0 || '').localeCompare(String(b.d0 || ''))
  const far = (a, b) => distance(b, close) - distance(a, close)
  const lowPri = (a, b) => (a.priority ?? 0) - (b.priority ?? 0)
  const trend = marks.filter((m) => m.area === 'trend').sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
  const queue = [
    ...marks.filter((m) => m.area === 'candle' && !isNow(m)).sort(byDate),
    ...marks.filter((m) => m.area === 'cycle').sort(byDate),
    ...marks.filter((m) => m.area === 'gap').sort(far),
    ...trend.slice(1).reverse(),
    ...marks.filter((m) => m.area === 'sr').sort(far),
  ]
  const queued = new Set(queue.map((m) => m.id))
  queue.push(...marks.filter((m) => !queued.has(m.id)).sort(lowPri))
  const drop = new Set()
  let n = marks.length
  for (const m of queue) {
    if (n <= cap) break
    if (protectedId(m) || drop.has(m.id)) continue
    drop.add(m.id); n -= 1
  }
  return marks.filter((m) => !drop.has(m.id))
}

// r15 H7: `visible` a Set of ids, or a Map id -> sens; with a Map a mark yields only to a mark at its own or a lower
// level, so raising a level never hides what a lower level shows (compose._yields agrees)
function yieldsTo(m, visible) {
  if (visible instanceof Map) {
    const mine = sensOf(m)
    return (m.yields_to || []).some((id) => id !== m.id && visible.has(id) && visible.get(id) <= mine)
  }
  return (m.yields_to || []).some((id) => id !== m.id && visible.has(id))
}

/** C13 view rule (compose.gap_view_marks): the Gaps view ALONE draws the full Deepvue set; with any other area on (the
 * ALL view) only the key gaps (detail.key: the live zone(s) nearest the close, or the gap the setup sits on, max 3).
 * A payload whose gaps carry no `key` field (an older engine) keeps them all. */
export function gapViewMarks(gaps, areas) {
  const solo = !!levelOf(areas, 'gap') && AREA_IDS.every((a) => a === 'gap' || !levelOf(areas, a))
  if (solo || !gaps.some((m) => m.detail && typeof m.detail === 'object' && 'key' in m.detail)) return gaps
  return gaps.filter((m) => m.detail && m.detail.key === true)
}

/** The default frame in sessions (compose.default_view_bars): DEFAULT_VIEW_BARS, widened so the current pattern and
 * VIEW_PAD_BARS before it fit, at most VIEW_MAX_BARS, never more than the loaded bars. */
export function defaultViewBars(payload) {
  const bars = Array.isArray(payload && payload.bars) ? payload.bars : []
  const n = bars.length
  if (!n) return DEFAULT_VIEW_BARS
  const idx = new Map(bars.map((b, i) => [b.t, i]))
  let want = DEFAULT_VIEW_BARS
  const all = (payload.areas && Array.isArray(payload.areas.pattern)) ? payload.areas.pattern : []
  const pats = all.filter((m) => m && sensOf(m) <= SENS_DEFAULT && ['box', 'bowl', 'w'].includes(m.type)
    && !(m.detail && m.detail.current === false) && idx.has(m.detail && m.detail.start))
  for (const m of pats) want = Math.max(want, Math.min(VIEW_MAX_BARS, n - idx.get(m.detail.start) + VIEW_PAD_BARS))
  if (pats.length === 1) {
    const m = pats[0]
    const named = SHORT_NAMES.includes(m.detail.name) || SHORT_NAMES.some((w) => String(m.label || '').startsWith(w))
    if (named && n - idx.get(m.detail.start) <= SHORT_PATTERN_BARS) want = SHORT_VIEW_BARS
  }
  return Math.max(1, Math.min(n, want))
}

/** Which marks of a v6 payload are drawn, and how (budget, yields_to, weekly, log). Pure; no dates needed.
 * Returns [{ m, textHidden, geomHidden }] in area order. */
export function selectMarks(payload, areas = defaultAreas(), { weekly = false, phone = false, log = false, view = null } = {}) {
  const A = payload && payload.areas
  if (!A || typeof A !== 'object') return []
  if ((view || viewOf(areas)) === 'focus') {
    let chosen = focusMarks(payload, areas)
    if (weekly) chosen = chosen.filter((m) => HORIZONTAL.includes(m.type))
    if (log) chosen = chosen.filter((m) => m.area !== 'trend' && !(m.detail && m.detail.scale === 'linear'))
    const ids = new Set(chosen.map((m) => m.id))
    const order = new Map(AREA_IDS.map((a, i) => [a, i]))
    chosen = chosen.map((m, i) => [m, i]).sort((a, b) => order.get(a[0].area) - order.get(b[0].area) || a[1] - b[1]).map((x) => x[0])
    return chosen.map((m) => {
      const y = yieldsTo(m, ids)
      return { m, textHidden: y && !isGeom(m), geomHidden: y && isGeom(m) }
    })
  }
  const full = payload.budget && payload.budget.desktop ? payload.budget : BUDGET
  let chosen = []
  for (const area of AREA_IDS) {
    const lv = levelOf(areas, area)
    if (!lv) continue
    const every = (Array.isArray(A[area]) ? A[area] : []).filter((m) => m && typeof m === 'object' && m.id)
    // v6.13: a mark shows when its area's level reaches its `sens` (no `sens`: the default level)
    const at = viewLevel(area, lv, areas)
    let ms = every.filter((m) => sensOf(m) <= at)
    if (area === 'concepts') {
      const off = new Set(offKinds(areas))
      if (off.size) ms = ms.filter((m) => !(m.detail && off.has(m.detail.kind)))
    }
    if (weekly) ms = ms.filter((m) => HORIZONTAL.includes(m.type))
    if (log) ms = ms.filter((m) => m.area !== 'trend' && !(m.detail && m.detail.scale === 'linear'))
    if (area === 'gap' && !every.some((m) => 'sens' in m)) ms = gapViewMarks(ms, areas)   // an older payload: the C13 rule
    chosen.push(...capArea(area, ms, levelCap(full, area, lv, phone)))
  }
  // C3 first pass: a catalyst marker whose gap band is drawn is hidden whole, so it does not take a slot under the global cap
  let ids = new Map(chosen.map((m) => [m.id, sensOf(m)]))
  const whole = chosen.filter((m) => isWhole(m) && yieldsTo(m, ids))
  chosen = chosen.filter((m) => !whole.includes(m))
  const cap = globalCapAt(full, areas, phone)
  chosen = globalCap(chosen, cap, lastClose(payload))
  ids = new Map(chosen.map((m) => [m.id, sensOf(m)]))
  // a winner the global cap dropped hands its hidden catalyst marker back (room permitting)
  for (const m of whole) {
    if (!yieldsTo(m, ids) && chosen.length < cap) { chosen.push(m); ids.set(m.id, sensOf(m)) }
  }
  const order = new Map(AREA_IDS.map((a, i) => [a, i]))
  chosen.sort((a, b) => order.get(a.area) - order.get(b.area))
  return chosen.map((m) => {
    const y = yieldsTo(m, ids)
    return { m, textHidden: y && !isGeom(m), geomHidden: y && isGeom(m) }
  })
}

/** The ids of the marks drawn right now (the feedback cites them so a "No" can name the marks). */
export function visibleIds(payload, areas, opts) {
  return selectMarks(payload, areas, opts).map((x) => x.m.id)
}

/** The one-line read (C12): the engine's read_line; on a weekly chart it says it is the daily read. */
export function readLine(payload, { weekly = false } = {}) {
  if (!payload) return ''
  const r = String(payload.read_line || payload.notice || (payload.trend_state && payload.trend_state.label) || '')
  return r && weekly ? `${r} · daily read` : r
}

/** Bar-level label rules (C5, C6) over the selected marks: which marks carry text and where it is anchored.
 * `barIndex(d)` answers a date's bar index; `n` is the number of bars. */
export function planLabels(sel, barIndex, n, { phone = false } = {}) {
  const want = []
  for (const { m, textHidden } of sel) {
    if (m.tag || !m.label || textHidden) continue
    let rank = null, d = null, p = null, side = 'above', align = 'middle', text = displayLabel(m)
    if (m.area === 'pattern' && ['box', 'bowl', 'w', 'line'].includes(m.type) && Array.isArray(m.pts) && m.pts.length) {
      rank = LABEL_RANK.name; d = m.pts[0].d; p = Math.max(...m.pts.map((q) => q.p)); side = 'above'; align = 'start'
    } else if (m.area === 'pattern' && m.type === 'marker') {
      rank = LABEL_RANK.setup; d = m.d0; side = m.at === 'high' ? 'above' : 'below'
    } else if (m.area === 'gap') {
      // v7 (Deepvue): a gap zone carries no text; an event gap (PEG / ER Gapper / HVE) writes its word at the gap BAR,
      // on the side away from the zone (detail.tag_at: high for a gap up, low for a gap down)
      const det = m.detail || {}
      if (det.show_label !== true) continue
      text = det.tag_text || text
      rank = LABEL_RANK.gap; d = m.d0
      side = (det.tag_at || (m.role === 'resistance' ? 'low' : 'high')) === 'low' ? 'below' : 'above'
      p = side === 'above' ? m.hi : m.lo
    } else if (m.area === 'ref' && m.type === 'line' && Array.isArray(m.pts) && m.pts.length >= 2) {
      // r19 B3: the AVWAP's name a few sessions after its anchor (the anchor bar itself carries the catalyst's word)
      const q = m.pts[Math.min(m.pts.length - 1, 5)]
      rank = LABEL_RANK.trend; d = q.d; p = q.p; align = 'start'
      side = m.role === 'resistance' ? 'above' : 'below'
    } else if (m.area === 'trend' && Array.isArray(m.pts) && m.pts.length) {
      rank = LABEL_RANK.trend; d = m.pts[0].d; p = m.pts[0].p; align = 'start'
      side = m.role === 'resistance' ? 'above' : 'below'
    } else if (m.area === 'cycle') {
      rank = LABEL_RANK.cycle; d = m.d0; side = m.at === 'high' ? 'above' : 'below'
    } else if (m.area === 'concepts') {
      rank = LABEL_RANK.setup; d = m.d0; side = m.at === 'high' ? 'above' : 'below'
    } else if (m.area === 'candle') {
      rank = LABEL_RANK.candle; d = m.d0; side = m.at === 'high' ? 'above' : 'below'
    }
    if (rank == null || d == null) continue
    if (phone && rank !== LABEL_RANK.name) continue           // ui.md: on a phone only the pattern name is written
    const k = barIndex(d)
    if (k == null) continue
    want.push({ id: m.id, area: m.area, text: scrubEP(text), d, k, p, side, align, rank, priority: m.priority ?? 0 })
  }
  want.sort((a, b) => a.rank - b.rank || b.priority - a.priority)
  const cycles = sel.filter((x) => x.m.area === 'cycle').map((x) => ({ k: barIndex(x.m.d0), side: x.m.at === 'high' ? 'above' : 'below' }))
  const used = new Set()
  const trendTexts = new Set()                                 // v11: one trend label per text (the judge saw two "Downtrend line")
  const out = []
  for (const l of want) {
    if (l.area === 'trend' && trendTexts.has(l.text)) continue
    // C5 one turn, one label: a candle with a cycle mark on its side within 3 bars gives the text to the cycle
    if (l.area === 'candle' && cycles.some((c) => c.k != null && c.side === l.side && Math.abs(c.k - l.k) <= TURN_BARS)) continue
    const gutter = l.area === 'gap' && l.k >= n - GUTTER_BARS
    if (!gutter) {
      if (used.has(l.k)) continue                             // C5 one label per bar
      used.add(l.k)
    }
    if (l.area === 'trend') trendTexts.add(l.text)
    const zone = gutter ? 'gutter' : l.k >= n - EDGE_BARS ? 'edge' : 'normal'
    out.push({ ...l, zone })
  }
  return out
}

/** Everything the overlay draws for a v6 payload on the loaded bars, after the budget and the label rules (v7 VISUAL.md).
 * Returns { bands, shapes, lines, markers, tags, labels, series, ribbon, ids, read, lastT, edgeT, n }.
 *   bands   S/R zones (`zone`: fill + top/bottom edges, dots on the tests) and Deepvue gaps (`gap`: four-sided box from
 *           the gap bar, state colours, `event` = the PEG / ER Gapper / HVE word drawn at the gap bar)
 *   shapes  pattern drawings: `paths` (detail.lines, else detail.path, else pts), `smooth` for a cup, `dots`, a `shade`
 *           box behind the base, `past` bases quieter
 *   lines   S/R levels (+ test dots), the pivot (+ its buy-zone box), trendlines and channels (+ touches, projection,
 *           break mark, channel midline)
 *   markers candle triangles, cycle dots, setup / catalyst diamonds
 *   ribbon  the cycle-of-price-action strip along the price pane's floor (Cycle on)
 *   tags    the axis tags: S/R outlined, the pivot filled */
export function buildMarks(payload, barTimes, areas = defaultAreas(), { weekly = false, phone = false, log = false } = {}) {
  const out = { bands: [], shapes: [], lines: [], markers: [], tags: [], labels: [], series: [], ribbon: [], ids: [], read: '',
    lastT: null, edgeT: null, n: 0, viewBars: DEFAULT_VIEW_BARS, view: viewOf(areas), plan: null, now: '', source: null }
  if (!payload || !Array.isArray(barTimes) || !barTimes.length) return out
  out.plan = weekly ? null : (payload.plan || null)        // the chart's levels are a DAILY read
  out.now = nowChip(payload)
  // whose read this is (the click-to-pin mark card posts its alert and its "This is wrong" against it)
  out.source = { ticker: String(payload.ticker || ''), asof: String(payload.asof || ''), version: String(payload.version || ''),
    mine: payload.my_feedback || null }
  const first = barTimes[0]
  const last = barTimes[barTimes.length - 1]
  const idx = new Map(barTimes.map((t, k) => [t, k]))
  const clip = (d) => {
    if (typeof d !== 'string') return null
    if (d < first) return first
    if (d > last) return last
    if (idx.has(d)) return d
    let lo = 0, hi = barTimes.length - 1
    if (weekly) {                                         // a weekly bar carries its week's LAST day: the bar on or after d
      while (lo < hi) { const mid = (lo + hi) >> 1; if (barTimes[mid] >= d) hi = mid; else lo = mid + 1 }
      return barTimes[lo]
    }
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (barTimes[mid] <= d) lo = mid; else hi = mid - 1 }   // last bar on or before d
    return barTimes[lo]
  }
  const barIndex = (d) => { const c = clip(d); return c == null ? null : idx.get(c) }
  const pts = (list) => (Array.isArray(list) ? list.filter((q) => q && fx(q.p) != null && typeof q.d === 'string').map((q) => ({ t: clip(q.d), p: q.p })) : [])
  // dots on sessions inside the loaded bars only (a dot clipped onto the first bar would sit on the wrong session)
  const dots = (dates, prices, fallback) => (Array.isArray(dates) ? dates.map((d, i) => {
    const p = Array.isArray(prices) && fx(prices[i]) != null ? prices[i] : fallback
    return typeof d === 'string' && idx.has(d) && fx(p) != null ? { t: d, p } : null
  }).filter(Boolean) : [])
  out.read = readLine(payload, { weekly })
  out.lastT = last
  out.n = barTimes.length
  out.edgeT = barTimes[Math.max(0, barTimes.length - EDGE_BARS)]
  out.viewBars = weekly ? Math.max(1, Math.ceil(defaultViewBars(payload) / 5)) : defaultViewBars(payload)

  const sel = selectMarks(payload, areas, { weekly, phone, log })
  out.ids = sel.map((x) => x.m.id)
  for (const { m, geomHidden } of sel) {
    const st = styleOf(m)
    const det = m.detail || {}
    const label = displayLabel(m)
    const hover = { title: scrubEP((m.hover && m.hover.title) || label || ''), text: scrubEP((m.hover && m.hover.text) || '') }
    const base = { id: m.id, area: m.area, role: m.role, status: m.status, color: st.color, width: st.width, opacity: st.opacity,
      dash: st.dash, hover }
    if (m.type === 'band') {
      const lo = fx(m.lo), hi = fx(m.hi)
      if (lo == null || hi == null) continue
      if (m.area === 'gap') {
        const ev = det.show_label === true && det.tag_text && idx.has(m.d0)
          ? { text: scrubEP(det.tag_text), t: m.d0, at: det.tag_at === 'low' ? 'low' : 'high' } : null
        out.bands.push({ ...base, kind: 'gap', state: gapState(m), t0: clip(m.d0), halfBar: true, t1: m.d1 ? clip(m.d1) : null,
          lo, hi, price: nearPrice(m), fill: st.fill, fillColor: st.fillColor, minHeight: st.minHeight || 1,
          sliver: !!det.sliver, event: ev, geomHidden: !!geomHidden })
      } else {
        out.bands.push({ ...base, kind: 'zone', t0: clip(m.d0), halfBar: false, t1: m.d1 ? clip(m.d1) : null, lo, hi,
          price: nearPrice(m), fill: st.fill, fillColor: st.color, edgeWidth: st.edgeWidth, edgeOpacity: st.edgeOpacity,
          dots: dots(det.tests, det.touch_prices, nearPrice(m)), dotR: st.dot, geomHidden: !!geomHidden, lastAgo: fx(det.last_ago) })
      }
    } else if (m.type === 'level') {
      if (fx(m.price) == null) continue
      out.lines.push({ ...base, kind: 'level', t0: clip(m.d0), price: m.price, t1: m.d1 ? clip(m.d1) : null,
        dots: dots(det.tests, det.touch_prices, m.price), dotR: st.dot, lastAgo: fx(det.last_ago) })
    } else if (m.type === 'pivot') {
      if (fx(m.price) == null) continue
      const bz = Array.isArray(det.buy_zone) && fx(det.buy_zone[1]) != null ? det.buy_zone[1] : m.price * (1 + PT.buy_zone_pct / 100)
      out.lines.push({ ...base, kind: 'pivot', t0: clip(det.pivot_d || m.d0), tBox: clip(m.d0), price: m.price, t1: m.d1 ? clip(m.d1) : null,
        buyZone: m.role === 'bear' ? null : [m.price, bz], fill: st.fill, edgeOpacity: st.edgeOpacity,
        breakout: breakoutOf(det), pivotState: det.pivot_state && typeof det.pivot_state === 'object' ? det.pivot_state : null,
        life: det.life && typeof det.life === 'object' && Array.isArray(det.life.path) ? det.life : null })
    } else if (m.type === 'line' && m.area === 'pattern') {
      // a past base (v9): its box, quieter (never the zigzag of its legs)
      const g = shapeGeometry(m, pts, clip)
      if (!g.paths.length && !g.arc) continue
      out.shapes.push({ ...base, kind: 'line', paths: g.paths, arc: g.arc, draw: g.draw, smooth: false, dots: false, past: true,
        shade: null })
    } else if (m.type === 'line' && m.area === 'ref') {
      // r19 B3: an anchored VWAP, one point a session from its anchor to the last bar; drawn as it is, never projected
      const a = pts(m.pts)
      if (a.length < 2) continue
      out.lines.push({ ...base, kind: 'line', curve: true, pts: a, pts2: null, fill: 0, end: null, extend: false,
        extendBars: 0, broken: false, touches: [] })
    } else if (m.type === 'line' || m.type === 'channel') {
      const a = pts(m.pts)
      if (a.length < 2) continue
      const b = m.type === 'channel' ? pts(m.pts2) : []
      const touches = Array.isArray(det.touches) ? det.touches
        : det.touches && typeof det.touches === 'object' ? [...(det.touches.base || []), ...(det.touches.opposite || [])] : []
      const extendBars = Math.min(PROJ_MAX_BARS, fx(det.extend_bars) != null ? det.extend_bars : 3)
      out.lines.push({ ...base, kind: m.type, pts: a, pts2: b.length >= 2 ? b : null, fill: m.type === 'channel' ? st.fill : 0,
        end: m.ext_to ? clip(m.ext_to) : m.d1 ? clip(m.d1) : null, extend: !m.ext_to && !m.d1 && extendBars > 0, extendBars,
        broken: m.status === 'broken', touches: touches.filter((d) => typeof d === 'string' && idx.has(d)),
        projDash: st.projDash, projOpacity: st.projOpacity, projWidth: st.projWidth, midDash: st.midDash, midOpacity: st.midOpacity,
        dotR: st.dot, breakR: st.breakR })
    } else if (m.type === 'box' || m.type === 'bowl' || m.type === 'w') {
      // v9 (judge: forced W/M zigzags): a base is a BOX, a flag / wedge / triangle its 2 RAILS, a cup an ARC; never the
      // zigzag of its legs, never pivot dots
      const g = shapeGeometry(m, pts, clip)
      if (!g.paths.length && !g.arc) continue
      out.shapes.push({ ...base, kind: m.type, paths: g.paths, arc: g.arc, draw: g.draw, smooth: false, dots: false, past: false,
        geomHidden: !!geomHidden,
        shade: st.fill && g.box ? { t0: g.box.t0, t1: g.box.t1, lo: g.box.lo, hi: g.box.hi, fill: st.fill } : null })
    } else if (m.type === 'marker') {
      const t = clip(m.d0)
      if (t == null || !idx.has(m.d0)) continue               // a day marker off the loaded bars is not drawn
      out.markers.push({ ...base, kind: m.area, t, at: m.at === 'high' ? 'high' : 'low', glyph: st.glyph, size: st.size || 0,
        r: st.r || 0, hollow: !!st.hollow, outline: st.outline || null, outlineWidth: st.outlineWidth || 0, breakout: breakoutOf(det) })
    }
    if (m.tag && (m.type === 'level' || m.type === 'band' || m.type === 'pivot')) {
      const p = nearPrice(m)
      if (p != null) {
        const text = `${label}${tagSuffix(m)}`
        out.tags.push({ id: m.id, price: p, text: phone ? px(p) : text, full: text, color: st.color, role: m.role, hover,
          filled: m.type === 'pivot' })
      }
    }
  }
  // r13 fix 11: at most ONE translucent band within BAND_FILL_ATR of the close (S/R zone, gap, the pivot's buy zone): the
  // buy zone first, else the nearest band; the others keep their edges and lose their fill (drawn as lines)
  const closeNow = lastClose(payload)
  const atrNow = wilderAtr(Array.isArray(payload.bars) ? payload.bars : [])
  if (closeNow != null && atrNow > 0) {
    const gapTo = (lo, hi) => (lo <= closeNow && closeNow <= hi ? 0 : Math.min(Math.abs(closeNow - lo), Math.abs(closeNow - hi)))
    const near = []
    for (const b of out.bands) if (b.fill > 0 && !b.geomHidden && gapTo(b.lo, b.hi) <= BAND_FILL_ATR * atrNow) near.push({ o: b, d: gapTo(b.lo, b.hi), buy: false })
    for (const l of out.lines) {
      if (l.kind === 'pivot' && l.buyZone && l.fill > 0 && gapTo(l.buyZone[0], l.buyZone[1]) <= BAND_FILL_ATR * atrNow) {
        near.push({ o: l, d: gapTo(l.buyZone[0], l.buyZone[1]), buy: true })
      }
    }
    if (near.length > 1) {
      near.sort((a, b) => (b.buy - a.buy) || (a.d - b.d))
      for (const x of near.slice(1)) x.o.fill = 0
    }
  }
  out.labels = planLabels(sel, barIndex, barTimes.length, { phone })
    .map((l) => {
      const m = sel.find((x) => x.m.id === l.id).m
      return { ...l, t: barTimes[l.k], color: styleOf(m).color, chip: m.area === 'pattern' && l.rank === LABEL_RANK.name }
    })
  // the cycle ribbon: each cycle mark colours the floor strip from its session to the next mark's (Cycle on, daily)
  const focus = viewOf(areas) === 'focus'
  if (areas && areas.cycle && !weekly && !focus) {
    const cyc = sel.map((x) => x.m).filter((m) => m.area === 'cycle' && !isHealth(m) && idx.has(m.d0) && m.status !== 'broken')
      .sort((a, b) => String(a.d0).localeCompare(String(b.d0)))
    cyc.forEach((m, i) => {
      const t1 = i + 1 < cyc.length ? cyc[i + 1].d0 : last
      out.ribbon.push({ id: m.id, t0: m.d0, t1, color: styleOf(m).color, opacity: CY.ribbon_alpha, h: CY.ribbon_px,
        hover: { title: scrubEP((m.hover && m.hover.title) || m.label), text: scrubEP((m.hover && m.hover.text) || '') } })
    })
  }
  // the 10 and 20 EMAs belong to the Cycle switch (D1; Kell's cycle is the 10/20 EMA), daily only
  if (areas && areas.cycle && !weekly && !focus && payload.series) {
    const bars = Array.isArray(payload.bars) ? payload.bars : []
    for (const [key, sty, name] of [['ema10', STYLE.ma.ema10, 'EMA 10'], ['ema20', STYLE.ma.ema21, 'EMA 20']]) {
      const vals = Array.isArray(payload.series[key]) ? payload.series[key] : []
      if (!vals.length) continue
      const dates = bars.length >= vals.length ? bars.slice(bars.length - vals.length).map((b) => b.t) : null
      if (!dates) continue
      const line = []
      vals.forEach((v, i) => { if (fx(v) != null && idx.has(dates[i])) line.push({ t: dates[i], v }) })
      if (line.length > 1) out.series.push({ key, name, pts: line, color: sty.color, width: sty.width, opacity: sty.alpha })
    }
  }
  return out
}

/** r19 B3: what an S/R tag adds after its price: POC / VP when a volume shelf sits at the level (detail.shelf), W when a
 * weekly swing level joined it (detail.weekly). The ref area's own weekly levels already say W in their label. */
export function tagSuffix(m) {
  if (!m || m.area !== 'sr') return ''
  const d = m.detail || {}
  let s = ''
  if (d.shelf === 'poc') s += ' · POC'
  else if (d.shelf) s += ' · VP'
  if (d.weekly && typeof d.weekly === 'object') s += ' · W'
  return s
}

/** A pattern mark's drawing (v9, the judge's defect 3: traders draw a box or 2 lines, never zigzags):
 *   draw 'rails'  a flag / wedge / triangle (detail.lines): each boundary a STRAIGHT line from its first to its last point
 *   draw 'arc'    a cup (type bowl / detail.draw 'u'): { l, m, r } = left lip, bottom, right lip; the overlay draws the arc
 *   draw 'box'    everything else (a base, a double bottom, legs, a bracket, a past base): the rectangle from
 *                 detail.start to detail.end, detail.low to the top (max of the pivot and the drawing); an H&S (type w with
 *                 lines) keeps its neckline inside the box
 * Returns { draw, paths, arc, box } with paths in { t, p } (dates already clipped to the loaded bars). */
export function shapeGeometry(m, pts, clip = (d) => d) {
  const det = m.detail || {}
  const path = pts(det.path)
  const own = pts(m.pts)
  const lines = Array.isArray(det.lines) ? det.lines.map((l) => pts(l)).filter((l) => l.length >= 2) : []
  const straight = (l) => [l[0], l[l.length - 1]]
  if (lines.length && m.type !== 'w') return { draw: 'rails', paths: lines.map(straight), arc: null, box: null }
  const src = (m.type === 'bowl' || det.draw === 'u') ? (pts(det.bowl).length >= 3 ? pts(det.bowl) : own.length >= 3 ? own : path) : []
  if (src.length >= 3) {
    const lo = src.reduce((a, q) => (q.p < a.p ? q : a), src[0])
    return { draw: 'arc', paths: [], arc: { l: src[0], m: lo, r: src[src.length - 1] }, box: null }
  }
  const all = [...path, ...own, ...lines.flat()]
  if (all.length < 2) return { draw: 'box', paths: [], arc: null, box: null }
  const ts = all.map((q) => q.t).filter((t) => typeof t === 'string').sort()
  const t0 = typeof det.start === 'string' ? clip(det.start) : ts[0]
  const t1 = typeof det.end === 'string' ? clip(det.end) : ts[ts.length - 1]
  const ps = all.map((q) => q.p)
  const lo = Math.min(fx(det.low) != null ? det.low : Infinity, ...ps)
  const hi = Math.max(fx(det.pivot) != null ? det.pivot : -Infinity, ...ps)
  if (t0 == null || t1 == null || !(hi > lo)) return { draw: 'box', paths: [], arc: null, box: null }
  const rect = [{ t: t0, p: lo }, { t: t0, p: hi }, { t: t1, p: hi }, { t: t1, p: lo }, { t: t0, p: lo }]
  const out = [rect]
  if (m.type === 'w' && lines.length) out.push(...lines.map(straight))   // head and shoulders: the box and its neckline
  return { draw: 'box', paths: out, arc: null, box: { t0, t1, lo, hi } }
}

/** StockChart's call (`buildPlan(data, times, layers, { weekly })`): the desktop marks, plus `variant({ phone, log })` for the
 * overlay, which knows the chart's width and price-scale mode. A payload that is not v6 (the admin's old-engine compare)
 * draws nothing: there is no adapter (D9). */
export function buildPlan(payload, barTimes, layers = defaultAreas(), { weekly = false } = {}) {
  const cache = new Map()
  const variant = ({ phone = false, log = false } = {}) => {
    const key = `${phone ? 1 : 0}${log ? 1 : 0}`
    if (!cache.has(key)) cache.set(key, buildMarks(payload && payload.areas ? payload : null, barTimes, layers, { weekly, phone, log }))
    return cache.get(key)
  }
  return { ...variant({}), weekly, variant }
}

/** Kept for the host: the weekly rule (horizontals only) is applied inside buildPlan, so this returns the plan as it is. */
export function levelsOnly(plan) {
  return plan
}

/** r19 B1: a mark's breakout-day facts (detail.breakout from v6/facts.py), only when its shape is the engine's. */
export function breakoutOf(det) {
  const b = det && det.breakout
  return b && typeof b === 'object' && typeof b.d === 'string' && fx(b.close_pos) != null ? b : null
}

// ---- the now chip (roadmap item 13) --------------------------------------------------------------------------------

const ORD = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`
const r0 = (x) => Math.round(Number(x))

/** One text chip: the current base's anatomy (plan.anatomy) + "Kell: <cycle phase> · today: <candle now>".
 * "Weekly 3rd base (late stage) · 7w · 18% deep vs a 45% advance · 3T 24-11-5% · Kell: EMA crossback · today: Inside day".
 * Empty when the payload has none of them. Facts only: no score, no odds. */
export function nowChip(payload) {
  if (!payload) return ''
  const parts = []
  const an = payload.plan && payload.plan.anatomy
  if (an && an.name) {
    const head = [String(an.name)]
    if (Number.isInteger(an.base_count)) head.push(`${ORD(an.base_count)} base${an.late_stage ? ' (late stage)' : ''}`)
    parts.push(head.join(' · '))
    if (fx(an.weeks) != null) parts.push(`${an.weeks >= 2 ? r0(an.weeks) : an.weeks}w`)
    if (fx(an.depth_pct) != null) {
      parts.push(fx(an.advance_pct) != null ? `${r0(an.depth_pct)}% deep vs a ${r0(an.advance_pct)}% advance` : `${r0(an.depth_pct)}% deep`)
    }
    if (Array.isArray(an.contractions) && an.contractions.length >= 2) {
      parts.push(`${an.contractions.length}T ${an.contractions.map(r0).join('-')}%`)
    }
    if (fx(an.dryup) != null && an.dryup < 0.7) parts.push('volume drying up')
  }
  // r13 fix 9: the cycle as a state ("Wedge pop 3/20 → EMA crossback, day 4"); the phase word for an older payload
  const cyc = payload.cycle_now && (payload.cycle_now.state || payload.cycle_now.phase)
  if (cyc) parts.push(`Kell: ${cyc}`)
  // r19 B1 item 11: Ants (12+ up closes of the last 15) is a now-chip word only, never ink
  const ants = payload.facts && payload.facts.ants
  if (ants && Number.isInteger(ants.up) && Number.isInteger(ants.of)) parts.push(`Ants: ${ants.up} of ${ants.of} days up`)
  const can = payload.candle_now && payload.candle_now.text
  if (can) {
    const head = String(can).split(/\.\s|:\s/)[0].replace(/\s+\d{1,2}\/\d{1,2}$/, '').replace(/\.$/, '').trim()
    if (head) parts.push(`today: ${head}`)
  }
  return scrubEP(parts.join(' · '))
}

// ---- the chart's levels: the plan card (roadmap item 2, owner ruling D1) --------------------------------------------

export const RISK_KEY = 'uct.chartIq.riskPct'
export const RISK_DEFAULT = 1.0
export const RISK_MAX = 2.0               // UCT: never more than 2% of the account on one trade (plan.MAX_RISK_PCT)
export const POSITION_MAX = 25.0          // plan.MAX_POSITION_PCT

/** A member risk % clamped to (0, 2]; anything unreadable is the 1% default. */
export function clampRisk(x) {
  const n = Number(x)
  if (!Number.isFinite(n) || n <= 0) return RISK_DEFAULT
  return Math.min(RISK_MAX, Math.round(n * 100) / 100)
}

export function loadRisk() {
  try { const raw = window.localStorage.getItem(RISK_KEY); return raw == null ? RISK_DEFAULT : clampRisk(raw) } catch { return RISK_DEFAULT }
}

export function saveRisk(x) {
  try { window.localStorage.setItem(RISK_KEY, String(clampRisk(x))) } catch { /* does not stick */ }
}

/** The UCT formula: Account Risk % = Position Size % x Stop Distance %, so Position % = Risk % / Stop % (capped). */
export function positionPct(riskPct, stopPct, cap = POSITION_MAX) {
  const r = clampRisk(riskPct), s = Number(stopPct)
  if (!(s > 0)) return { pct: cap, capped: true }
  const raw = (100 * r) / s
  return { pct: Math.round(Math.min(cap, raw) * 10) / 10, capped: raw >= cap }
}

const pct1 = (x) => `${(Math.round(Number(x) * 10) / 10).toFixed(1)}%`
const atr1 = (x) => (fx(x) != null ? `${(Math.round(x * 10) / 10).toFixed(1)} ATR` : '')
const SOURCE_WORDS = { pivot: 'pivot', 'day high': 'day high', setup: 'setup', 'trigger level': 'prior-day high', candle: 'candle',
  avwap: 'AVWAP reclaim' }

/** The card's rows for one plan at one member risk %. Pure. { title, none, rows: [{ k, v, note, warn }], foot }.
 * "no trigger" when there is none: never an invented level. No odds, no win rates, no targets. */
export function planRows(plan, riskPct = RISK_DEFAULT) {
  const out = { title: "The chart's levels", none: null, rows: [], foot: 'Education only, not advice.' }
  if (!plan) return out
  // the ATR / ADR numbers themselves live on the context strip (D3); the card says each stop in ATR
  if (plan.status !== 'trigger' || !plan.trigger) {
    out.none = plan.note || 'no trigger'
    return out
  }
  const t = plan.trigger
  out.rows.push({ k: 'Trigger', v: px(t.price), note: `${t.label || SOURCE_WORDS[t.source] || ''}${t.state === 'fired' ? ', fired' : ''}`.trim() })
  if (plan.fails_below) out.rows.push({ k: 'Fails below', v: px(plan.fails_below.price), note: 'a close under it' })
  for (const s of plan.stops || []) {
    const pos = positionPct(riskPct, s.pct, plan.max_position_pct || POSITION_MAX)
    const tight = s.kind === 'tight'
    out.rows.push({ k: tight ? 'Tight stop' : 'Structure stop', v: px(s.price),
      note: `${pct1(s.pct)}${s.atr != null ? ` · ${atr1(s.atr)}` : ''} · ${s.why}`,
      warn: tight && s.over_atr ? 'over 1 ATR from the trigger: the entry is the problem' : null })
    out.rows.push({ k: tight ? 'Size (tight)' : 'Size (structure)',
      v: `${pos.pct.toFixed(1)}% of the account`, note: `at ${clampRisk(riskPct)}% risk${pos.capped ? `, capped at ${POSITION_MAX}%` : ''}` })
  }
  // r15 H4: a trigger whose nearest low is within noise of it and has no structural low under it: no stop, no size
  if (plan.stop_note) out.rows.push({ k: 'Stop', v: '—', note: plan.stop_note, warn: 'no size without a valid stop' })
  if (plan.structure_note) out.rows.push({ k: 'Structure stop', v: '—', note: plan.structure_note })
  if (plan.room) {
    // r15 H13: a room smaller than the risk is said, never left as a bare number
    const short = plan.room.warn === true || (plan.room.vs_stop != null && plan.room.vs_stop < 1)
    out.rows.push({ k: 'Room', v: pct1(plan.room.pct),
      note: `to ${plan.room.why}${plan.room.vs_stop != null ? ` · ${(Math.round(plan.room.vs_stop * 10) / 10).toFixed(1)}x the tight stop` : ''}`,
      warn: short ? (plan.room_note || 'the room is smaller than the risk') : null })
  } else if (plan.room_note) {
    out.rows.push({ k: 'Room', v: '—', note: plan.room_note })
  }
  return out
}
