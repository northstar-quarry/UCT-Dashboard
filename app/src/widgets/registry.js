// WIDGET REGISTRY — the single source of truth for workspace widget metadata.
//
// Before this file, adding a widget type meant FOUR coordinated edits across
// parallel tables (WIDGET_DEFAULTS / WIDGET_TYPES / WIDGET_LABELS in
// ChartsWorkspace.jsx, the WidgetBody switch + TYPE_LABEL in WidgetHost.jsx,
// WIDGET_TAB_* in widgetTabs.js) plus two more copies nobody remembered
// (WidgetHost's themeFollow array, MobileWorkspace's own label map). Those
// sites now DERIVE from this registry; the characterization pins live in
// ./registry.test.js.
//
// This module is deliberately METADATA-ONLY — no component imports, no host
// imports, no CSS — so any surface (the /charts workspace, the journal
// notebook, a mobile shell) can read it without pulling widget code into its
// bundle. Hosts bind ids to components themselves: the /charts binding map is
// WORKSPACE_WIDGETS in pages/charts/WidgetHost.jsx (its shape is pinned by the
// same test file so an id added here without a binding fails loudly).
//
// Adding a widget type = one entry here + one binding line in the host(s).
//
// ── Metadata fields ─────────────────────────────────────────────────────────
// - labels.header  — widget frame header + mobile tab strip wording
// - labels.menu    — "+ Add Widget" menu AND the add-as-tab menu wording
//                    (the two menus have always shared wording; if they ever
//                    need to diverge, add a labels.tabMenu and derive both)
// - labels.tab     — the compact tab CHIP (optionsflow shortens to 'Flow')
// - defaults       — react-grid-layout units, 24-col grid. themes minW is 2 so
//                    the widget can still go narrow, but the reachable middle
//                    size (3 units = 1.5 old cols) is the "in between" the
//                    too-thin and the good size.
// - menus.workspace / menus.tab — membership in the two add menus.
//                    'periodsort' is intentionally in NEITHER: it's reachable
//                    only from Tools → Custom-Period Sort (dock / add-as-tab).
//                    It stays registered so docked instances render.
// - menus.mobile   — membership in the phone shell's add menu (the types
//                    that are usable at 375px; MobileChartsApp's More sheet).
// - menus.journal  — offered by the notebook's slash menu / insert palette.
//                    Chart only: it's the type whose params are TYPEABLE
//                    (symbol + tf). Every other live-rendering type embeds
//                    through its widget's Send-to-Journal door instead — a
//                    capture needs the widget's on-screen state/payload,
//                    which a slash command has no way to supply.
// - captureOnly    — (G-040) a Notebook capture kind with NO workspace widget:
//                    bound only by the journal host (EMBED_COMPONENTS), offered
//                    by no menu, held by no board. registerPanel refuses one
//                    that any menu offers.
// - themeFollow    — when uncustomized, the widget chrome re-flips to the app
//                    theme's light tokens (every type except chart, whose
//                    canvas always comes from its own settings blob).
//
// ── Params layer (journal embeds) ───────────────────────────────────────────
// - paramsSchema   — (`live: true` on a field = the mounted widget reads it back from `opts`, so UCT Agent's
//                    widget.setOption may write it; `clears` = opts keys its control resets with it;
//                    agent/settingsLiveness.test.js proves the read, both ways)
//                    declarative field descriptors for the widget's FROZEN
//                    params: what an embedded snapshot stores in the notebook
//                    doc and re-renders from. Types: 'symbol' | 'tf' | 'ts' |
//                    'string' | 'number' | 'boolean' | 'enum' (options) |
//                    'json'. Drives normalizeParams / validateParams / slash-
//                    command arg parsing / config UI. Keep keys STABLE — every
//                    stored notebook doc carries them verbatim.
//                    ⭐ Params always carry RESOLVED values: the materialized
//                    group symbol (never a color-group letter) and the fully
//                    MERGED settings blob (never a null opts.settings that
//                    would re-resolve from a global pref and repaint a March
//                    entry when the user re-themes in April).
// - plainText      — (params) => the search-index line for this embed. Feeds
//                    BOTH plain-text serializers (client extractPlainText and
//                    the server's extract_plain_text — the server branch is
//                    what makes embeds findable in notebook search).
// - reconstructable— boolean | (params) => boolean. Whether a months-old
//                    snapshot can re-render from data instead of its stored
//                    image. Three regimes — READ EACH ENTRY, don't trust a
//                    roster typed here (an earlier version of this comment
//                    named four payload types while eight shipped):
//                    · re-fetch: chart (per-timeframe, CHART_TF_CEILING_DAYS)
//                      and calendar (date-parameterized endpoints).
//                    · payload freeze (owner-approved): reconstructable is a
//                      fn over the entry's captured rows/payload — the frozen
//                      data renders verbatim forever.
//                    · image-only (literal false): a first-class verdict, not
//                      a failure — point-in-time views whose PNG is the
//                      honest capture.
// - liveCapable    — whether mode:'live' embeds may mount this widget live in
//                    the journal (v1: chart only — every other widget's data
//                    hooks would open polls/streams inside a note).
//
// The spec's captureParams(instance) concept is split in two: mounted widgets
// expose a live "what am I looking at" read-out (the chart registers
// getCaptureState() on the workspace's chartApiById; other widgets follow in
// the insertion-workflow phase), and normalizeParams() below is the shared
// normalizer that turns that loose read-out into schema-shaped frozen params.

import { releasedTypes, captureEnabled } from './captureRelease'

// ⚠️ DELIBERATE MIRROR of the server's intraday fetch ceilings —
// api/services/bars_fetch.py:684 `max_lookback` — the authority on how far
// back each intraday timeframe can be fetched. If the server WIDENS a
// ceiling, this mirror only under-promises (an embed shows its archived image
// where a live re-render had become possible); it can never break an entry.
// Daily/weekly/monthly are effectively unbounded (30y + yfinance to IPO).

const CHART_TF_CEILING_DAYS = { 1: 60, 5: 365, 15: 1000, 30: 3200, 60: 3200 }

// G-040 ruling 1: a Screener capture freezes AT MOST this many rows (ticker +
// the visible columns' values). ONE authority — the capture builder slices to
// it and the registry's own reconstructable predicate refuses anything longer.
export const SCREENER_CAPTURE_ROW_CAP = 50

// G-040 ruling 2: the three trader groups a COT capture freezes, by the rail's
// own keys (pages/cot/cotRead.js GROUPS). Mirrored here, not imported, because
// this module is metadata-only; registry.test.js pins the two lists equal.
export const COT_CAPTURE_GROUPS = Object.freeze(['commercials', 'largeSpecs', 'smallSpecs'])

// A captured Charts widget: its payload keys, whether it holds rows, and its first names for the note's search line.
const _key = (key, type, required) => (required ? { key, type, required } : { key, type })
const _keys = (type, ...keys) => keys.map((key) => _key(key, type))
const _hasRows = (r) => Array.isArray(r) && r.length > 0
const _names = (r) => (_hasRows(r) ? ` ${r.slice(0, 10).map((x) => x.sym || x.ticker || x.label).join(' ')}` : '')
// Values most entries share, written once: this file is in the Notebook's first open, where every byte is counted.
const _ON_BOARD = { workspace: true, tab: true, mobile: false, journal: false }
const _ON_BOARD_AND_PHONE = { ..._ON_BOARD, mobile: true }
const _NO_MENU = { ..._ON_BOARD, workspace: false, tab: false }
const _NARROW = { family: 'panel', fill: 'narrow' }
const _WIDE = { family: 'panel', fill: 'wide' }
const _SETTINGS = { key: 'settings', type: 'json' }
const _isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const _isIsoDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)

// Search-index text for a timeframe code. Deliberately LOCAL and minimal:
// this is what lands in body_plain for search, not a UI label (the UI keeps
// using components/chart/timeframes tfLabel).
export function tfText(tf) {
  const t = String(tf ?? 'D')
  return { 1: '1m', 5: '5m', 15: '15m', 30: '30m', 60: '1h' }[t] || t
}

// YYYYMMDD int (periodsort's wire format) → 'YYYY-MM-DD'.
function ymdText(n) {
  const s = String(n ?? '')
  return /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : s
}

// A ts param is epoch seconds (intraday) or 'YYYY-MM-DD' (daily) — the same
// dual encoding the bars store uses. → epoch seconds, or null when unreadable.
function tsToEpochSeconds(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v > 10_000_000_000 ? v / 1000 : v
  if (typeof v === 'string') {
    const ms = Date.parse(v)
    return Number.isFinite(ms) ? ms / 1000 : null
  }
  return null
}

// Chart is reconstructable per-timeframe: the anchor (params.to) must sit
// within the fetch ceiling for its tf. No anchor = renders from latest bars.
// D/W/M (and any non-numeric tf) = any horizon. Post-ship captures also fire
// a capture-time deep-fill so their history lands in the forever-store; this
// gate is the conservative render-path decision, and the render chain still
// degrades to the stored image when data comes back empty.
function chartReconstructable(params) {
  const tf = String(params?.tf ?? 'D')
  if (!/^\d+$/.test(tf)) return true
  const to = tsToEpochSeconds(params?.to)
  if (to == null) return true
  // Custom intraday tfs (2/45/240/…) fall through BOTH durability rails:
  // StockChart drops `?to=` for them and the snapshot warm can't target their
  // resample base — so an anchored custom-tf snapshot must never PROMISE a
  // re-render the rails can't serve (review finding). Archive it.
  const ceiling = CHART_TF_CEILING_DAYS[tf]
  if (ceiling === undefined) return false
  const ageDays = (Date.now() / 1000 - to) / 86400
  return ageDays <= ceiling
}

// Object.freeze is shallow — a consumer could still mutate entry.defaults and
// silently reshape every host's grid. Freeze the whole tree once at init.
function deepFreeze(obj) {
  for (const v of Object.values(obj)) {
    if (v && typeof v === 'object' && !Object.isFrozen(v)) deepFreeze(v)
  }
  return Object.freeze(obj)
}

// ── registerPanel — the ONE path every entry takes into WIDGET_REGISTRY ──────
// S1 CP3 (signed by the owner 2026-09-21, gate fingerprint fc609961a). A panel
// manifest is validated HERE, at registration, instead of at first render: today
// an entry with a typo'd param type is silently accepted and only misbehaves when
// something coerces a value of that type (`coerce`'s default branch drops it), and
// a missing label renders as `undefined` on a member's screen.
//
// Deliberately THIN and additive: it validates the three fields the registry's own
// characterization rail (registry.test.js) already treats as load-bearing — labels,
// defaults, paramsSchema — plus the menu flags, and it adds the fifth flag,
// `menus.terminal`, defaulting FALSE so no existing entry's behaviour changes. Every
// other field (placement, themeFollow, plainText, reconstructable, liveCapable)
// passes through by identity. Adding a widget type is still exactly one entry below
// + one host binding line; this is the door that entry walks through.
//
// ⛔ It does NOT mutate WIDGET_REGISTRY at runtime — the registry is a frozen
// literal by design (see deepFreeze). It RETURNS the normalized entry.

