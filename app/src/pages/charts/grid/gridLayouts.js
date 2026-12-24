// app/src/pages/charts/grid/gridLayouts.js
//
// Fixed-grid layout math for the /charts Multi-Chart grid mode. Ported from the
// orphaned V1 (pages/multichart/multiChartLayouts.js) and extended: 3x2/3x3/4x4
// presets, a custom N×M generator, and GRID_MAX_CELLS clamping for state
// hydrated from prefs (a stale save from before a cap downgrade must degrade
// gracefully instead of mounting more charts than the cap allows).

import { CHART_TYPE_OPTIONS } from '../../../components/chart/chartDefaultValues'
import { normalisePresentation } from '../presentation/devicePresentation'
import { sanitizeSrc, SORTS } from './pageSources'

// Hard ceiling on cells in a grid. 16 pending the perf spike (see the design
// spec's decision tree) — lower it there, never raise it without a spike run.
export const GRID_MAX_CELLS = 16

// Preset layouts offered in the Multi Charts dropdown, in display order.
export const LAYOUTS = [
  { id: '1x2', rows: 1, cols: 2, cellCount: 2, label: 'Side by side' },
  { id: '2x1', rows: 2, cols: 1, cellCount: 2, label: 'Stacked' },
  { id: '2x2', rows: 2, cols: 2, cellCount: 4, label: '2×2' },
  { id: '2x3', rows: 2, cols: 3, cellCount: 6, label: '2×3' },
  { id: '3x2', rows: 3, cols: 2, cellCount: 6, label: '3×2' },
  { id: '3x3', rows: 3, cols: 3, cellCount: 9, label: '3×3' },
  { id: '4x4', rows: 4, cols: 4, cellCount: 16, label: '4×4' },
]

// Custom N×M (and preset-id parsing). Rows/cols clamp to [1, 4] and the total
// to GRID_MAX_CELLS, so no input path can produce an over-cap grid.
export function makeLayout(rows, cols) {
  const r = Math.max(1, Math.min(4, Math.floor(Number(rows) || 1)))
  const c = Math.max(1, Math.min(4, Math.floor(Number(cols) || 1)))
  return { id: `${r}x${c}`, rows: r, cols: c, cellCount: Math.min(r * c, GRID_MAX_CELLS) }
}

export function parseLayoutId(layoutId) {
  const m = /^(\d+)x(\d+)$/.exec(String(layoutId || ''))
  if (!m) return makeLayout(2, 2)
  return makeLayout(Number(m[1]), Number(m[2]))
}

function genId() {
  return Math.random().toString(36).slice(2, 8)
}

export function makeEmptyCell() {
  return { id: genId(), sym: null, tf: 'D' }
}

// First-run grid: the V1 watch-panel preset (2x2 of the index complex) so grid
// mode never opens as a dead wall of "+ Add ticker" slots.
export function makeDefaultState() {
  return {
    layout: '2x2',
    cells: [
      { id: genId(), sym: 'QQQ', tf: 'D' },
      { id: genId(), sym: 'SPY', tf: 'D' },
      { id: genId(), sym: 'IWM', tf: 'D' },
      { id: genId(), sym: 'DIA', tf: 'D' },
    ],
    syncCrosshair: false,
    syncTimeRange: false,
    syncInterval: false,
    // Owner 2026-12-23: ON = every chart wears one look (the main chart's, owner 12-05 1a); OFF = each chart keeps its own.
    syncSettings: true,
    groupsMode: false,
    group: null,
    // Paging (owner 2026-12-23): the list the grid flips through, or null; saved decks; the deck running, or null.
    page: null,
    decks: [],
    deck: null,
  }
}

// ── Paging (owner 2026-12-23) ──
const SORT_IDS = new Set(SORTS.map(s => s.id))
export const DECKS_MAX = 12
export const DECK_STEPS_MAX = 12
export const AUTO_ADVANCE = [0, 10, 20, 30, 60]

/** The page the grid is on: {src, at, sort, pins}. `pins` are cell positions that stay put while the rest flips. */
export function sanitizePage(p, cellCount = GRID_MAX_CELLS) {
  const src = sanitizeSrc(p?.src)
  if (!src) return null
  const at = Number.isFinite(p.at) ? Math.max(0, Math.min(5000, p.at | 0)) : 0
  const sort = SORT_IDS.has(p.sort) ? p.sort : 'list'
  const pins = [...new Set((Array.isArray(p.pins) ? p.pins : []).filter(i => Number.isInteger(i) && i >= 0 && i < cellCount))]
    .slice(0, Math.max(0, cellCount - 1)).sort((a, b) => a - b)
  return { src, at, sort, pins }
}

function sanitizeStep(st) {
  const src = sanitizeSrc(st?.src)
  if (!src) return null
  return { src, layout: parseLayoutId(st.layout).id, sort: SORT_IDS.has(st.sort) ? st.sort : 'list' }
}

