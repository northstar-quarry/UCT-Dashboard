// ROUTING BUDGET 59 × the armed outside-budget domain (study.*, capabilities.js OUTSIDE_BUDGET_DOMAINS) — #4153 joint NO-GO
// (12-07): with UCT_AGENT_ROUTING_59_ENABLED on, a routed budget of 59 plus an armed admin's study.catalog + study.run is 61,
// past the server's per-request ceiling (60), where withOutsideBudget drops study WHOLE. The product rule (routing59.js
// routingBudget({ extras })): flag ON packs under min(59, maxCapabilities − extras); flag OFF is the contract's 57, exactly as
// before. Pinned over every corpus phrasing, refusal step and golden step (the plannerV1StudyOutsideBudget rail's own set,
// which itself stays the flag-OFF measurement):
//   • armed + flag ON → budget 58, and study.* is on EVERY armed request;
//   • unarmed + flag ON → 59;  flag OFF → 57 (armed or not);
//   • a future study.zz under flag ON → 57 (three extras), still appended on every request;
//   • each message's armed flag-ON selection holds everything its flag-OFF selection at 57 holds (v1: no loss vs today);
//   • routing v2 (production's default) packs under the same 58 / 59: no message loses an action it needs, a message that
//     needs chartGrid.set or calendar.day loses nothing on either router, and every other changed message is a decided id.
// Ids and counts only.
import { describe, it, expect, vi } from 'vitest'
import { registerCatalog, ALL_KINDS, configFor } from './qa/capabilityRegression/testing/registry'
import { corpus, golden, phrasingsOf } from './qa/capabilityRegression/testing/corpus'
import { routedNames } from './qa/capabilityRegression/testing/route'
import { panelHost } from './qa/capabilityRegression/testing/harness'
import { pinClock } from './qa/capabilityRegression/testing/clock'
import { _resetAgentConfig, loadAgentConfig } from './agentClient'
import { registerServerGatedBuiltins } from './builtins'
import { _resetChartRouting59ForTest } from './capabilities/chart'
import { studyArmed } from './capabilities/study'
import { registerCapability, MANIFEST_CONTRACT } from './capabilities'
import { routingBudget, routing59On, ROUTING_59_BUDGET } from './routing59'

pinClock()
await registerCatalog(ALL_KINDS)                 // the whole catalog, `study` on (armed); configFor(ALL_KINDS) has NO routing_59

const TEXTS = []
// `src` = entry id + `#` + phrasing / step index; `needs` = the corpus intent's needs, or the golden step's scripted ops (refusals: none)
for (const i of corpus.intents) phrasingsOf(i).forEach((ph, k) => TEXTS.push({ src: `corpus:${i.id}#${k}`, text: ph.text, board: i.board, recent: i.recentActions || [], needs: i.needs || [] }))
for (const r of corpus.refusals || []) (r.steps || []).forEach((s, k) => { if (s.say) TEXTS.push({ src: `refusal:${r.id}#${k}`, text: s.say, board: r.board, recent: [], needs: [] }) })
for (const w of golden.workflows) (w.steps || []).forEach((s, k) => { if (s.say) TEXTS.push({ src: `golden:${w.id}#${k}`, text: s.say, board: w.board, recent: [], needs: (s.model?.ops || []).map(o => o.action) }) })

const isStudy = (n) => String(n).split('.')[0] === 'study'
/** the two capabilities budget 59 exists to keep on the first call (owner S4, 12-07) */
const KEEP = ['chartGrid.set', 'calendar.day']
/** messages that lose, from selection `a` to selection `b`, an action they NEED (ids + action names only) */
const neededLost = (a, b) => TEXTS.map((t, k) => { const l = t.needs.filter(n => a[k].names.includes(n) && !b[k].names.includes(n)); return l.length ? `${t.src}: ${l.join(',')}` : null }).filter(Boolean)
/** Routing v2, armed, flag ON (58) vs flag OFF (57): the messages whose selection changes. Every one is an INCIDENTAL group swap
 *  (no needed action lost; none needs chartGrid.set or calendar.day), decided one by one in the #4153 PR body. */