// The field types `coerce` (below) understands. Kept as data so the validator and
// the coercer cannot drift silently: registerPanel.test.js derives the `case`
// labels out of coerce's source and fails by name if this list and that switch
// ever disagree.
export const PARAM_FIELD_TYPES = Object.freeze([
  'symbol', 'tf', 'ts', 'string', 'number', 'boolean', 'enum', 'json',
])
const MENU_FLAGS = Object.freeze(['workspace', 'tab', 'mobile', 'journal'])
const _isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const _isText = (v) => typeof v === 'string' && v.trim() !== ''
const _isPositive = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0

export class PanelManifestError extends Error {
  constructor(id, problems) {
    super(`registerPanel(${JSON.stringify(id)}): ${problems.join('; ')}`)
    this.name = 'PanelManifestError'
    this.panelId = id
    this.problems = problems
  }
}

/** Every reason `manifest` would be refused — [] when it is registrable. Pure. */
export function validatePanelManifest(id, manifest) {
  const problems = []
  if (typeof id !== 'string' || !/^[A-Za-z][A-Za-z0-9]*$/.test(id)) {
    problems.push('id must be an alphanumeric identifier starting with a letter')
  }
  if (!_isPlainObject(manifest)) return [...problems, 'manifest must be an object']

  if (!_isPlainObject(manifest.labels)) {
    problems.push('labels is required')
  } else {
    for (const k of ['header', 'menu', 'tab']) {
      if (!_isText(manifest.labels[k])) problems.push(`labels.${k} must be a non-empty string`)
    }
  }

  if (!_isPlainObject(manifest.defaults)) {
    problems.push('defaults is required')
  } else {
    for (const k of ['w', 'h', 'minW', 'minH']) {
      if (!_isPositive(manifest.defaults[k])) problems.push(`defaults.${k} must be a positive number`)
    }
  }

  if (!Array.isArray(manifest.paramsSchema)) {
    problems.push('paramsSchema must be an array (empty is fine)')
  } else {
    const seen = new Set()
    manifest.paramsSchema.forEach((f, i) => {
      const at = `paramsSchema[${i}]`
      if (!_isPlainObject(f)) { problems.push(`${at} must be an object`); return }
      if (!_isText(f.key)) problems.push(`${at}.key must be a non-empty string`)
      else if (seen.has(f.key)) problems.push(`${at}.key ${JSON.stringify(f.key)} is declared twice`)
      else seen.add(f.key)
      if (!PARAM_FIELD_TYPES.includes(f.type)) {
        problems.push(`${at}.type ${JSON.stringify(f.type)} is not one of ${PARAM_FIELD_TYPES.join('|')}`)
      } else if (f.type === 'enum' && !(Array.isArray(f.options) && f.options.length > 0)) {
        problems.push(`${at} is an enum and needs a non-empty options array`)
      }
      if (f.live !== undefined && !(f.live === true && ['enum', 'boolean', 'number'].includes(f.type))) {
        problems.push(`${at}.live is true or absent, on an enum, boolean or number field`)
      }
    })
  }

  if (!_isPlainObject(manifest.menus)) {
    problems.push('menus is required')
  } else {
    for (const k of MENU_FLAGS) {
      if (typeof manifest.menus[k] !== 'boolean') problems.push(`menus.${k} must be a boolean`)
    }
    if (manifest.menus.terminal !== undefined && typeof manifest.menus.terminal !== 'boolean') {
      problems.push('menus.terminal must be a boolean when present')
    }
    // G-040 (wave 10, lane CX): a CAPTURE-ONLY definition is a Notebook capture
    // kind with no workspace widget behind it (Screener / COT / Model Book). It is
    // bound by the journal host alone, so a menu that offered it would put a panel
    // on a board that renders nothing. Refused here, at registration.
    if (manifest.captureOnly === true) {
      for (const k of [...MENU_FLAGS, 'terminal']) {
        if (manifest.menus[k] === true) problems.push(`captureOnly entry cannot be offered by menus.${k}`)
      }
    }
  }
  if (manifest.captureOnly !== undefined && typeof manifest.captureOnly !== 'boolean') {
    problems.push('captureOnly must be a boolean when present')
  }
  // Notebook P2a: a trader block is a capture-only kind the Notebook binds in
  // blocks/BlockNodeView.jsx (BLOCK_COMPONENTS), so it inherits every captureOnly refusal above.
  if (manifest.block !== undefined && manifest.block !== true) problems.push('block must be true when present')
  if (manifest.block === true && manifest.captureOnly !== true) problems.push('a block entry must be captureOnly')
  return problems
}

/** Validate `manifest` and return its normalized copy (`menus.terminal` defaulted
 *  to false); throws PanelManifestError naming every problem at once. The input is
 *  never mutated and every other field is carried by identity. */
export function registerPanel(id, given) {
  // What all but one entry answer; an entry says only where it differs (bytes in the Notebook's first open).
  const manifest = { themeFollow: true, liveCapable: false, placement: _NARROW, ...given }
  // One string: the same name in the header, the menu and the tab.
  if (typeof given?.labels === 'string') manifest.labels = { header: given.labels, menu: given.labels, tab: given.labels }
  const problems = validatePanelManifest(id, manifest)
  if (problems.length) throw new PanelManifestError(id, problems)
  return { ...manifest, menus: { ...manifest.menus, terminal: manifest.menus.terminal === true } }
}

/** The `YYYY-MM-DD` of a payload's own `asOf` (ISO UTC), as ` · as of <day>`; '' when it has none. */
function _asOfDay(p) {
  const day = typeof p?.asOf === 'string' ? p.asOf.slice(0, 10) : ''
  return _isIsoDay(day) ? ` · as of ${day}` : ''
}
/** A frozen `range` as `<from> to <to>`, or `no range` when either end is missing. */
const _rangeText = (p) => (p?.range?.from && p?.range?.to ? `${p.range.from} to ${p.range.to}` : 'no range')
/** `N name(s)` from a frozen rows array; a missing array reads as zero, never as a blank. */
function _countOf(rows, noun) {
  const n = Array.isArray(rows) ? rows.length : 0
  return `${n} ${noun}${n === 1 ? '' : 's'}`
}
/** Wave 6: a `[label: N nouns]` search line over the payload's `rows` (`l`: the lowercased label). */
const _countLine = (noun) => (p, l) => `[${l}: ${_countOf(p?.rows, noun)}]`
const _ROWS = 'rows:j! truncated:n'

const _SNAP_TYPE = { n: 'number', j: 'json', b: 'boolean', y: 'symbol' }
/** One payload field from its short form (Task 16D: first-open bytes): `key` is a string, `key:t` has
 *  type t (n number, j json, b boolean, y symbol), and a trailing `!` makes it required. A field that
 *  needs more (an enum's options) is written out as the object itself. */
function _snapField(f) {
  if (typeof f !== 'string') return f
  const [key, t = ''] = f.split(':')
  return t.endsWith('!') ? { key, type: _SNAP_TYPE[t[0]], required: true } : { key, type: _SNAP_TYPE[t] || 'string' }
}

/** A Notebook snapshot widget's manifest (Task 6): one shape, so each entry costs its payload keys
 *  and its search line only. Capture-only, in no menu, never live; `reconstructable` is true when the
 *  frozen payload carries its own `asOf`, because the embed host re-renders from params alone.
 *  `payloadSchema` is a space-separated list of short fields, or an array of them (see _snapField). */
// F2 (R58): what every snapshot payload may carry (fix-f1-report.md: the empty / failed / too-large sentence,
// the unread earnings calendar, the source sentence, the positions' price basis, the recap's clipped mistakes),
// and the request keys a member's Change writes. Kept at insert, so the frame can render them.
const _SNAP_COMMON = 'empty partial:b failed:b tooLarge:b earningsUnknown:b sourceDetail priceBasis mistakesTruncated:n list from to'.split(' ')
function snapshotManifest(label, payloadSchema, plainText) {
  return {
    labels: label,
    defaults: { w: 6, h: 8, minW: 3, minH: 4 },
    menus: _NO_MENU,
    captureOnly: true,
    paramsSchema: [
      _key('asOf', 'string', true),    // ISO UTC, stamped by the server
      _key('source', 'string'),                   // broker | manual | mixed | market
      ...[...(typeof payloadSchema === 'string' ? payloadSchema.split(' ') : payloadSchema), ..._SNAP_COMMON].map(_snapField),
      { key: 'share', type: 'boolean', default: false },   // the member's publish switch (an editor transaction)
    ],
    plainText: (p) => plainText(p, label.toLowerCase()),
    reconstructable: (p) => typeof p?.asOf === 'string',
  }
}

/** Wave 10: a dedicated kind's manifest, a snapshot kind with `settings` and `lines`; its search line is its name and
 *  the day it was taken. */
const _dedicated = (label, name, payloadSchema) => snapshotManifest(label, `settings:j lines:j ${payloadSchema}`,
  (p) => `[${name}: ${_asOfDay(p).slice(3) || 'snapshot'}]`)

/** A trader block's manifest (Notebook P2): one shape, so each entry costs its params and words only.
 *  ⛔ Rendered by blocks/BlockNodeView.jsx (BLOCK_COMPONENTS), never the embed host: not reconstructable,
 *  never live, so resolveEmbedRender's archive and live paths can never pick a block up. */
function blockManifest(label, paramsSchema, line) {
  return {
    labels: label,
    defaults: { w: 6, h: 4, minW: 3, minH: 2 },
    menus: _NO_MENU,
    captureOnly: true,
    block: true,
    paramsSchema,
    plainText: () => line,
    reconstructable: false,
  }
}