/** Saved decks: [{id, name, steps:[{src, layout, sort}]}], bounded. */
export function sanitizeDecks(list) {
  return (Array.isArray(list) ? list : []).map(d => {
    const id = typeof d?.id === 'string' && d.id ? d.id.slice(0, 16) : null
    const steps = (Array.isArray(d?.steps) ? d.steps : []).map(sanitizeStep).filter(Boolean).slice(0, DECK_STEPS_MAX)
    if (!id || !steps.length) return null
    const name = typeof d.name === 'string' && d.name.trim() ? d.name.trim().slice(0, 60) : 'My deck'
    return { id, name, steps }
  }).filter(Boolean).slice(0, DECKS_MAX)
}

/** The deck running: {id, step, auto} (auto = seconds between pages, 0 = off), only if that deck exists. */
export function sanitizeDeckRun(run, decks) {
  const d = decks.find(x => x.id === run?.id)
  if (!d) return null
  const step = Number.isInteger(run.step) ? Math.max(0, Math.min(d.steps.length - 1, run.step)) : 0
  return { id: d.id, step, auto: AUTO_ADVANCE.includes(run.auto) ? run.auto : 0 }
}

// Layout switch keeps existing cells row-major: shrinking truncates the tail,
// growing appends empty cells with FRESH ids (surviving cells keep their id so
// keyed React children — and their live chart instances — never remount).
export function reconcileCells(cells, cellCount) {
  const prev = Array.isArray(cells) ? cells : []
  const count = Math.max(1, Math.min(GRID_MAX_CELLS, cellCount | 0))
  if (prev.length >= count) return prev.slice(0, count)
  return [...prev, ...Array.from({ length: count - prev.length }, makeEmptyCell)]
}

const VALID_TFS = new Set(['1', '5', '15', '30', '60', 'D', 'W', 'M'])

// ⭐ A CELL'S OWN CHART SETTINGS (owner ruling 2026-11-02, policy A: "changes to an
// individual chart should remain scoped to that chart"). A cell that has never been
// edited carries no `settings` and renders the member's own chart; its first edit
// forks the full settings blob onto the cell, exactly as a /charts Chart widget
// forks onto `opts.settings`. The blob is opaque here (StockChart's own merge reads
// it), so this only refuses shapes that cannot be a settings blob and bounds the
// size: up to 16 cells share ONE pref, and an unbounded blob per cell would let one
// bad writer swell every save of the board.
export const CELL_SETTINGS_MAX_BYTES = 64 * 1024
export function sanitizeCellSettings(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  let size
  try { size = JSON.stringify(v).length } catch { return null }
  if (!Number.isFinite(size) || size > CELL_SETTINGS_MAX_BYTES) return null
  return v
}
// Derived from the canonical picker list so sanitizer and picker cannot drift.
const VALID_CHART_TYPES = new Set(CHART_TYPE_OPTIONS.map(([code]) => code))

// Validate a persisted group descriptor. Unknown => null (feature degrades to
// a plain grid rather than restoring a bogus group).
function sanitizeGroup(g) {
  if (!g || typeof g !== 'object') return null
  const id = typeof g.id === 'string' && g.id ? g.id : null
  if (!id) return null
  const by = g.by === 'rs' ? 'rs' : 'today'
  const n = Number.isFinite(g.n) ? Math.max(1, Math.min(GRID_MAX_CELLS, g.n | 0)) : null
  // Carry the curated display name so the heat header restores it instantly on
  // reload (no fetchGroups round-trip that can lag or fail-empty and leave the
  // raw snake_case id showing).
  const name = typeof g.name === 'string' && g.name.trim() ? g.name.trim() : null
  // Carry the multi-membership switcher list (the seed's other groups) so the
  // "also in: […]" chips survive a reload, not just the in-session fill.
  const alsoIn = Array.isArray(g.alsoIn)
    ? g.alsoIn
        .filter(x => x && typeof x.id === 'string' && x.id && typeof x.name === 'string' && x.name)
        .map(x => ({ id: x.id, name: x.name }))
        .slice(0, 8)
    : []
  // Membership provenance map from a peer fill ({sym: 'owner'|'engine'}). Only
  // 'engine' entries are informative (absent = owner everywhere it's read), so
  // persist just those — the badge dot survives a reload without bloating the
  // pref blob with the whole group's owner rows. Bounded defensively.
  const sources = {}
  if (g.sources && typeof g.sources === 'object' && !Array.isArray(g.sources)) {
    for (const k of Object.keys(g.sources)) {
      if (typeof k === 'string' && k && g.sources[k] === 'engine') {
        sources[k] = 'engine'
        if (Object.keys(sources).length >= 64) break
      }
    }
  }
  return { id, by, ...(n ? { n } : {}), ...(name ? { name } : {}),
           ...(alsoIn.length ? { alsoIn } : {}),
           ...(Object.keys(sources).length ? { sources } : {}) }
}

