// Research S4-3 (AUDIT: v2-only for its T2): planner v1 never OFFERS a planner-v2-only domain (capabilities.js
// PLANNER_V2_ONLY_DOMAINS: `study`). Measured before the exclusion (C:/w/pl-s4proto): study.catalog + study.run, ungrouped,
// rode along on every v1 routed request INSIDE the per-request budget and cut a group on 88 of 1344 turns (layouts,
// chartGrid.set / calendar.day, charts, screener, playbook). Here, for EVERY phrasing of the NL corpus, every refusal step
// and every golden-workflow step, the v1 routed capability set with the `study` flag on is IDENTICAL to the flag off;
// a future study.* capability is excluded by construction (keyed on the domain, never a name list); planner v2 still
// gets both (its request carries the whole manifest, steps.js).
import { describe, it, expect } from 'vitest'
import { registerCatalog, ALL_KINDS } from './testing/registry'
import { corpus, golden, phrasingsOf } from './testing/corpus'
import { routedNames } from './testing/route'
import { panelHost } from './testing/harness'
import { pinClock } from './testing/clock'
import { _unregisterStudyForTest } from '../../capabilities/study'
import { manifestFor, registerCapability, PLANNER_V2_ONLY_DOMAINS, forPlannerV1 } from '../../capabilities'

pinClock()                   // one fixed instant (testing/clock.js): the market clock never depends on when CI runs

await registerCatalog(ALL_KINDS)                 // the whole catalog, the `study` flag on (configFor(ALL_KINDS))

const TEXTS = []
for (const i of corpus.intents) for (const ph of phrasingsOf(i)) TEXTS.push({ src: `corpus:${i.id}`, text: ph.text, board: i.board, recent: i.recentActions || [] })
for (const r of corpus.refusals || []) for (const s of r.steps || []) if (s.say) TEXTS.push({ src: `refusal:${r.id}`, text: s.say, board: r.board, recent: [] })
for (const w of golden.workflows) for (const s of w.steps || []) if (s.say) TEXTS.push({ src: `golden:${w.id}`, text: s.say, board: w.board, recent: [] })

const route = () => TEXTS.map(t => {
  const r = routedNames(t.text, { host: panelHost(t.board || 'ONE'), recentActions: t.recent })
  return { names: [...r.names].sort(), routed: !!r.routing, over: [...r.overBudget].sort() }
})
const full = () => manifestFor({ surface: 'charts', createIndicator: true, manageIndicators: true })

// three registries, measured in order: study on (+ a synthetic future study.zz), study on, study off
const zz = registerCapability({ name: 'study.zz', surfaces: ['charts'], target: 'market', query: true, localOnly: true,
  summary: 'synthetic future study capability (test only)', args: { type: 'object', properties: {}, required: [], additionalProperties: false },
  answer: async () => 'zz' })
const withZz = { route: route(), full: full().map(c => c.name) }
zz()
const on = { route: route(), full: full().map(c => c.name) }
_unregisterStudyForTest()
const off = { route: route(), full: full().map(c => c.name) }

describe('planner v1 never offers a planner-v2-only domain (Research S4-3)', () => {
  it('the corpus is the measurement set (1344 messages when written)', () => {
    expect(TEXTS.length).toBeGreaterThanOrEqual(1344)
    expect(PLANNER_V2_ONLY_DOMAINS).toEqual(['study'])
  })
  it('with study on, the whole manifest has both (planner v2 sends it whole); v1\'s has neither', () => {
    expect(on.full).toEqual(expect.arrayContaining(['study.catalog', 'study.run']))
    expect(off.full.some(n => n.startsWith('study.'))).toBe(false)
    expect(forPlannerV1(full()).some(c => c.domain === 'study')).toBe(false)
  })
  it('v1 never sends a study.* capability, on any message', () => {
    const sent = TEXTS.filter((t, k) => on.route[k].names.some(n => n.startsWith('study.'))).map(t => t.src)
    expect(sent, `${sent.length} turns send study.*`).toEqual([])
  })
  it('EVERY message: the v1 routed NON-study set (and its routing / budget cut) with study on is identical to study off', () => {
    const strip = (r) => JSON.stringify({ ...r, names: r.names.filter(n => !n.startsWith('study.')) })
    const diffs = TEXTS.map((t, k) => (strip(on.route[k]) === strip(off.route[k]) ? null : `${t.src} "${t.text}"`)).filter(Boolean)
    expect(diffs, `${diffs.length} turns differ`).toEqual([])
    expect(TEXTS.every((t, k) => JSON.stringify(on.route[k]) === JSON.stringify(off.route[k]))).toBe(true)
  })
  it('a FUTURE study.* capability is excluded by construction (the domain, never a name list)', () => {
    expect(withZz.full).toContain('study.zz')
    const diffs = TEXTS.map((t, k) => (JSON.stringify(withZz.route[k]) === JSON.stringify(off.route[k]) ? null : t.src)).filter(Boolean)
    expect(diffs).toEqual([])
  })
})