// The literal every entry is declared in. It is NOT exported: the exported
// WIDGET_REGISTRY below is what each entry becomes AFTER registerPanel has
// validated it, so a malformed entry fails when this module loads (in CI, in
// dev, in the first test that imports it) rather than on a member's screen.
const PANEL_MANIFESTS = {
  chart: {
    labels: 'Chart',
    defaults: { w: 12, h: 12, minW: 6, minH: 6 },
    // Smart-placement metadata (see pages/charts/placement/). `family` groups
    // like-with-like when auto-placing a new widget; `fill` hints wide vs narrow
    // preference. Charts cluster together and want wide, landscape space.
    placement: { family: 'chart', fill: 'wide' },
    menus: { workspace: true, tab: true, mobile: true, journal: true },
    themeFollow: false,
    paramsSchema: [
      _key('symbol', 'symbol', true),
      { key: 'tf', type: 'tf', default: 'D' },
      _key('from', 'ts'),              // visible-range start at capture
      _key('to', 'ts'),                // visible-range end = the anchor
      _SETTINGS,        // fully-MERGED chart settings blob
    ],
    plainText: (p) => `[chart: ${p.symbol} ${tfText(p.tf)}]`,
    reconstructable: chartReconstructable,
    liveCapable: true,
  },
  watchlist: {
    labels: 'Watchlist',
    defaults: { w: 6, h: 10, minW: 2, minH: 4 },
    menus: _ON_BOARD_AND_PHONE,
    paramsSchema: [
      _key('watchKey', 'string', true),  // 'flagged' | user:<id> | community:<id> | tag:<color>
      ..._keys('string', 'watchName', 'watchTab'),
      _SETTINGS,
      _key('cols', 'json'),            // column layout lives in localStorage, NOT opts — freeze it
      _key('symbols', 'json'),         // resolved membership at capture (lists mutate/delete)
      // The captured LIST as it stood (owner-approved payload freeze, panel
      // batch 3): {sym, note, price, chgPct} per row — lists mutate and
      // delete, so the payload is the only durable record. Rendered by
      // FrozenList (the live Watchlists page is a page-grade renderer — the
      // P2 disqualification).
      _key('rows', 'json'),
    ],
    plainText: (p) => `[watchlist: ${p.watchName || p.watchKey}${Array.isArray(p.symbols) ? ` — ${p.symbols.length} symbols` : ''}]`,
    reconstructable: (p) => _hasRows(p?.rows),
  },
  themes: {
    labels: { header: 'Themes', menu: 'Theme Tracker', tab: 'Themes' },
    defaults: { w: 6, h: 10, minW: 3, minH: 4 },
    menus: _ON_BOARD_AND_PHONE,
    paramsSchema: [
      { key: 'period', type: 'enum', options: ['1d', '1w', '1m', '3m', '1y', 'ytd'], default: '1d' },
      { key: 'sortDir', type: 'enum', options: ['asc', 'desc'], default: 'desc' },
      ..._keys('string', 'openTheme', 'search'),
      _key('selectedSym', 'symbol'),
      _SETTINGS,        // GLOBAL theme_tracker_settings — merged copy
      // The captured LEADERBOARD as it stood (owner-approved payload freeze,
      // panel batch 3): {sym: ETF ticker, note: theme name, chgPct: period
      // return, extraValue: top holdings} per row. The taxonomy versions
      // forward and returns have no as-of endpoint — the payload is the only
      // honest record of that day's ranking. Rendered by FrozenList.
      _key('rows', 'json'),
    ],
    plainText: (p) => `[themes: ${p.period}${p.openTheme ? ` — ${p.openTheme}` : ''}]`,
    reconstructable: (p) => _hasRows(p?.rows),
  },
  scanner: {
    labels: 'Scanner',
    // minW matches the Watchlist widget (2) so the Scanner can be narrowed to a
    // thin rail; the results table scrolls/shrinks rather than forcing a wide cell.
    defaults: { w: 8, h: 10, minW: 2, minH: 4 },
    menus: _ON_BOARD_AND_PHONE,
    paramsSchema: [
      _key('scanKey', 'string', true),   // the WIRE contract (names get re-copywritten)
      _key('scanName', 'string'),                   // display copy at capture
      _SETTINGS,
      _key('cols', 'json'),
      _key('asOf', 'string'),                       // backend ET stamp shown in the footer
      // The captured RESULT LIST (owner-approved payload freeze): ranked
      // symbols with price/±% as they stood. Rendered by FrozenList — the
      // live Watchlists-page table is a page-grade renderer (the P2
      // disqualification), so the embed renders the payload, not the page.
      _key('rows', 'json'),
    ],
    plainText: (p) => `[scanner: ${p.scanName || p.scanKey}]`,
    reconstructable: (p) => _hasRows(p?.rows),                     // scans are strictly as-of-now, no date parameter
  },
  fundamentals: {
    labels: 'Fundamentals',
    // h:4 — a short strip: the fundamentals content is a tab bar + one row of
    // quarter cards, so a taller default just adds empty space under the chart.
    defaults: { w: 8, h: 4, minW: 6, minH: 2 },
    // dock:'below-chart' — the fundamentals strip always docks under a chart when one
    // exists (a short full-width strip beneath it), not into the sidebar rail.
    placement: { family: 'panel', fill: 'wide', dock: 'below-chart' },
    menus: _ON_BOARD_AND_PHONE,
    paramsSchema: [
      _key('symbol', 'symbol', true),
      // Freeze the EFFECTIVE view — the widget silently falls annual↔quarterly
      // when a dataset is missing, and the capture must show what was shown.
      { key: 'view', type: 'enum', options: ['annual', 'quarterly', 'analyst', 'ownership'], default: 'quarterly', live: true },
      _key('company', 'string'),
      _SETTINGS,        // GLOBAL fundamentals_settings — merged copy
      // The captured table itself ({annual[], quarterly[]}) — owner-approved
      // payload freeze: reported rows are immutable and a few KB, and there
      // is no as-of endpoint, so the payload IS the only honest re-render.
      _key('data', 'json'),
    ],
    plainText: (p) => `[fundamentals: ${p.symbol} — ${String(p.view || 'quarterly').replace(/^./, c => c.toUpperCase())}]`,
    reconstructable: (p) => !!(p?.data && (p.data.annual?.length || p.data.quarterly?.length)),
  },
  breadth: {
    labels: 'Breadth',
    defaults: { w: 8, h: 10, minW: 4, minH: 4 },
    menus: _ON_BOARD,
    paramsSchema: [
      { key: 'hiddenMetrics', type: 'json', default: [] },
      { key: 'tileStyle', type: 'enum', options: ['values', 'spark', 'area', 'ghost'], default: 'values' },
      _SETTINGS,        // GLOBAL breadth_widget_settings — merged copy
      // A mid-session capture shows the LIVE intraday row, which the system
      // DISCARDS at the 4:15 collector — no endpoint can serve it back. The
      // frozen row is the only honest record of what the user saw.
      _key('row', 'json'),
      _key('series', 'json'),          // sparkline arrays for visible keys
      _key('updated', 'string'),
    ],
    plainText: (p) => `[breadth: heatmap${p.updated ? ` — ${p.updated}` : ''}]`,
    // Owner-approved payload freeze: the row (and per-metric spark series)
    // render the captured heat-map verbatim — including a mid-session live
    // row the 4:15 collector discards, which exists nowhere else.
    reconstructable: (p) => !!(p?.row && typeof p.row === 'object'),
  },
  indexes: {
    labels: 'Indexes',
    defaults: { w: 6, h: 6, minW: 3, minH: 3 },
    menus: _ON_BOARD,
    paramsSchema: [
      { key: 'hiddenSymbols', type: 'json', default: [] },
      // The captured READINGS as they stood: {sym, price, chg} per index.
      // ⛔ The tint is NOT stored beside them — direction derives from `chg`
      // in one shared helper, so a frozen row's colour can never disagree
      // with its own number (lesson_a_second_authority_over_one_value).
      _key('rows', 'json'),
      _key('updated', 'string'),        // ET clock at capture
    ],
    plainText: (p) => {
      const rows = Array.isArray(p?.rows) ? p.rows : []
      const body = rows.length
        ? rows.map(r => [r?.sym, r?.price, r?.chg].filter(Boolean).join(' ')).join(' · ')
        : 'no readings'
      return `[indexes: ${body}${p?.updated ? ` — ${p.updated}` : ''}]`
    },
    // ⛔ PAYLOAD FREEZE, and the test the architecture doc sets is failed
    // squarely: `/api/snapshot` answers ONE question — "what are the indexes
    // right now" — and accepts no date. Nothing in this app can return SPY's
    // level as it stood at 1:26 PM on a past Thursday. The daily bar store is
    // date-addressable but answers a DIFFERENT question (that session's
    // CLOSE), and a member who captured an intraday reading captured it on
    // purpose. Re-fetching would quietly substitute one number for another
    // under the same caption. The frozen rows are the only honest record.
    reconstructable: (p) => _hasRows(p?.rows),
  },
  marketcontext: {
    labels: { header: 'Market Context', menu: 'Market Context', tab: 'Context' },
    defaults: { w: 5, h: 8, minW: 3, minH: 4 },
    menus: _ON_BOARD,
    paramsSchema: [
      // The captured market state: {marketPhase, exposureScore, exposureDelta,
      // breadthScore, distributionDays, pctAbove50, pctAbove200, powerTrend}.
      // ⛔ powerTrend is null BY OWNER DIRECTION (2026-04-17, "rule not yet
      // defined") and renders as an em dash. It is stored so the note records
      // that the reading was undefined at capture, not merely absent.
      _key('readings', 'json'),
      _key('wireDate', 'string'),       // the wire run the readings came from
      _key('updated', 'string'),        // ET clock at capture
      // Notebook P2a (IR-S6, IR-S11): which rows a note's stamp shows, and the stamp a note gained
      // after it was written (nothing was captured, by rule). ⛔ The options are journalBlocks.js's
      // marketcontext `fields` (S20, railed by registry.test.js).
      { key: 'fields', type: 'enum', options: ['all', 'regime', 'indexes'], default: 'all' },
      _key('uncaptured', 'boolean'),
      // R-T12-C fix round 2 (M-3): why a stamp is uncaptured. "budget" = the create-mode read ran out of
      // time; absent = "Update layout" (IR-S11). ⛔ A STRING, never an enum: an unknown future reason
      // must still validate (an enum would degrade the stamp to a placeholder).
      _key('reason', 'string'),
    ],
    plainText: (p) => {
      if (p?.uncaptured === true) return '[market context: not captured]'
      const r = (p?.readings && typeof p.readings === 'object') ? p.readings : {}
      const bits = []
      if (typeof r.regime?.value === 'string' && r.regime.value) bits.push(`regime ${r.regime.value}`)
      if (r.marketPhase) bits.push(String(r.marketPhase))
      if (r.exposureScore != null) bits.push(`exposure ${r.exposureScore}`)
      if (r.breadthScore != null) bits.push(`breadth ${r.breadthScore}`)
      return `[market context: ${bits.length ? bits.join(' · ') : 'no readings'}${p?.wireDate ? ` — ${p.wireDate}` : ''}]`
    },
    // ⛔ PAYLOAD FREEZE, and a harder case than breadth's. `/api/breadth` takes
    // no date: it serves the CURRENT wire payload only. `wire_data.json` is
    // OVERWRITTEN by each morning's run, so yesterday's exposure score and
    // market phase exist nowhere — there is no archive to query even in
    // principle. (`/api/breadth-monitor?end=` IS date-addressable, but it is a
    // DIFFERENT store — the 4:15 collector's row — whose breadth number is not
    // the wire's. Re-fetching from it would answer a similar question with a
    // different answer and call it the same reading, which is worse than
    // showing the archive.) The frozen readings are the only record. An uncaptured stamp renders
    // its sentence from params alone, never a re-fetch.
    reconstructable: (p) => p?.uncaptured === true
      || !!(p?.readings && typeof p.readings === 'object' && !Array.isArray(p.readings)),
  },
  aisearch: {
    labels: 'AI Search',
    defaults: { w: 7, h: 10, minW: 3, minH: 3 },
    menus: _ON_BOARD,
    paramsSchema: [
      // The widget already supports thread restore first-class (initialThread
      // + chrome={false}); the frozen thread is the whole capture.
      _key('thread', 'json', true),
      _SETTINGS,        // GLOBAL aisearch_settings — merged copy
    ],
    plainText: (p) => {
      const last = Array.isArray(p.thread) && p.thread.length ? p.thread[p.thread.length - 1] : null
      return last?.q ? `[ai search: "${last.q}"]` : '[ai search]'
    },
    // The captured THREAD is the params (never re-queried — re-running would
    // return a DIFFERENT answer): AiSearchEmbed re-renders the stored
    // conversation read-only via the widget's own initialThread seam.
    reconstructable: (p) => _hasRows(p?.thread),
  },
  news: {
    labels: { header: 'News', menu: 'News & Catalysts', tab: 'News' },
    defaults: { w: 6, h: 10, minW: 2, minH: 4 },
    menus: _ON_BOARD,
    paramsSchema: [
      _key('symbol', 'symbol', true),
      { key: 'filter', type: 'enum', options: ['all', 'up', 'down'], default: 'all', live: true },
      _key('company', 'string'),
      _SETTINGS,
      // The captured feed itself — owner-approved payload freeze: headlines
      // + moves as they read on capture day, rendered verbatim forever.
      _key('events', 'json'),
    ],
    plainText: (p) => `[news: ${p.symbol}${p.filter && p.filter !== 'all' ? ` · ${p.filter}` : ''}]`,
    reconstructable: (p) => _hasRows(p?.events),
  },

  notebook: {
    labels: 'Notebook',
    defaults: { w: 5, h: 11, minW: 3, minH: 5 },
    menus: _ON_BOARD,
    // Per-widget nav (selected folder + open note) + appearance; no symbol.
    paramsSchema: [
      ..._keys('string', 'folderId', 'noteId'),
      _SETTINGS,
    ],
    plainText: () => '[notebook]',
    reconstructable: false,
  },
  profile: {
    labels: { header: 'Profile', menu: 'Stock Profile', tab: 'Profile' },
    defaults: { w: 6, h: 12, minW: 3, minH: 5 },
    menus: _ON_BOARD,
    paramsSchema: [
      _key('symbol', 'symbol', true),
      _key('company', 'string'),
      _key('statYear', 'number'),      // "<year> Gain" reads the ambient clock — freeze it
      ..._keys('json', 'stats', 'earnings', 'profile', 'fund', 'peers', 'asof'),
      _SETTINGS,
    ],
    plainText: (p) => `[profile: ${p.symbol}${p.company ? ` — ${p.company}` : ''}]`,
    reconstructable: (p) => !!p?.stats || !!p?.profile || _hasRows(p?.earnings),   // YTD stats have no as-of parameter
  },
  alerts: {
    labels: 'Alerts',
    defaults: { w: 6, h: 10, minW: 2, minH: 4 },
    menus: _ON_BOARD,
    paramsSchema: [
      // The payload IS the params: the user's mutable alert list × the live
      // price at that instant. levelAtCapture/priceAtCapture per row are
      // mandatory or the above/below badges render blank/wrong later.
      { key: 'alerts', type: 'json', default: [] },
      _SETTINGS,
    ],
    plainText: (p) => `[alerts: ${Array.isArray(p.alerts) ? p.alerts.length : 0} price alerts]`,
    // Owner-approved payload freeze: the captured list (with levelAtCapture/
    // priceAtCapture per row) renders verbatim — deleted alerts are gone from
    // the server, so the embed is the only durable record of the list.
    reconstructable: (p) => _hasRows(p?.alerts),
  },
  calendar: {
    // Owner 2026-11-13: the widget is called "Calendar" (the /terminal PAGE keeps "UCT Terminal").
    labels: 'Calendar',
    // agentLabels: UCT Agent's routing reads widget NAMES to decide which widget a request
    // means, so it keeps the old names until its routing corpus is re-tuned for "Calendar"
    // (a reviewed Agent change, like PICKER_ONLY_WIDGETS). Members never see these.
    agentLabels: { header: 'UCT Terminal', menu: 'UCT Terminal', tab: 'Terminal' },
    defaults: { w: 6, h: 10, minW: 2, minH: 4 },
    menus: _ON_BOARD,
    paramsSchema: [
      // The widget renders ONE DAY (the week is only the fetch granularity).
      _key('date', 'string', true),       // 'YYYY-MM-DD'
      { key: 'econStars', type: 'number', default: 3, min: 1, max: 3, integer: true, live: true },   // the widget's own [1, 2, 3] (CalendarWidget)
      _key('selectedSym', 'symbol'),
      { key: 'tbdOpen', type: 'boolean', default: false },
      _key('sections', 'json'),        // {bmo,amc} × {sortBy,sortDir,showAll} — child-local state, lifted at capture
      _SETTINGS,
    ],
    plainText: (p) => `[calendar: ${p.date}]`,
    // The calendar endpoints are date-parameterized + backfilled, so a
    // captured day re-renders live at any horizon (CalendarEmbed mounts the
    // real widget under the frozen workspace host with the date restored).
    // Residuals accepted: section sort state + live-mcap ordering.
    reconstructable: true,
    // ⛔ ...but ONLY BACKWARD. The sentence above is true about the ENDPOINTS
    // and false about the MEMBER. Re-rendering a day the member captured
    // BEFORE it happened replaces what they were looking at (an expectation:
    // "NVDA reports Thursday") with what later became true (the actual
    // result) — inside research they wrote as a pre-event note. `asOfDay`
    // declares the DAY this capture is ABOUT, so the render path can ask
    // whether that day's outcomes were knowable when the member captured it.
    // Day precision is the honest precision: `date` is 'YYYY-MM-DD' and the
    // widget renders one ET session, so no finer claim is available here.
    asOfDay: (p) => (typeof p?.date === 'string' ? p.date : null),
  },
  optionsflow: {
    labels: { header: 'Options Flow', menu: 'Options Flow', tab: 'Flow' },
    defaults: { w: 8, h: 12, minW: 4, minH: 5 },
    placement: _WIDE,
    menus: _ON_BOARD,
    paramsSchema: [
      { key: 'lead', type: 'enum', options: ['tape', 'biggest', 'sentiment'], default: 'tape', live: true },
      { key: 'scope', type: 'enum', options: ['market', 'symbol'], default: 'market', live: true },
      _key('symbol', 'symbol'),        // only meaningful when scope==='symbol'
      _key('filters', 'json'),         // {minPrem, cp, type, dir}
      ..._keys('json', 'rows', 'split', 'asof'),
      _SETTINGS,
    ],
    plainText: (p) => `[flow: ${p.scope === 'symbol' && p.symbol ? p.symbol : 'market'} · ${p.lead}${_names(p.rows)}]`,
    reconstructable: (p) => _hasRows(p?.rows),  // flow at a past instant is not replayable: the captured rows are
  },
  periodsort: {
    // ~fits Flag·Symbol·%·Industry with no blank filler
    labels: 'Period Sort',
    defaults: { w: 6, h: 12, minW: 3, minH: 5 },
    menus: _NO_MENU,
    paramsSchema: [
      _key('start', 'number', true),      // YYYYMMDD int (the widget's wire format)
      _key('end', 'number', true),        // YYYYMMDD int
      { key: 'group', type: 'enum', options: ['theme', 'sector', 'industry'], live: true },
      _SETTINGS,
      _key('colCfg', 'json'),          // session-only ephemeral columns — freeze or lose them
      ..._keys('json', 'title', 'asof', 'total', 'rows'),
    ],
    plainText: (p) => `[periodsort: ${ymdText(p.start)} → ${ymdText(p.end)}${p.group ? ` · ${p.group}` : ''}${_names(p.rows)}]`,
    reconstructable: (p) => _hasRows(p?.rows),  // the captured ranking; the widget's own renderer is the Watchlists page
  },
  nhnl: {
    // First "Situational Awareness" tool: live intraday New-High / New-Low
    // twin-panel scanner. Wants width (two columns) and height (event logs).
    labels: { header: 'New Highs / Lows', menu: 'New Highs / Lows', tab: 'NH / NL' },
    defaults: { w: 8, h: 12, minW: 3, minH: 5 },
    placement: _WIDE,
    menus: _ON_BOARD,
    paramsSchema: [
      { key: 'minPrice', type: 'number', default: 0 },
      { key: 'minCount', type: 'number', default: 1, min: 1, max: 260, integer: true },  // StockChart buildFutureWhitespace: Math.min(260, Math.max(1, n))
      _SETTINGS,
      ..._keys('json', 'label', 'group', 'value', 'window', 'asof', 'highs_total', 'lows_total', 'highs', 'lows'),
    ],
    plainText: (p) => `[new highs / lows${p?.highs ? `: ${p.highs_total} highs${_names(p.highs)} · ${p.lows_total} lows${_names(p.lows)}` : ''}]`,
    reconstructable: (p) => _hasRows(p?.highs) || _hasRows(p?.lows),   // a live event stream is not replayable
  },
  nhnlPulse: {
    // "H/L Pulse": the live New-Highs-vs-New-Lows line chart companion to the
    // scanner. Wants width for the time axis; less height than the scanner.
    labels: 'H/L Pulse',
    defaults: { w: 6, h: 8, minW: 3, minH: 4 },
    placement: _WIDE,
    menus: _ON_BOARD,
    paramsSchema: [
      _SETTINGS,
      ..._keys('json', 'window', 'asof', 'series', 'stats'),
    ],
    plainText: () => '[h/l pulse]',
    reconstructable: (p) => _hasRows(p?.series),   // the server keeps ~4 hours of it
  },
  volumescan: {
    // "Volume Surge": live relative-volume leaderboard (sustained volume spike +
    // real price move). A single tall ranked list — just two short columns (Symbol ·
    // RVOL), so minW is 2 (like the Watchlist) — it can be dragged very thin.
    labels: { header: 'Volume Surge', menu: 'Volume Surge', tab: 'Volume' },
    defaults: { w: 6, h: 12, minW: 2, minH: 5 },
    menus: _ON_BOARD,
    paramsSchema: [
      { key: 'minRvol', type: 'number', default: 2 },
      { key: 'minMove', type: 'number', default: 0.25 },
      _key('minDollarK', 'number'),   // $-vol/min floor ($thousands); blank = session-aware auto
      { key: 'showLogos', type: 'boolean', default: false, live: true },   // company logos next to tickers (off by default)
      _SETTINGS,
      ..._keys('json', 'listName', 'window', 'asof', 'total', 'rows'),
    ],
    plainText: (p) => `[volume surge${_names(p?.rows)}]`,
    reconstructable: (p) => _hasRows(p?.rows),  // a live surge leaderboard is not replayable
  },
  scatter: {
    // "Market Map": a scatter/bubble chart of a whole universe on user-chosen
    // X/Y (+ size) axes. Wants width AND height — it's an analysis canvas, not a
    // rail; big default so the point cloud + labels have room.
    labels: { header: 'Market Map', menu: 'Market Map', tab: 'Map' },
    defaults: { w: 10, h: 12, minW: 5, minH: 6 },
    placement: { family: 'chart', fill: 'wide' },
    menus: _ON_BOARD,
    paramsSchema: [
      { key: 'source', type: 'string', default: 'index' },   // universe descriptor
      { key: 'value', type: 'string', default: 'sp500' },
      { key: 'xKey', type: 'string', default: 'rvol' },
      { key: 'yKey', type: 'string', default: 'chg_today' },
      _key('sizeKey', 'string'),                    // '' = uniform dots
      _SETTINGS,
      ..._keys('json', 'label', 'xMeta', 'yMeta', 'sizeLabel', 'labelMode', 'asof', 'total', 'points'),
    ],
    plainText: (p) => `[market map: ${p.value || p.source || 'market'} — ${p.yKey || 'y'} vs ${p.xKey || 'x'}]`,
    reconstructable: (p) => _hasRows(p?.points),   // a live market map is not replayable
  },

  indicators: {
    // "My Indicators" (2026-12-28): the member's own saved indicators (and UCT's) as a panel of their newest values for
    // the board's symbol, outside a chart. Its rows are the server's indicator-column cells (the Screener's and the
    // Watchlist's), so it computes nothing. `keys` is the list of outputs, in the member's order. No Notebook capture
    // (the values are the member's own and move every close); offered to members, not to UCT Agent's widget.add
    // (PICKER_ONLY_WIDGETS below: that list is a separate reviewed contract).
    labels: { header: 'My Indicators', menu: 'My Indicators', tab: 'Indicators' },
    defaults: { w: 5, h: 9, minW: 3, minH: 4 },
    menus: _ON_BOARD,
    paramsSchema: [
      _key('symbol', 'symbol'),
      _key('keys', 'json'),
      _SETTINGS,
    ],
    plainText: (p) => `[my indicators${p.symbol ? `: ${p.symbol}` : ''}]`,
    reconstructable: false,                     // the member's own values on the newest close: not replayable
  },

  portfolio: {
    // The member's accounts on the board (2026-12-30): value, open positions, P&L calendar, activity and risk, from the
    // Journal. `pf` = this widget's own choices (tab, accounts, columns, what is hidden). No Notebook capture (it is the
    // member's money, and live); offered to members, not to UCT Agent's widget.add (PICKER_ONLY_WIDGETS below).
    labels: { header: 'Portfolio', menu: 'Portfolio', tab: 'Portfolio' },
    defaults: { w: 8, h: 12, minW: 4, minH: 5 },
    menus: _ON_BOARD,
    paramsSchema: [
      _key('pf', 'json'),
      _SETTINGS,
    ],
    plainText: () => '[portfolio]',
    reconstructable: false,
  },

  tradeExchangeNews: {
    // "News": the Trade Exchange breaking-news feed (one shared, seq-ordered stream
    // for every instance). NOT the per-stock `news` (News & Catalysts) widget, which
    // stays registered with all its dependants. Released to every SIGNED-IN user
    // (owner, 2026-10-30; the server routes need a session, never admin): offered in
    // the workspace and add-tab menus to every member. ⛔ Never re-add it to
    // captureRelease's UNRELEASED_CAPTURE_WIDGETS -- that list hides a widget from
    // every member's menus. No Notebook capture: `menus.journal` is false.
    labels: 'News',
    defaults: { w: 4, h: 10, minW: 2, minH: 4 },
    menus: _ON_BOARD,
    paramsSchema: [
      _SETTINGS,
      { key: 'follow', type: 'boolean', default: true, live: true },
      { key: 'linked', type: 'boolean', default: false, live: true, clears: ['presetId'] },
      _key('watchlistId', 'string'),
      // UCT News V2: the Saved Headlines view (the toolbar bookmark) and its filters.
      ..._keys('string', 'view', 'collection', 'ticker', 'sort'),
    ],
    plainText: () => '[news: Trade Exchange headlines]',
    reconstructable: false,                     // a live feed at a past instant is not replayable here
  },
  researchLibrary: {
    // ⛔ RETIRED from every menu (UCT News V2): Saved Headlines now lives INSIDE UCT News
    // (`tradeExchangeNews`, the toolbar bookmark). The id stays registered so a Research
    // Library already placed in a member's saved layout still opens: WidgetHost renders it
    // as UCT News on its Saved Headlines view, reading the same opts (collection / ticker /
    // sort). Nothing is rewritten or dropped; the member's bookmarks, notes and collections
    // live server-side (library.py) and are untouched. Still in PICKER_ONLY_WIDGETS, so UCT
    // Agent's lists and golden manifest are exactly as they were.
    labels: { header: 'UCT News', menu: 'Research Library', tab: 'News' },
    defaults: { w: 4, h: 10, minW: 2, minH: 4 },
    menus: _NO_MENU,
    paramsSchema: [
      _SETTINGS,
      ..._keys('string', 'collection', 'ticker', 'from', 'to', 'sort', 'view'),
      { key: 'follow', type: 'boolean', default: true, live: true },
      { key: 'linked', type: 'boolean', default: false, live: true, clears: ['presetId'] },
      _key('watchlistId', 'string'),
    ],
    plainText: () => '[library: saved UCT News headlines]',
    reconstructable: false,                     // personal, server-side state
  },

  // ── G-040 (wave 10, lane CX): the three trader-specific capture doors ───────
  // Rulings: docs/notebook/future-internal-capture-expansion.md (controller,
  // owner-delegated, 2026-10-01). ⛔ CAPTURE-ONLY: none of these is a workspace
  // widget. They exist so a capture from the Screener page, the COT tab's
  // positioning rail and the Model Book can store `widgetId` + `params` and
  // re-render through the Notebook's EMBED_COMPONENTS — which is why every menu
  // flag is false and WidgetHost binds none of them (registry.test.js pins both).
  screener: {
    labels: 'Screener',
    defaults: { w: 6, h: 10, minW: 3, minH: 4 },
    menus: _NO_MENU,
    captureOnly: true,
    paramsSchema: [
      // Ruling 1: a FROZEN SNAPSHOT of the result set as the member saw it. It
      // never re-runs on open — "Run this scan now" is a NEW run, labelled so.
      _key('name', 'string', true),       // the screen's name as shown
      _key('criteria', 'json'),                     // [string] — the definition as text (the chips)
      _key('spec', 'json'),                         // the definition itself, for "Run this scan now"
      _key('asOf', 'string', true),       // the data's own as-of, as the Screener states it
      _key('columns', 'json', true),      // [{key, label}] — the columns shown
      _key('rows', 'json', true),         // [{ticker, cells:[string]}] — ≤ SCREENER_CAPTURE_ROW_CAP
      _key('total', 'number', true),      // the total match count
      _key('coverage', 'json'),                     // [{label, coverage}] — CoverageLine's four counts
    ],
    // ⭐ THE TICKERS ARE IN THE SEARCH LINE. Ruling 1 freezes up to 50 rows, and a
    // member searching their notes for a ticker must find the screen it was in.
    plainText: (p) => {
      const rows = Array.isArray(p?.rows) ? p.rows : []
      const tickers = rows.map((r) => r?.ticker).filter((t) => typeof t === 'string' && t)
      const total = Number.isFinite(p?.total) ? p.total : 0
      return `[screener: ${p?.name || 'screen'} — ${total} ${total === 1 ? 'match' : 'matches'}`
        + `${tickers.length ? ` · ${tickers.join(' ')}` : ''}${p?.asOf ? ` — as of ${p.asOf}` : ''}]`
    },
    // ⛔ PAYLOAD FREEZE, zero rows included: a screen that matched nothing is a
    // fact the capture carries honestly (ruling 1), never a placeholder chip.
    reconstructable: (p) => Array.isArray(p?.rows) && p.rows.length <= SCREENER_CAPTURE_ROW_CAP
      && Array.isArray(p?.columns) && p.columns.length > 0
      && typeof p?.total === 'number' && Number.isFinite(p.total) && p.total >= 0,
  },
  // A picture card (visualCapture.js): `view` picks the drawing, `data` is its finished figures.
  visual: {
    labels: 'Picture',
    defaults: { w: 6, h: 8, minW: 3, minH: 4 },
    menus: _NO_MENU,
    captureOnly: true,
    paramsSchema: [..._keys('string', 'view', 'title', 'day', 'clock'), _key('data', 'json', true)],
    plainText: (p) => `[picture: ${p?.title || 'market'}${p?.day ? ` ${p.day}` : ''}]`,
    reconstructable: (p) => _isRecord(p?.data),
  },
  cot: {
    labels: { header: 'COT Positioning', menu: 'COT Positioning', tab: 'COT' },
    defaults: { w: 5, h: 8, minW: 3, minH: 4 },
    menus: _NO_MENU,
    captureOnly: true,
    paramsSchema: [
      // ⛔ `market`, NEVER `symbol`. A CFTC code ('ES', 'CL') is not an equity
      // ticker, and `notes._sync_note_sidecars` files any `params.symbol` into
      // j2_note_embeds as one — 'ES' would become Eversource.
      _key('market', 'string', true),
      _key('marketName', 'string'),
      _key('reportDate', 'string', true), // 'YYYY-MM-DD' — the report week shown
      // {commercials|largeSpecs|smallSpecs: {net, wow, index}} — ruling 2's figures.
      _key('groups', 'json', true),
      _key('openInterest', 'json'),                 // {value, wow, index}
      _key('bias', 'json'),                         // the rail's contrarian-bias verdict, as shown
      _key('crowding', 'json'),                     // the rail's crowding verdict, as shown
    ],
    plainText: (p) => {
      const verdicts = [p?.bias?.label, p?.crowding?.label].filter((s) => typeof s === 'string' && s)
      return `[cot: ${p?.market || 'market'}${p?.marketName ? ` ${p.marketName}` : ''}`
        + ` — report week ${p?.reportDate || 'unknown'}${verdicts.length ? ` · ${verdicts.join(' · ')}` : ''}]`
    },
    // ⛔ PAYLOAD FREEZE (ruling 2). CFTC revises its data, so a re-fetch can
    // silently disagree with what the member saw; the frozen figures are the record.
    reconstructable: (p) => _isIsoDay(p?.reportDate) && _isRecord(p?.groups)
      && COT_CAPTURE_GROUPS.every((k) => _isRecord(p.groups[k])),
  },
  modelbook: {
    labels: 'Model Book',
    defaults: { w: 6, h: 8, minW: 3, minH: 4 },
    menus: _NO_MENU,
    captureOnly: true,
    paramsSchema: [
      // Ruling 3: a REFERENCE to the canonical stock (year + symbol) and, if one
      // was selected, the setup. It re-renders from the Model Book store.
      _key('year', 'number', true),
      _key('symbol', 'symbol', true),
      _key('setupId', 'number'),                    // the setup row selected at capture
      _key('setupType', 'string'),                  // …and its canonical identity, for a re-keyed row
      _key('setupDate', 'string'),                  // label_date, 'YYYY-MM-DD'
      _key('title', 'string'),                      // the captured title — the tombstone's words
      _key('annotation', 'string'),                 // the member's own words, typed at capture
    ],
    plainText: (p) => {
      const setup = [p?.setupType, p?.setupDate].filter(Boolean).join(' ')
      return `[model book: ${p?.symbol || '?'} ${p?.year ?? ''}${setup ? ` — ${setup}` : ''}`
        + `${p?.annotation ? ` — ${p.annotation}` : ''}]`
    },
    // A reference to curated, static data: re-rendered from the store, with a
    // tombstone when the entry is gone (ModelBookEmbed) — never an error.
    reconstructable: (p) => Number.isInteger(p?.year) && typeof p?.symbol === 'string' && p.symbol !== '',
  },
  // UCT News V2: "Send to Notebook" on a Trade Exchange headline (lib/tradeExchangeNewsNotebook.js
  // -> sendCaptureToJournal). A FROZEN reference: the headline verbatim, UCT's receipt time, the
  // source, the linked tickers and the headline's permanent `eventId` (the R2 journal key) -- the
  // card re-renders from these params alone and asks nothing. Capture-only like the three above:
  // no menu offers it and WidgetHost binds none. ⛔ `tickers`, never `symbol`: a headline names
  // several, and `notes._sync_note_sidecars` would file a single `params.symbol` as THE ticker.
  tradeExchangeHeadline: {
    labels: { header: 'UCT News headline', menu: 'UCT News headline', tab: 'Headline' },
    defaults: { w: 4, h: 3, minW: 2, minH: 2 },
    menus: _NO_MENU,
    captureOnly: true,
    paramsSchema: [
      _key('eventId', 'string', true),     // the permanent archive reference
      _key('content', 'string', true),     // the headline, verbatim
      _key('receivedAtMs', 'number', true),// UCT's receipt time (Trade Exchange sends none)
      _key('source', 'string'),                      // 'Trade Exchange'
      _key('tickers', 'json'),                       // [string] the resolver linked
    ],
    plainText: (p) => {
      const tickers = Array.isArray(p?.tickers) ? p.tickers.filter((t) => typeof t === 'string' && t) : []
      return `[UCT News: ${p?.content || 'headline'}${tickers.length ? ` · ${tickers.join(' ')}` : ''}`
        + ` — ${p?.source || 'Trade Exchange'}]`
    },
    reconstructable: (p) => typeof p?.eventId === 'string' && p.eventId !== ''
      && typeof p?.content === 'string' && Number.isFinite(p?.receivedAtMs),
  },
  // ── Notebook widgets (Task 6): five SNAPSHOT kinds. ⛔ CAPTURE-ONLY and not blocks: each is
  // fetched once by its own slash item (GET /api/j2/notebook-widgets/{kind}), frozen into the
  // note's params, and rendered by the journal embed host from those params. Never a workspace
  // widget, never in a menu, never live. The keys mirror the server payloads in
  // api/services/journal_two/notebook_widgets.py; `share` is the member's own publish switch.
  // ⛔ plainText feeds search and AI context, so it names the kind, a COUNT and a DAY and nothing
  // else: no price, no P&L, no account size, no row.
  myWatchlistToday: snapshotManifest('My watchlist today',
    'listLabel rows:j! truncated:n', // rows: [{symbol, price, changePct, earningsDay}]
    (p, l) => `[${l}: ${_countOf(p?.rows, 'name')}${_asOfDay(p)}]`),
  myNamesReporting: snapshotManifest('My names reporting',
    'rows:j! truncated:n', // rows: [{symbol, day, timing, daysAway, sources, impliedMovePct}]
    (p, l) => `[${l}: ${_countOf(p?.rows, 'name')}${_asOfDay(p)}]`),
  tickerCard: snapshotManifest('Ticker card',
    'symbol:y! price:n changePct:n ma10:n ma50:n earningsDay impliedMovePct:n history:j', // history: {trades, winRate, netPnl} or null
    (p, l) => `[${l}: ${p?.symbol || 'ticker'}${_asOfDay(p)}]`),
  myPnlStats: snapshotManifest('My P&L and stats',
    'range:j! netPnl:n winRate:n avgR:n tradeCount:n equity:j', // range: {from, to}; equity: [[day, value], ...]
    (p) => `[my P&L and stats: ${_rangeText(p)}]`),
  myPositionsRisk: snapshotManifest('My open positions and risk', [
    'accountSize:n',
    { key: 'accountSizeSource', type: 'enum', options: ['member', 'default'] },
    'rows:j!', // [{positionId, symbol, side, sizePct, openPnl, stopPrice, distToStopPct, noStop}]
    'truncated:n',
  ], (p, l) => `[${l}: ${_countOf(p?.rows, 'position')}${_asOfDay(p)}]`),
  // Wave 2 (Task 13): the two review kinds. Plain text is a kind, a range or a COUNT, never a figure.
  myRulesCheck: snapshotManifest('My rules check',
    // range: {from, to}; kept: the authoritative headline (null = nothing checked); rules: [{rule, kept, total}],
    // a breakdown, not the headline
    'range:j! kept:n total:n rules:j',
    (p, l) => `[${l}: ${_rangeText(p)}]`),
  myMistakes: snapshotManifest('My recurring mistakes',
    _ROWS, // rows: [{mistake, cost30d, countNow, countPrior, trend}]
    (p, l) => `[${l}: ${Array.isArray(p?.rows) ? p.rows.length : 0}]`),
  // Wave 3 (Task 14): the two market kinds. Plain text is a kind, a COUNT or a symbol, and a day.
  marketOnMyNames: snapshotManifest('Market on my names',
    // sectorBasis: how sectorRet5d was made ('your names'); rows: [{symbol, ret5d, sector, sectorRet5d, vsSector}]
    'sectorBasis rows:j! truncated:n',
    (p, l) => `[${l}: ${_countOf(p?.rows, 'name')}${_asOfDay(p)}]`),
  tickerFlow: snapshotManifest('Options flow on a ticker',
    // bullPremium: the page's own net.bull, never re-summed; window: the served rung (Today, Last 5 sessions,
    // ...); topPrints: [{cp, strike, exp, dte, premium, volume, direction}]
    'symbol:y! bullPremium:n bearPremium:n window topPrints:j',
    (p) => `[options flow: ${p?.symbol || 'ticker'}${_asOfDay(p)}]`),
  // Wave 6 (Task 20). `tradeId` and `definitionId` are the request keys See it now re-asks with; a public page
  // never shows them (EMBED_PARAM_KEYS). Plain text is a kind, a count, a month or a day, never a figure.
  tradeRecap: snapshotManifest('Trade recap',
    // bars: [{t, o, h, l, c}] daily, entry-20 to exit+20 sessions
    'tradeId symbol:y! side entryDate exitDate entryPrice:n exitPrice:n r:n pnl:n setup holdDays:n mistakes:j bars:j',
    (p, l) => `[${l}: ${[p?.symbol, p?.side].join(' ')} · ${[p?.exitDate]}]`), // an array prints a missing value as ''
  myPnlCalendar: snapshotManifest('My P&L calendar', 'month days:j! best:j worst:j', // days: [{day, pnl}]
    (p) => `[my P&L calendar: ${[p?.month]}]`),
  mySetupEdge: snapshotManifest('My setup edge', _ROWS, // rows: [{setup, n, expectancyR, winRate, thin}]
    _countLine('setup')),
  myScreenToday: snapshotManifest('My screen today',
    // hits: [{symbol, price, changePct}]; coverage: the receipt's four counts plus withheld
    'definitionId name hits:j! coverage:j session truncated:b',
    (p, l) => `[${l}: ${p?.name || 'screen'} · ${_countOf(p?.hits, 'hit')}]`),
  roomBuzzOnMyNames: snapshotManifest('Room buzz on my names', _ROWS, // rows: [{symbol, mentions, people}]
    _countLine('name')),
  myEarningsReactions: snapshotManifest('My earnings reactions',
    // rows: [{symbol, day, epsActual, epsEst, revActual, revEst, nextDayPct}]
    'rows:j! truncated:n', _countLine('name')),
  // Wave 8 (Task 8.13): a widget the member BUILT (api/services/journal_two/widget_engine/payload.py). Its values ride
  // fixed keys (value/rows/series/points/cells: {label, label2, v1..v3, n1..n3, s1..s3, n}); `def` is the frozen plan
  // (or `defRef` when it is over 4 KB) and `range`/`accountId`/`filter` the viewer settings, all echoed by the server.
  // `range` is a plan range object ({token} or {from, to}), so it is json. `labelKind`/`label2Kind` say a label is an
  // account name (ruling R-25). ⛔ The search line names the kind, the title and a day, never a figure.
  builtWidget: snapshotManifest('Widget',
    'defId defRev:n latestRev:n def:j defRef:j title summary view sourceKey measures:j value:j compare:j compareLabel '
    + 'rows:j series:j points:j cells:j coverage:j count:n scopeLabel rangeLabel range:j accountId filter:j capped:b '
    + 'sample:b notice truncated:n footnotes:j labelKind label2Kind drawdown:j target:n targetLabel stop:j quadrants '
    // W10-R73 / walk-fix review I-1: the public hide stamped from the plan the run read (kept, never published)
    + 'publicHidden:b',
    (p) => `[widget: ${p?.title || 'widget'}${_asOfDay(p)}]`),
  // Wave 10 (Task 10.14): the seven ready-made dedicated kinds (api/services/journal_two/shelf_discipline.py,
  // shelf_compose.py), refreshed through POST /api/j2/notebook-shelf-widgets/{kind} (lib/dedicatedWidgets.js).
  // `settings` is the member's own request; the rest is the payload. ⛔ The search line is a name and a day only.
  myTiltCheck: _dedicated('Tilt check', 'tilt check',
    'windowMinutes:n after:j other:j datesOnly:n estimated:n noResult:n capped:b'),
  myRevengeClean: _dedicated('Revenge trades', 'revenge trades',
    'window:n clean:n checked:n notChecked:n notRead:n tooMany:n olderNotRead:n noTrades:n days:j flagged:j truncated:n'),
  myPlanVsActual: _dedicated('Plan vs actual', 'plan vs actual', 'available:b tradeId symbol side rows:j followedPlan:b size:j'),
  myRiskLeftToday: _dedicated('Risk left today', 'risk left today',
    'day session accounts:j openRisk:n flaggedCounted:n truncated:n positionsCapped:b'),
  myPropFirm: _dedicated('Prop-firm rules', 'prop firm rules',
    'since countingFrom accountId daily:j trailing:j flaggedCounted:n notes:j notices:j'),
  myGamePlan: _dedicated('Pre-market game plan', 'game plan', 'day wire:j reporting:j risk:j'),
  myAlertsFired: _dedicated('Alerts that fired', 'alerts that fired', 'since rows:j truncated:n capped:b'),
  // ── Notebook P2 (Tier 1, part a): trader blocks. ⛔ A block is a capture-only kind bound by the
  // Notebook alone (blocks/BlockNodeView.jsx). Its member state is `params`, written only by
  // blocks/useBlockParams.js (spec §P2 integrity rule; lib/blocks/blockDoors.test.js).
  // The enum options and defaults mirror lib/journalBlocks.js (registry.test.js S20 pins them).
  preEntryChecklist: blockManifest('Pre-entry checklist', [
    _key('setup', 'string'),
    { key: 'includeRules', type: 'enum', options: ['yes', 'no'], default: 'yes' },
    { key: 'requireAll', type: 'enum', options: ['no', 'yes'], default: 'no' },
    { key: 'checked', type: 'json', default: [] },
  ], '[pre-entry checklist]'),
  priceStamps: blockManifest('Price stamps', [
    { key: 'on', type: 'enum', options: ['no', 'yes'], default: 'no' },
  ], '[price stamps]'),
  positionSizing: blockManifest('Position sizing', [
    ..._keys('number', 'entry', 'stop'),
    { key: 'grade', type: 'enum', options: ['A', 'A+', 'B'], default: 'A' },
    _key('accountSize', 'number'),
    { key: 'regimeId', type: 'enum', options: ['green', 'amber', 'orange', 'red'] },
    _key('regimeAsOf', 'string'),
  ], '[position sizing]'),
  // Wave 10 (Task 10.20, W10-R8): the position size calculator, a live trader block (no catalog row). Params are only
  // what the member typed; the account size is read live, and the line never names a number.
  sizeCalc: blockManifest('Position size calculator', [
    _key('symbol', 'string'), _key('entry', 'number'), _key('stop', 'number'),
    _key('riskPct', 'number'), _key('accountSize', 'number'),
  ], '[position size calculator]'),
  // P2 Tier 1 (part b): capture-only blocks bound in BLOCK_COMPONENTS only (IR-B2, part b).
  myRules: blockManifest('My rules', [
    { key: 'which', type: 'enum', options: ['active', 'all'], default: 'active' },
  ], '[my rules]'),
  prepWire: blockManifest('Morning wire and exposure', [
    _key('snapshot', 'json'),
  ], '[morning wire and exposure]'),
  prepEarnings: blockManifest('Earnings for my names', [
    _key('snapshot', 'json'),
  ], '[earnings for my names]'),
  prepMovers: blockManifest('My movers', [
    _key('snapshot', 'json'),
  ], '[my movers]'),
  prepLevels: blockManifest('Key levels from my plans', [
    _key('snapshot', 'json'),
  ], '[key levels from my plans]'),
  tradeReview: blockManifest('Post-trade review', [
    _key('tradeId', 'string'),
  ], '[post-trade review]'),
  // P2 Tier 3 (R-T3-V1): strings, not enums -- the check-in has no style setting, so S20 allows no enum.
  // lib/blocks/checkinWords.js checks the levels ('1'..'5'); the plain text never names a mood.
  moodCheckIn: blockManifest('Mood and focus check-in', [
    { key: 'mood', type: 'string', default: '' },
    { key: 'focus', type: 'string', default: '' },
    { key: 'day', type: 'string', default: '' },
  ], '[mood and focus check-in]'),
  // Notebook widgets phase 2, wave 9 (Task 9.13): the routine block. Its body is live (it reads and ticks the
  // routine's day through lib/blocks/toolsApi), and its params hold only its own settings: which routine, which
  // day (`bind`: note-day | next-trading-day | week | today) and the display. The fixed line below is the
  // registry's own; the block writes the name-and-day search text explicitly (toolSearchText), at insert and on
  // each settings change, because this module imports nothing from lib/blocks.
  routine: blockManifest('Routine', [
    { key: 'routineId', type: 'string', default: '' },
    { key: 'day', type: 'string', default: '' },
    { key: 'bind', type: 'string', default: 'note-day' },
    { key: 'display', type: 'string', default: 'items' },
  ], '[routine]'),
  // Wave 9 (Task 9.14): the tracker block, the routine's twin. Live (it reads and logs the tracker's day through
  // lib/blocks/toolsApi); its params are its own settings only: which tracker, which day, and `display` (`chart` or
  // `pnl`). Its name-and-day search text is written by the block, as the routine's is.
  tracker: blockManifest('Tracker', [
    { key: 'trackerId', type: 'string', default: '' },
    { key: 'day', type: 'string', default: '' },
    { key: 'bind', type: 'string', default: 'note-day' },
    { key: 'display', type: 'string', default: 'chart' },
  ], '[tracker]'),
}