const CHANGED_V2_ARMED_58 = [
  'corpus:chart.setETF.long#1', 'corpus:board.swap#1', 'corpus:compare.openView#1', 'corpus:scan.refine.price#1',
  'corpus:stock.shortList#0', 'corpus:stock.shortList#1', 'corpus:stock.riskProfile#0', 'corpus:stock.uctRating#3',
  'corpus:chart.setSetting.infoRowStat#1', 'corpus:chart.setSetting.infoRowStat#3', 'corpus:stock.congressTrades#1',
  'corpus:stock.congressTrades#3', 'refusal:refuse.rs-rank-hidden#0', 'golden:GW-05.screen-price-rvol#0', 'golden:GW-06.hidden-field-refused#0',
]
/** Routing v1, UNARMED, flag ON (59) vs flag OFF (57): v1 is a strict superset for the armed admin (58), but at 59 these two
 *  drawing phrasings trade chartGrid / undo / calendar / playbook for layouts + the larger charts group (incidental: neither
 *  needs any of them). Listed so a new one goes red until it is decided. */
const CHANGED_V1_UNARMED_59 = ['corpus:drawing.style#0', 'corpus:drawing.remove#0']
const route = (o = {}) => TEXTS.map(t => routedNames(t.text, { host: panelHost(t.board || 'ONE'), recentActions: t.recent, ...o }))
const BASE = configFor(ALL_KINDS)
const { study: _s, ...UNARMED } = BASE
/** the browser after /api/agent/config answered `cfg` (gated builtins registered as useAgent does) */
async function serve(cfg) {
  _resetAgentConfig(); _resetChartRouting59ForTest()
  const saved = globalThis.fetch
  globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(cfg), { status: 200, headers: { 'content-type': 'application/json' } }))
  try { await loadAgentConfig() } finally { globalThis.fetch = saved }
  registerServerGatedBuiltins()
}

await serve(BASE)
const off = { on59: routing59On(), armed: studyArmed(), budget2: routingBudget({ extras: 2 }), budget3: routingBudget({ extras: 3 }), sel: route({ outside: false }), selV2: route({ outside: false, v2: true }), req: route() }
await serve({ ...BASE, routing_59: true })
const onArmed = { on59: routing59On(), armed: studyArmed(), budget: routingBudget({ extras: 2 }), sel: route({ outside: false }), selV2: route({ outside: false, v2: true }), req: route(), reqV2: route({ v2: true }) }
const zz = registerCapability({ name: 'study.zz', surfaces: ['charts', 'terminal'], target: 'market', query: true, localOnly: true,
  summary: 'synthetic future study capability (test only)', args: { type: 'object', properties: {}, required: [], additionalProperties: false },
  answer: async () => 'zz' })
const onZz = { budget: routingBudget({ extras: 3 }), req: route() }
zz()
await serve(UNARMED)
const offUnarmed = { on59: routing59On(), armed: studyArmed(), budget: routingBudget({ extras: 0 }), sel: route({ outside: false }), selV2: route({ outside: false, v2: true }) }
await serve({ ...UNARMED, routing_59: true })
const onUnarmed = { on59: routing59On(), armed: studyArmed(), budget: routingBudget({ extras: 0 }), req: route(), sel: route({ outside: false }), selV2: route({ outside: false, v2: true }) }
await serve(BASE)                                // leave the file's state as it found it (flag off, armed)

