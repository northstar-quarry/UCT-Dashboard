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
import { getTargetKind, buildContext, getCapability } from '../../capabilities'
import { chartRefOf } from '../../deixis'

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

/** EVAL9 S' (scorer fairness, both arms): every planned op whose capability is a MACRO (declares `expand`, e.g.
 *  widget.addCharts) with the panel's OWN expansion of THAT op's args: the primitive ops (action, target alias, args)
 *  the panel applies in its place. Read by tools/agent_bench.py honesty(): a macro is accounted only when its expansion's
 *  actions were recorded AND their effects (new charts on the expanded symbols / timeframes) are in the after-state.
 *  Never a hand list: no capability with `expand` = nothing recorded. */
export function macroExpansionsOf(planned) {
  const out = []
  ;(planned || []).forEach((op, i) => {
    const cap = getCapability(op?.action)
    if (typeof cap?.expand !== 'function') return
    let r
    try { r = cap.expand(op.args || {}, { key: i + 1, asked: op.asked || {}, target: op.target }) } catch (e) { r = { error: String(e?.message || e) } }
    out.push({ index: i, macro: op.action, ...(r?.error ? { error: String(r.error) }
      : { ops: (r?.ops || []).map(o => ({ action: o.action, target: o.target ?? null, args: o.args || {} })) }) })
  })
  return out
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

// D1 (a2x-02, 12-09): the chart a planned op's TARGET is on, read through the PRODUCT's own board model (AUDIT-1 condition 3:
// never a second copy of it). indicator.add's correct target is the chart's indicatorEdits ref, never a chart ref, so reading
// chart refs alone scored every correct indicator add a target FAIL, in every arm.
//  productRefMap — at SEND time, the product's buildContext (capabilities.js) over the same host: its refMap (short ref → the
//    target kind and real ref), kept ONLY when that build reproduces the context the request carries byte for byte (its
//    conversation_memory aside); otherwise null, and nothing is resolved.
//  targetChartOf — refMap → the target kind's own snapshot (kind.list) → deixis.chartRefOf, the function the product's rails use
//    for "the ONE chart a target snapshot names" (a chart's own ref, a chart-backed entry's chartRef, a kind's group). null when
//    any step cannot be read.
export function productRefMap(host, body) {
  try {
    const sent = { ...(body?.context || {}) }
    delete sent.conversation_memory
    const { context, refMap } = buildContext(host, { surface: sent.surface ?? null, message: body?.message || '' })
    return JSON.stringify(context) === JSON.stringify(sent) ? refMap : null
  } catch { return null }
}
export function targetChartOf(host, refMap, target) {
  const e = typeof target === 'string' ? refMap?.[target] : null
  if (!e) return null
  const kind = getTargetKind(e.kind)
  if (!kind) return null
  let snap = null
  try { snap = (kind.list(host) || []).find(x => x?.ref === e.ref) || null } catch { return null }
  return chartRefOf(kind, snap) || null
}

// ── batch 8n: the bench's /api/agent/config stand-in, as PURE functions (the panel overlay calls them; pinned behaviourally
// in configForward.test.jsx). `env` is the vitest child's environment; `s` is the bench server's OWN GET /api/agent/config.
/** Does this arm's config need anything from the bench server (else the harness stand-in is returned as it is)? */
export function configForwardWanted(env) {
  return env.BENCH_PLANNER === 'v2' || env.BENCH_DATA === '1' || env.UCT_AGENT_TARGET_ROLES_ENABLED === '1' || env.BENCH_FLAGS_SET === '1'
}

/** batch 8n (AUDIT H): the allowlisted flags' boolean browser keys forwarded when served `true`. AT THE FREEZE this list must equal
 *  tools/agent_bench.py FORWARDED_TRUE_KEYS for the frozen B/C set (pinned in tests/test_agent_bench_batch8n.py). */
export const FORWARDED_TRUE_KEYS = ['v2_ask']
/** EVAL9 S': keys forwarded when served EXACTLY this value (tools/agent_bench.py FORWARDED_VALUE_KEYS must equal this): the
 *  #4562 yield's browser half. */
export const FORWARDED_VALUE_KEYS = { v2_fastpath: 'yield' }

/** The keys the panel receives on top of the harness stand-in, each exactly as the bench server serves it (absent = off). */
export function forwardedConfig(env, s) {
  let out = {}
  s = s || {}
  // the fixture data store's switches
  if (env.BENCH_DATA === '1') out = { data: s.data, scan: s.scan, data_kinds: s.data_kinds, ...(s.study != null ? { study: s.study } : {}) }
  // follow-on (v2 target check): a v2 arm's switch
  if (env.BENCH_PLANNER === 'v2' && (s.v2_target_check === 'card' || s.v2_target_check === 'apply')) out = { ...out, v2_target_check: s.v2_target_check }
  // follow-on (target vs reference): both arms
  if (env.UCT_AGENT_TARGET_ROLES_ENABLED === '1' && s.target_roles === true) out = { ...out, target_roles: true }
  // batch 8n (EVAL9): every other allowlisted flag's browser-side key, as the bench server serves it: v2_ask (12-10: the
  // panel's one-question-a-turn half; never forwarded before). routing_v2 only when the run set UCT_AGENT_ROUTING_V2
  if (env.BENCH_FLAGS_SET === '1') {
    for (const k of FORWARDED_TRUE_KEYS) if (s[k] === true) out = { ...out, [k]: true }
    for (const [k, v] of Object.entries(FORWARDED_VALUE_KEYS)) if (s[k] === v) out = { ...out, [k]: v }
    if (env.UCT_AGENT_ROUTING_V2 === '0' || env.UCT_AGENT_ROUTING_V2 === '1') out = { ...out, routing_v2: s.routing_v2 === true }
  }
  return out
}

/** The config the panel receives: the harness stand-in `cfg`, the forwarded keys, and a v2 arm's planner. */
export function benchConfig(env, cfg, s) {
  return { ...cfg, ...forwardedConfig(env, s), ...(env.BENCH_PLANNER === 'v2' ? { planner: 'v2' } : {}) }
}