export const WIDGET_REGISTRY = deepFreeze(Object.fromEntries(
  Object.entries(PANEL_MANIFESTS).map(([id, manifest]) => [id, registerPanel(id, manifest)]),
))

// Registry ids in declaration order — this order IS the menu order.
export const WIDGET_IDS = Object.keys(WIDGET_REGISTRY)

// Derived membership views (computed once; the registry is frozen).
// -- What EXISTS (the registry's own answer, ungated) -----------------------
// These describe the catalogue. Rails about categories, catalog cards and
// params coverage read THESE, because an unreleased widget is still a widget
// and a stored embed of one must still render.
export const WORKSPACE_MENU_TYPES_ALL = WIDGET_IDS.filter(id => WIDGET_REGISTRY[id].menus.workspace)
export const TAB_MENU_TYPES_ALL = WIDGET_IDS.filter(id => WIDGET_REGISTRY[id].menus.tab)
export const MOBILE_MENU_TYPES_ALL = WIDGET_IDS.filter(id => WIDGET_REGISTRY[id].menus.mobile)
export const JOURNAL_MENU_TYPES_ALL = WIDGET_IDS.filter(id => WIDGET_REGISTRY[id].menus.journal)

// -- What this release OFFERS (the gated answer every menu surface renders) --
// [STOP] ONE gate, seven surfaces: the workspace add-menu, ChartWidget's
// add-menu, the add-tab menu, the phone sheet, the slash menu, the insert
// palette, and menuGroups() (which reads these arrays through
// _MENU_TYPE_SETS). Gating here rather than at each menu is deliberate --
// lesson_a_guard_repeated_is_a_guard_unproved: seven copies cannot be
// mutation-proved, one can.
//
// ⛔ TWO lists per surface, on purpose. WORKSPACE_PICKER_TYPES / TAB_PICKER_TYPES are
// what a MEMBER is offered (the workspace Widgets menu, ChartWidget's add-menu, the
// add-tab menu, menuGroups). WORKSPACE_MENU_TYPES / TAB_MENU_TYPES are the lists UCT
// Agent reads (widget.add and widget.addTab: types, enum, description; the host's
// fit map) and stay EXACTLY what they were before UCT News
// reached members: a widget in PICKER_ONLY_WIDGETS reaches it only where the Wave R
// capture switch is on, as before. Measured 2026-10-30 (#536): letting News into
// the Agent's list pushed widget.add's description past the 1000-character cap and
// broke the golden manifest. Releasing a widget to members is not releasing it to
// the Agent -- that is a separate, reviewed Agent change.
export const PICKER_ONLY_WIDGETS = Object.freeze(['tradeExchangeNews', 'researchLibrary', 'indicators', 'portfolio'])
// ⚰️ HIDDEN WIDGETS (owner 2026-11-13). Taken out of every MEMBER add menu on /charts
// (workspace, add-tab, phone sheet, menuGroups). UCT Agent's widget.add/addTab lists are
// NOT filtered: the Agent is admin-only, and its lists are a separate reviewed contract
// (see PICKER_ONLY_WIDGETS above). They stay REGISTERED and bound: a board that already holds one still
// renders it, a stored notebook embed still renders, and bringing one back = deleting its
// id here. Market Map, Volume Surge, H/L Pulse, Fundamentals, Stock Profile,
// News & Catalysts, AI Search.
export const HIDDEN_WIDGETS = Object.freeze(['scatter', 'volumescan', 'nhnlPulse', 'fundamentals', 'profile', 'news', 'aisearch'])
const shown = (ids) => ids.filter(id => !HIDDEN_WIDGETS.includes(id))
const agentList = (picker) => (captureEnabled() ? picker : picker.filter(id => !PICKER_ONLY_WIDGETS.includes(id)))
export const WORKSPACE_PICKER_TYPES = shown(releasedTypes(WORKSPACE_MENU_TYPES_ALL))
export const TAB_PICKER_TYPES = shown(releasedTypes(TAB_MENU_TYPES_ALL))
export const WORKSPACE_MENU_TYPES = agentList(releasedTypes(WORKSPACE_MENU_TYPES_ALL))
export const TAB_MENU_TYPES = agentList(releasedTypes(TAB_MENU_TYPES_ALL))
export const MOBILE_MENU_TYPES = shown(releasedTypes(MOBILE_MENU_TYPES_ALL))
export const JOURNAL_MENU_TYPES = releasedTypes(JOURNAL_MENU_TYPES_ALL)
export const THEME_FOLLOW_TYPES = WIDGET_IDS.filter(id => WIDGET_REGISTRY[id].themeFollow)