describe('routing budget 59 leaves room for the armed outside-budget domain (study.*)', () => {
  it('the states measured are the ones named', () => {
    expect(TEXTS.length).toBeGreaterThanOrEqual(1344)
    expect([off.on59, off.armed, onArmed.on59, onArmed.armed, offUnarmed.on59, offUnarmed.armed, onUnarmed.on59, onUnarmed.armed]).toEqual([false, true, true, true, false, false, true, false])
    expect([off.budget2, onArmed.budget, offUnarmed.budget, onUnarmed.budget]).toEqual([57, 58, 57, 59])
  })

  it('flag OFF: the contract budget (57), whatever the extras', () => {
    expect(off.budget2).toBe(MANIFEST_CONTRACT.routingThreshold)
    expect(off.budget3).toBe(MANIFEST_CONTRACT.routingThreshold)
    expect(off.sel.every(r => r.names.length <= MANIFEST_CONTRACT.routingThreshold)).toBe(true)
  })

  it('flag ON, armed: budget 58 (60 − 2), study.catalog + study.run on EVERY request, never past the ceiling', () => {
    expect(onArmed.budget).toBe(MANIFEST_CONTRACT.limits.maxCapabilities - 2)
    expect(onArmed.budget).toBe(58)
    const missing = TEXTS.filter((t, k) => !['study.catalog', 'study.run'].every(n => onArmed.req[k].names.includes(n))).map(t => t.src)
    expect(missing, `${missing.length} armed requests lost study.*`).toEqual([])
    const missingV2 = TEXTS.filter((t, k) => !['study.catalog', 'study.run'].every(n => onArmed.reqV2[k].names.includes(n))).map(t => t.src)
    expect(missingV2, `${missingV2.length} armed routing-v2 requests lost study.*`).toEqual([])
    expect(onArmed.req.every(r => r.names.length <= MANIFEST_CONTRACT.limits.maxCapabilities)).toBe(true)
    expect(onArmed.sel.every(r => r.names.length <= 58 && !r.names.some(isStudy))).toBe(true)
    // non-vacuity: 58 is reached (the budget is used, not just respected)
    expect(onArmed.sel.some(r => r.names.length === 58)).toBe(true)
  })

  it('flag ON, unarmed: budget 59, no study.*', () => {
    expect(onUnarmed.budget).toBe(ROUTING_59_BUDGET)
    expect(onUnarmed.req.every(r => r.names.length <= ROUTING_59_BUDGET && !r.names.some(isStudy))).toBe(true)
    expect(onUnarmed.req.some(r => r.names.length === ROUTING_59_BUDGET)).toBe(true)
  })

  it('flag ON, a FUTURE study.zz (three extras): budget 57, all three appended on every request', () => {
    expect(onZz.budget).toBe(57)
    const missing = TEXTS.filter((t, k) => !['study.catalog', 'study.run', 'study.zz'].every(n => onZz.req[k].names.includes(n))).map(t => t.src)
    expect(missing, `${missing.length} requests lost a study.* action`).toEqual([])
  })

  // v1: a strict superset. Routing v2 scores groups and repacks them under the budget, so a bigger `charts` group can trade a
  // whole unrelated group on a few messages: v2 is held to NO NEEDED LOSS (every action the corpus intent needs that 57
  // sends, 58 still sends) and its incidental drops are printed by id (AUDIT-2 gate (c) ruling 12-07).
  it('EVERY message: the armed flag-ON selection holds everything its flag-OFF selection at 57 holds (v1); routing v2 loses no NEEDED action', () => {
    const lost = TEXTS.map((t, k) => { const l = off.sel[k].names.filter(n => !onArmed.sel[k].names.includes(n)); return l.length ? `${t.src}: ${l.join(',')}` : null }).filter(Boolean)
    const lostV2 = TEXTS.map((t, k) => { const l = off.selV2[k].names.filter(n => !onArmed.selV2[k].names.includes(n)); return l.length ? `${t.src}: ${l.join(',')}` : null }).filter(Boolean)
    if (lost.length || lostV2.length) console.info(`[routing59 × study] lost at 58 vs 57 — v1: ${lost.join(' | ') || 'none'} — v2: ${lostV2.join(' | ') || 'none'}`)
    expect(lost, `${lost.length} messages lose an action at 58 that 57 sends (v1)`).toEqual([])
    const neededV2 = neededLost(off.selV2, onArmed.selV2)
    expect(neededV2, `${neededV2.length} messages lose a NEEDED action on routing v2`).toEqual([])
    expect(TEXTS.filter(t => t.needs.length).length).toBeGreaterThan(1000)          // non-vacuity: the corpus phrasings are checked
  })

  // Routing v2 (ON by default in production): the flag's budgets apply under v2 too — 58 armed, 59 unarmed — and
  //   • no message loses an action it NEEDS (corpus needs; golden scripted ops), armed or unarmed;
  //   • a message that needs chartGrid.set or calendar.day (the two capabilities the 59 budget exists to keep) loses NOTHING, on
  //     either router, armed or unarmed — a loss there is fixed, never recorded;
  //   • armed: the only messages whose v2 selection changes are the incidental group swaps decided in the PR (CHANGED_V2_ARMED_58);
  //     a new one goes red here until it is decided.
  it('routing v2 at 58 (armed) and 59 (unarmed): no NEEDED loss on any message', () => {
    expect(neededLost(offUnarmed.selV2, onUnarmed.selV2), 'unarmed v2 at 59').toEqual([])
    expect(neededLost(off.selV2, onArmed.selV2), 'armed v2 at 58').toEqual([])
    expect(neededLost(offUnarmed.sel, onUnarmed.sel), 'unarmed v1 at 59').toEqual([])
    expect(onUnarmed.selV2.some(r => r.names.length === ROUTING_59_BUDGET)).toBe(true)  // non-vacuity: v2 packs up to 59
    expect(onArmed.selV2.some(r => r.names.length === 58)).toBe(true)                  // … and up to 58 armed
    expect(onArmed.selV2.every(r => r.names.length <= 58) && onUnarmed.selV2.every(r => r.names.length <= ROUTING_59_BUDGET)).toBe(true)
  })

  it('a message that needs chartGrid.set or calendar.day loses nothing at 58 or 59, on v1 or v2', () => {
    const watch = TEXTS.map((t, k) => (t.needs.some(n => KEEP.includes(n)) ? k : -1)).filter(k => k >= 0)
    expect(watch.length).toBeGreaterThanOrEqual(25)                                  // non-vacuity: the corpus has them
    const losses = []
    for (const [label, a, b] of [['armed v1', off.sel, onArmed.sel], ['armed v2', off.selV2, onArmed.selV2], ['unarmed v1', offUnarmed.sel, onUnarmed.sel], ['unarmed v2', offUnarmed.selV2, onUnarmed.selV2]]) {
      for (const k of watch) { const l = a[k].names.filter(n => !b[k].names.includes(n)); if (l.length) losses.push(`${label} ${TEXTS[k].src}: ${l.length}`) }
    }
    expect(losses).toEqual([])
  })

  it('armed, routing v2: the messages whose selection changes at 58 are exactly the decided incidental swaps', () => {
    const changed = TEXTS.filter((t, k) => off.selV2[k].names.some(n => !onArmed.selV2[k].names.includes(n))).map(t => t.src)
    expect(changed.filter(s => !CHANGED_V2_ARMED_58.includes(s)), 'an undecided v2 change at 58').toEqual([])
    expect(changed.length).toBeGreaterThan(0)                                         // the list is live, not vacuous
  })

  it('unarmed, routing v1 at 59: the only messages that lose an action are the two decided drawing phrasings', () => {
    const changed = TEXTS.filter((t, k) => offUnarmed.sel[k].names.some(n => !onUnarmed.sel[k].names.includes(n))).map(t => t.src)
    expect(changed.sort()).toEqual([...CHANGED_V1_UNARMED_59].sort())
  })
})
