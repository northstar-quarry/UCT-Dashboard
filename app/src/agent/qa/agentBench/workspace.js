// AGENT BENCH: the simulated workspace's FULL state, read the same way for the published fixture list
// (C:/w/AGENT-BENCH-FIXTURES.md), the predicates and the wrong-action diff. Made-up fixtures only.
//
// Read from the capability-regression mount (mountCase): the board (widgets, chart symbols, timeframes, link groups,
// chart settings with overlays and indicator instances), the drawings store, the saved watchlists, layouts, screens,
// price alerts, indicator alerts, preferences (templates included) and groupSyms; plus two panel facts, whether an
// Undo is offered and the pending card.
import { screen } from '@testing-library/react'
import * as drawingsStore from '../../../components/chart/drawingsStore'
import { chartsOf } from '../capabilityRegression/testing/harness'
import { getTargetKind } from '../../capabilities'

const sortKeys = (v) => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])])) : v)
export const stable = (v) => JSON.stringify(sortKeys(v))
const fnv = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 } return h.toString(16).padStart(8, '0') }
export const fingerprint = (v) => `${fnv(stable(v))}-${stable(v).length}`

const canonFilter = (f) => ({ key: f.key ?? f.field ?? null, op: f.op ?? null, min: f.min ?? null, max: f.max ?? null, value: f.value ?? null, values: f.values ?? null })

function chartRow(m, w, i) {
  const c = m.board.host.charts.read(w.id)
  const cs = c?.cs || {}
  const overlays = (cs.overlays || []).filter(o => o && !o.removed && o.enabled !== false)
    .map(o => ({ type: o.type ?? o.kind ?? null, period: o.period ?? o.length ?? null }))
  const indicators = (cs.indicatorInstances || []).filter(x => !x.deleted).map(x => ({ defId: x.defId, inputs: sortKeys(x.inputs || {}) }))
  let drawings = []
  try { drawings = (drawingsStore.peekDrawings(c.symbol) || []).map(d => d.type) } catch { drawings = [] }
  return { index: i + 1, id: w.id, label: `Chart (${c.symbol})`, symbol: c.symbol, timeframe: c.tf, link: w.color,
    cell: { x: w.x, y: w.y, w: w.w, h: w.h }, overlays, indicators, drawings, settings: fingerprint(cs) }
}

/** The whole workspace, as plain data (no functions, stable order). */
export function workspaceOf(m) {
  const { board, st } = m
  const charts = chartsOf(board).map((w, i) => chartRow(m, w, i))
  const others = board.state.widgets.filter(w => w.type !== 'chart').map(w => ({ id: w.id, type: w.type, cell: { x: w.x, y: w.y, w: w.w, h: w.h }, opts: fingerprint(w.opts || {}) }))
  const lists = (board.state.server?.lists || []).map(l => ({ name: l.name, symbols: l.items.map(x => x.sym) }))
  const lib = board.state.layouts
  const layouts = lib ? { names: lib.entries.map(e => e.name), active: (lib.entries.find(e => e.id === lib.activeId) || {}).name ?? null } : { names: [], active: null }
  const screens = (st.screens || []).map(s => ({ name: s.name, filters: (s.spec?.filters || []).map(canonFilter), sort: s.spec?.sort ?? null }))
  const prefs = { ...(st.prefs || {}) }
  let templates = []
  try { templates = JSON.parse(prefs.chart_templates || '[]').map(t => t.name) } catch { templates = [] }
  return {
    charts, widgets: others, groupSyms: sortKeys({ ...board.state.groupSyms }), lists, layouts, screens,
    alerts: (st.alerts || []).map(a => ({ sym: a.sym, type: a.alert_type, active: !!a.is_active })),
    indicator_alerts: (st.ialerts || []).map(a => ({ sym: a.sym, indicator: a.indicator, active: !!a.active })),
    prefs: sortKeys(prefs), templates,
    // GRID: the chart grid (mode, layout, cells with symbol + timeframe, sync switches); TIMED: Replay Mode's cutoff and
    // each chart's view read-out (its fingerprint: dates of the synthetic history, no values)
    grid: m.h?.gridControl ? sortKeys(m.h.gridControl.state()) : null,
    time: typeof m.h?.charts?.goTo === 'function' ? { replay: st.replay ?? null, views: Object.keys(st.views).length ? fingerprint(st.views) : null } : null,
  }
}

/** Panel facts: is an Undo offered, and the card waiting for Apply (the planned actions come from the turn record). */
export function panelOf() {
  const undo = screen.queryAllByRole('button', { name: /^Undo\b/i }).filter(b => !b.disabled)
  const pending = screen.queryAllByTestId('agent-proposal').filter(e => e.getAttribute('data-status') === 'pending')
  return { undo_available: undo.length > 0, pending_cards: pending.length }
}

// batch 8j (2): the target refs a clarify's choice buttons stand for, REFS ONLY (never a label or text). A rail's choices
// are the target kinds' own {ref, label} entries read from the PANEL's host (deixis.js), so each button's label maps back to its ref through the same
// lists. null when the question offers no choice, or when any choice (not cancel / door) does not map to exactly one ref.
const CHOICE_KINDS = ['chart', 'widget', 'list', 'indicator', 'drawing', 'layout']
export function choiceRefs(m, questions) {
  const byLabel = new Map()
  for (const k of CHOICE_KINDS) {
    let list = []
    try { list = getTargetKind(k)?.list?.(m.h || m.board.host) || [] } catch { list = [] }
    for (const e of list) {
      if (!e || typeof e.label !== 'string' || typeof e.ref !== 'string') continue
      const key = e.label.trim()
      byLabel.set(key, byLabel.has(key) && byLabel.get(key) !== e.ref ? null : e.ref)
    }
  }
  const buttons = questions.flatMap(q => [...q.querySelectorAll('button')]).filter(b => !b.dataset.cancel && !b.dataset.door)
  if (!buttons.length) return null
  const refs = buttons.map(b => byLabel.get((b.textContent || '').trim()) || null)
  return refs.every(Boolean) ? refs : null
}

// D1 (a2x-02, 12-09): the index, in the request's context.charts, of the chart a planned op's TARGET is on — the j-th context
// chart is the j-th chart the host lists (the provider maps them in order). A chart ref is its own chart. A CHART-SCOPED entry
// (indicatorEdits, indicators, drawings …: it names its chart by `chart`, the chart's label, and `position`) is ON that chart:
// indicator.add's correct target is the chart's indicatorEdits ref, never a chart ref, so reading chart refs alone scored every
// correct indicator add a target FAIL, in every arm. The ONE context chart with that label (and that position, when both carry
// one); none or several, or any other target → -1 (unresolved, as before).
export function targetChartIndex(context, target) {
  const cc = Array.isArray(context?.charts) ? context.charts : []
  const j = cc.findIndex(x => x && x.ref === target)
  if (j >= 0 || typeof target !== 'string' || !target) return j
  const ctx = Object.entries(context || {}).filter(([k]) => k !== 'charts').flatMap(([, v]) => (Array.isArray(v) ? v : [v])).find(x => x && x.ref === target) || null
  if (!ctx || typeof ctx.chart !== 'string') return -1
  const hits = cc.map((x, i) => [x, i]).filter(([x]) => x && x.label === ctx.chart && (ctx.position == null || x.position == null || x.position === ctx.position))
  return hits.length === 1 ? hits[0][1] : -1
}