// ── Add-menu categories ──────────────────────────────────────────────────────
// The "Add Widget" menu is grouped by category so it stays scannable as the widget
// count grows (a flat list of 15+ is a wall of text). Membership lives HERE, in one
// ordered place, rather than a field on every entry — a new widget is slotted by
// adding its id to a category (registry.test pins that every menu widget lands in
// exactly one, so nothing silently falls out of the menu). Category order + the id
// order within each are the menu order.
export const WIDGET_CATEGORIES = [
  { key: 'charts',    label: 'Charts',                 items: ['chart', 'indicators'] },
  { key: 'lists',     label: 'Watchlists & screening', items: ['watchlist', 'portfolio', 'themes', 'scanner', 'scatter'] },
  // "Market Internals" is the home for the real-time, market-wide tools — the growing
  // NH/NL-style family. Renamed from "Breadth & Momentum" as that family expands.
  { key: 'internals', label: 'Market internals',       items: ['indexes', 'breadth', 'marketcontext', 'nhnl', 'nhnlPulse', 'volumescan'] },
  { key: 'research',  label: 'Research',               items: ['fundamentals', 'profile', 'news', 'tradeExchangeNews', 'aisearch', 'calendar', 'notebook'] },
  { key: 'flow',      label: 'Flow & alerts',          items: ['optionsflow', 'alerts'] },
]