// Sanitize state hydrated from the multichart_state pref (or an old V1 blob).
// Never trust persisted shapes: bad tf → 'D', bad sym → empty cell, over-cap
// cell lists → clamped to the layout (which itself clamps to GRID_MAX_CELLS).
export function sanitizeState(raw) {
  const fallback = makeDefaultState()
  if (!raw || typeof raw !== 'object') return fallback
  const layout = parseLayoutId(raw.layout)
  const cells = (Array.isArray(raw.cells) ? raw.cells : [])
    .slice(0, layout.cellCount)
    .map(c => ({
      id: typeof c?.id === 'string' && c.id ? c.id : genId(),
      sym: typeof c?.sym === 'string' && c.sym.trim() ? c.sym.trim().toUpperCase() : null,
      tf: VALID_TFS.has(c?.tf) ? c.tf : 'D',
      chartType: VALID_CHART_TYPES.has(c?.chartType) ? c.chartType : null,
      // ⛔ CARRIED EXPLICITLY — this map is an allow-list, so a cell's forked
      // settings not named here would be silently dropped on every hydrate and the
      // cell would snap back to the member's main chart after a reload.
      ...(sanitizeCellSettings(c?.settings) ? { settings: c.settings } : {}),
    }))
  const group = sanitizeGroup(raw.group)
  const decks = sanitizeDecks(raw.decks)
  return {
    layout: layout.id,
    cells: reconcileCells(cells, layout.cellCount),
    // ⛔ MOB-08 — CARRIED EXPLICITLY, BECAUSE THIS FUNCTION IS AN ALLOW-LIST.
    // Everything not named here is DROPPED, so a `presentation` key added to
    // the persisted blob would be silently erased on every hydrate: the scoped
    // state would never survive a round trip, and each device's save would wipe
    // the other's branch. That is the blank-board/bleed risk of this feature,
    // and it lives in this one line rather than anywhere more dramatic.
    presentation: normalisePresentation(raw.presentation),
    syncCrosshair: raw.syncCrosshair === true,
    syncTimeRange: raw.syncTimeRange === true,
    // Top-bar option E (owner 12-21): change one chart's timeframe, every chart follows.
    syncInterval: raw.syncInterval === true,
    // Owner 2026-12-23: chart-settings sync. Absent = ON (every board saved before it drew one shared look).
    syncSettings: raw.syncSettings !== false,
    // A non-null group implies scanning is on — mirrors applyGridTemplate's
    // `groupsMode: !!s.group` invariant so a board persisted with a group but
    // no groupsMode key (pre-feature save) doesn't hydrate into a contradictory
    // UI (badges/header on, scanning checkbox off).
    groupsMode: raw.groupsMode === true || !!group,
    group,
    // ⛔ CARRIED EXPLICITLY (this is an allow-list): paging, saved decks, the deck running (owner 2026-12-23).
    page: sanitizePage(raw.page, layout.cellCount),
    decks,
    deck: sanitizeDeckRun(raw.deck, decks),
  }
}

// A saved multichart layout's stored shape ({kind:'multichart'} on the /api/charts/layouts service) for the board in
// `state` — what "Save grid as…" (MultiChartMenu) and the UCT Agent both save. `widgets: []` satisfies the backend's
// arrangement-shape validation; `kind` keeps it out of the workspace Open-layout menu. A forked cell's own chart settings
// travel with it (policy A) — sanitizeState carries them back on apply.
export function gridTemplateLayout(state) {
  return {
    kind: 'multichart',
    widgets: [],
    layout: state.layout,
    // Tickers and timeframes; with chart-settings sync OFF (owner 2026-12-23) each chart's own look travels too.
    cells: (state.cells || []).map(c => (state.syncSettings === false && sanitizeCellSettings(c.settings)
      ? { sym: c.sym, tf: c.tf, settings: c.settings } : { sym: c.sym, tf: c.tf })),
    group: state.group || null,
    // Top-bar option E (owner 12-21): a saved grid is its SETUP — how it syncs and whether Groups mode fills it — so
    // opening "Indexes 5m" brings back exactly the board that was saved.
    syncCrosshair: state.syncCrosshair === true,
    syncTimeRange: state.syncTimeRange === true,
    syncInterval: state.syncInterval === true,
    syncSettings: state.syncSettings !== false,
    groupsMode: state.groupsMode === true || !!state.group,
    // Paging (owner 2026-12-23): a saved grid that flips through a list opens on that list's first page.
    page: state.page?.src ? { src: state.page.src, sort: state.page.sort || 'list', pins: state.page.pins || [] } : null,
  }
}