// ── Widget catalog presentation ──────────────────────────────────────────────
// Icon (a UIcon glyph name), a one-line blurb, and `live` (a real-time feed → a
// "LIVE" tag) for the visual Widget Catalog gallery. Kept beside WIDGET_CATEGORIES
// as the menu-presentation table (not a field on every entry, mirroring the
// categories); registry.test pins that every workspace-menu widget has an entry so a
// new widget can never ship into the gallery blank. (periodsort is Tools-only → no
// card.)
export const WIDGET_CATALOG = {
  chart:        { icon: 'chart',    blurb: 'Candles, drawings, indicators & timeframes.' },
  watchlist:    { icon: 'star',     blurb: 'Your symbols with live prices & columns.' },
  portfolio:    { icon: 'dollar',   blurb: 'Your accounts, open positions, P&L and risk.', live: true },
  themes:       { icon: 'markets',  blurb: 'Theme & sector performance leaderboard.' },
  scanner:      { icon: 'screener', blurb: 'Build & run scans on your own criteria.' },
  fundamentals: { icon: 'scale',    blurb: 'Earnings, valuation & key financials.' },
  breadth:      { icon: 'breadth',  blurb: 'Market breadth & participation monitor.', live: true },
  indexes:      { icon: 'equity',   blurb: 'Index levels and the day’s move, live.', live: true },
  marketcontext:{ icon: 'compass',  blurb: 'Phase, exposure and breadth in one read.' },
  aisearch:     { icon: 'sparkle',  blurb: 'Ask the UCT Agent about any stock or the market.' },
  news:         { icon: 'wire',     blurb: 'High-impact news & catalysts per stock.' },
  tradeExchangeNews: { icon: 'wire', blurb: 'Breaking market headlines from Trade Exchange, live.', live: true },
  profile:      { icon: 'book',     blurb: 'Company profile, description & stats.' },
  alerts:       { icon: 'bell',     blurb: 'Your price alerts, updating live.' },
  calendar:     { icon: 'calendar', blurb: 'Earnings & market events for any day.' },
  optionsflow:  { icon: 'flow',     blurb: 'Live options order-flow tape.', live: true },
  nhnl:         { icon: 'wave',     blurb: 'New highs vs new lows, live by group.', live: true },
  nhnlPulse:    { icon: 'bolt',     blurb: 'Real-time high/low momentum pulse.', live: true },
  volumescan:   { icon: 'flame',    blurb: 'Live relative-volume surge leaderboard.', live: true },
  scatter:      { icon: 'markets',  blurb: 'Plot any universe on custom X / Y / size axes.', live: true },
  indicators:   { icon: 'sparkle',  blurb: 'Your saved indicators’ newest values for any symbol.' },
  notebook:     { icon: 'journal',  blurb: 'Read + jot Journal notes while you chart.' },
}

/** Catalog presentation (icon/blurb/live) for a widget id, with a safe fallback. */
export function catalogMeta(id) {
  return WIDGET_CATALOG[id] || { icon: 'sparkle', blurb: '' }
}

const _MENU_TYPE_SETS = {
  workspace: WORKSPACE_PICKER_TYPES,
  tab: TAB_PICKER_TYPES,
  mobile: MOBILE_MENU_TYPES,
  journal: JOURNAL_MENU_TYPES,
}

/** The add-menu widgets grouped into categories, filtered to one menu surface.
 *  Returns [{key, label, items:[id]}] with empty categories dropped. */
export function menuGroups(menu = 'workspace') {
  const allowed = new Set(_MENU_TYPE_SETS[menu] || WORKSPACE_PICKER_TYPES)
  return WIDGET_CATEGORIES
    .map(c => ({ key: c.key, label: c.label, items: c.items.filter(id => allowed.has(id)) }))
    .filter(c => c.items.length > 0)
}

/** Full id→label map for one label kind ('header' | 'menu' | 'tab').
 *  Falls back to the header label so a kind never returns undefined. */
export function labelMap(kind) {
  // 'agent' = UCT Agent's menu name for a widget (agentLabelsOf).
  if (kind === 'agent') return Object.fromEntries(WIDGET_IDS.map(id => [id, agentLabelsOf(id).menu]))
  return Object.fromEntries(
    WIDGET_IDS.map(id => [id, WIDGET_REGISTRY[id].labels[kind] ?? WIDGET_REGISTRY[id].labels.header]),
  )
}

/** The names UCT Agent reads for a widget: its agentLabels override where one is set
 *  (a member-facing rename the Agent's routing has not been re-tuned for), else labels. */
export function agentLabelsOf(id) {
  const w = WIDGET_REGISTRY[id]
  return w?.agentLabels || w?.labels || {}
}

/** Metadata for one widget id, or null for an unknown/removed type. */
export function widgetMeta(id) {
  return WIDGET_REGISTRY[id] || null
}

/** Is this widget id a Notebook trader block (rendered by blocks/BlockNodeView, not the embed chrome)? */
export function isTraderBlock(id) {
  return WIDGET_REGISTRY[id]?.block === true
}

// ── Params helpers ───────────────────────────────────────────────────────────

// Guaranteed-serializable deep copy: strips functions/undefined, throws never.
function jsonClone(v) {
  if (v === undefined) return undefined
  try { return JSON.parse(JSON.stringify(v)) } catch { return undefined }
}

function coerce(field, v) {
  if (v === undefined || v === null) return undefined
  switch (field.type) {
    case 'symbol': {
      const s = String(v).trim().toUpperCase()
      return s || undefined
    }
    case 'tf': return String(v)
    case 'ts':
      if (typeof v === 'number' && Number.isFinite(v)) return v
      if (typeof v === 'string' && v) return v
      return undefined
    case 'string': {
      const s = String(v)
      return s || undefined
    }
    case 'number': {
      const n = Number(v)
      return Number.isFinite(n) ? n : undefined
    }
    case 'boolean': return !!v
    case 'enum': return field.options?.includes(v) ? v : undefined
    case 'json': return jsonClone(v)
    default: return undefined
  }
}

/** Normalize a capture provider's loose "what am I looking at" read-out into
 *  schema-shaped frozen params: coerce each declared field, apply defaults,
 *  DROP undeclared keys (a leak from a provider is a bug, not a param).
 *  Best-effort — missing required keys are validateParams' job to report. */
export function normalizeParams(widgetId, live = {}) {
  const w = WIDGET_REGISTRY[widgetId]
  if (!w) return {}
  const out = {}
  for (const field of w.paramsSchema) {
    let v = coerce(field, live[field.key])
    if (v === undefined && field.default !== undefined) v = jsonClone(field.default)
    if (v !== undefined) out[field.key] = v
  }
  return out
}

/** Validate STORED params (from a notebook doc). Unknown keys are tolerated —
 *  a doc written by newer code must stay renderable by older code. */
export function validateParams(widgetId, params) {
  const w = WIDGET_REGISTRY[widgetId]
  if (!w) return { ok: false, errors: [`unknown widget id '${widgetId}'`] }
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    return { ok: false, errors: ['params must be an object'] }
  }
  const errors = []
  for (const field of w.paramsSchema) {
    const v = params[field.key]
    if (v === undefined || v === null || v === '') {
      if (field.required) errors.push(`missing required param '${field.key}'`)
      continue
    }
    if (field.type === 'enum' && !field.options?.includes(v)) {
      errors.push(`param '${field.key}' not one of ${field.options?.join('|')}`)
    }
    if (field.type === 'number' && !(typeof v === 'number' && Number.isFinite(v))) {
      errors.push(`param '${field.key}' must be a number`)
    }
    if (field.type === 'boolean' && typeof v !== 'boolean') {
      errors.push(`param '${field.key}' must be a boolean`)
    }
    if ((field.type === 'symbol' || field.type === 'string' || field.type === 'tf') && typeof v !== 'string') {
      errors.push(`param '${field.key}' must be a string`)
    }
  }
  return { ok: errors.length === 0, errors }
}

/** The search-index line for an embed. Unknown/removed widget types degrade
 *  to a generic label — the render chain's never-crash rule applies to the
 *  serializers too. */
export function paramsPlainText(widgetId, params) {
  const w = WIDGET_REGISTRY[widgetId]
  if (!w || typeof w.plainText !== 'function') return '[widget]'
  try { return w.plainText(params || {}) } catch { return `[${widgetId}]` }
}

/** Whether a snapshot with these params can re-render from data (vs its
 *  stored image). Unknown widget id or a throwing predicate = image. */
export function isReconstructable(widgetId, params) {
  const w = WIDGET_REGISTRY[widgetId]
  if (!w) return false
  const r = w.reconstructable
  if (typeof r === 'boolean') return r
  try { return !!r(params || {}) } catch { return false }
}

/** The ET DAY ('YYYY-MM-DD') a capture is ABOUT, for widgets that declare one,
 *  else null. Only widgets whose payload can describe a day that had not yet
 *  happened at capture time declare `asOfDay` — it is the input to the
 *  knowability gate in widgetEmbedCore, NOT a general date accessor.
 *  ⛔ Chart deliberately does not declare it: `from`/`to` are a QUERY RANGE
 *  over a permanent bar store (a cutoff re-query, per the frozen-at-insert
 *  contract), not a claim about a day whose outcome could arrive later. */
export function asOfDayOf(widgetId, params) {
  const w = WIDGET_REGISTRY[widgetId]
  if (!w || typeof w.asOfDay !== 'function') return null
  try {
    const d = w.asOfDay(params || {})
    return /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) ? String(d) : null
  } catch { return null }
}
