// Research S4-3 — OWNER OPTION B (11-30): on planner v1, study.* is offered ONLY to an armed admin (/config `study`, a listed
// admin: capabilities/study.js studyArmed) and only OUTSIDE v1's routing budget (capabilities.js OUTSIDE_BUDGET_DOMAINS,
// plannerV1Manifest + withOutsideBudget). Measured INSIDE the budget (C:/w/pl-s4proto variant A): study.catalog + study.run,
// ungrouped, took a slot on every request and cut a group on 88 of 1344 corpus turns (layouts, chartGrid.set / calendar.day,
// charts, screener, playbook). This rail is that measurement as a test, over EVERY phrasing of the NL corpus, every refusal
// step and every golden-workflow step:
//   • the BUDGETED selection (names, routing, budget cut) with study armed is IDENTICAL to study not registered — 0 displaced
//     (a study.* capability in the budgeted pool fails it: it rides along inside the budget);
//   • armed: the request is that selection with study.* APPENDED at its end — and nothing else changes;
//   • gate off (study registered, not armed; or /config without `study`): the request is BYTE-IDENTICAL to no study at all;
//   • a future study.* is outside the budget by construction (the domain, never a name list);
//   • every v1 request builder reads the gate (source rail: never a hard-coded `armed: true`).
// Printed: the displacement count and the per-request manifest-size delta (the reproduction of the earlier measurement).
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { registerCatalog, ALL_KINDS, configFor } from './testing/registry'
import { corpus, golden, phrasingsOf } from './testing/corpus'
import { routedNames } from './testing/route'
import { panelHost } from './testing/harness'
import { pinClock } from './testing/clock'
import { _unregisterStudyForTest, studyArmed } from '../../capabilities/study'
import { _resetAgentConfig, loadAgentConfig } from '../../agentClient'
import { manifestFor, registerCapability, OUTSIDE_BUDGET_DOMAINS, plannerV1Manifest, withOutsideBudget, MANIFEST_CONTRACT } from '../../capabilities'

pinClock()                   // one fixed instant (testing/clock.js): the market clock never depends on when CI runs

await registerCatalog(ALL_KINDS)                 // the whole catalog, the `study` flag on (configFor(ALL_KINDS)): armed
const ARMED_AT_LOAD = studyArmed()

const TEXTS = []
for (const i of corpus.intents) for (const ph of phrasingsOf(i)) TEXTS.push({ src: `corpus:${i.id}`, text: ph.text, board: i.board, recent: i.recentActions || [] })
for (const r of corpus.refusals || []) for (const s of r.steps || []) if (s.say) TEXTS.push({ src: `refusal:${r.id}`, text: s.say, board: r.board, recent: [] })
for (const w of golden.workflows) for (const s of w.steps || []) if (s.say) TEXTS.push({ src: `golden:${w.id}`, text: s.say, board: w.board, recent: [] })

const isStudy = (n) => String(n).split('.')[0] === 'study'
// The study.* a request on this message's surface carries, in registration order: study.openCharts (research-to-execution)
// is a CHARTS write, so a terminal-board message carries study.catalog + study.run only (capability.surfaces, as always).
const onSurface = (names, all) => all.filter(n => names.includes(n))
// one pass over every message: the names, the routing and the budget cut, plus the request's manifest bytes
const route = (o = {}) => TEXTS.map(t => {
  const r = routedNames(t.text, { host: panelHost(t.board || 'ONE'), recentActions: t.recent, ...o })
  return { names: r.names, routing: r.routing, over: r.overBudget, bytes: JSON.stringify(r.manifest).length, request: JSON.stringify({ capabilities: r.manifest, routing: r.routing }) }
})
const sig = (r) => JSON.stringify({ names: r.names, routing: r.routing, over: r.over })
const full = () => manifestFor({ surface: 'charts', createIndicator: true, manageIndicators: true })

// the registries, measured in order: study + a synthetic future study.zz; study; study with /config off; no study
const zz = registerCapability({ name: 'study.zz', surfaces: ['charts', 'terminal'], target: 'market', query: true, localOnly: true,
  summary: 'synthetic future study capability (test only)', args: { type: 'object', properties: {}, required: [], additionalProperties: false },
  answer: async () => 'zz' })
const withZz = { sel: route({ outside: false }), req: route(), full: full() }
zz()
const STUDY = full().filter(c => isStudy(c.name))
const on = { sel: route({ outside: false }), req: route(), unarmed: route({ armed: false }), selV2: route({ outside: false, v2: true }), reqV2: route({ v2: true }) }
const { study: _armed, ...noStudy } = configFor(ALL_KINDS)
await reloadConfig(noStudy)                       // /config no longer says `study` (every other key the same): the gate reads off
const configOff = { armed: studyArmed(), req: route() }
await reloadConfig(configFor(ALL_KINDS))          // back to the armed config: `off` differs from `on` ONLY by study's registration
const rearmed = studyArmed()
_unregisterStudyForTest()
const off = { req: route(), reqV2: route({ v2: true }), full: full() }

/** Re-reads /config as `cfg` (everything else the same), as the registry helper reads it. */
async function reloadConfig(cfg) {
  _resetAgentConfig()
  const saved = globalThis.fetch
  globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(cfg), { status: 200, headers: { 'content-type': 'application/json' } }))
  try { await loadAgentConfig() } finally { globalThis.fetch = saved }
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0 }

describe('planner v1: study.* only for an armed admin, only OUTSIDE the routing budget (Research S4-3, option B)', () => {
  it('the corpus is the measurement set (1344 messages when written); study is outside the budget by its domain', () => {
    expect(TEXTS.length).toBeGreaterThanOrEqual(1344)
    expect(OUTSIDE_BUDGET_DOMAINS).toEqual(['study'])
    expect(ARMED_AT_LOAD).toBe(true)
    expect(STUDY.map(c => c.name).sort()).toEqual(['study.catalog', 'study.openCharts', 'study.run'])
  })

  it('the budgeted pool never holds a study.* capability; the extras are study.* only, and only when armed', () => {
    const m = [...off.full, ...STUDY]
    const armed = plannerV1Manifest(m, { armed: true })
    expect(armed.pool.some(c => isStudy(c.name))).toBe(false)
    expect(armed.pool.length).toBe(off.full.length)
    expect(armed.extras.map(c => c.name)).toEqual(STUDY.map(c => c.name))
    for (const a of [false, undefined, 'true', 1, null]) expect(plannerV1Manifest(m, { armed: a }).extras).toEqual([])
    expect(plannerV1Manifest(m).extras).toEqual([])
  })

  it('EVERY message: the budgeted selection with study armed is IDENTICAL to no study (0 displaced), v1 and routing v2', () => {
    const diffs = TEXTS.map((t, k) => (sig(on.sel[k]) === sig(off.req[k]) ? null : `${t.src} "${t.text}"`)).filter(Boolean)
    const diffsV2 = TEXTS.map((t, k) => (sig(on.selV2[k]) === sig(off.reqV2[k]) ? null : `${t.src} "${t.text}"`)).filter(Boolean)
    // displaced: a non-study capability the request carries without study that the armed request does not
    const displaced = TEXTS.filter((t, k) => off.req[k].names.some(n => !on.req[k].names.includes(n))).length
    const displacedV2 = TEXTS.filter((t, k) => off.reqV2[k].names.some(n => !on.reqV2[k].names.includes(n))).length
    const delta = TEXTS.map((t, k) => on.req[k].bytes - off.req[k].bytes)
    const appended = TEXTS.filter((t, k) => on.req[k].names.some(isStudy)).length
    console.info(`[S4 option B] messages ${TEXTS.length} · displaced v1 ${displaced} · displaced routing-v2 ${displacedV2} · selection diffs ${diffs.length}/${diffsV2.length}`
      + ` · study appended on ${appended} · manifest JSON delta bytes median ${median(delta)} max ${Math.max(...delta)} min ${Math.min(...delta)}`)
    expect(diffs, `${diffs.length} turns' budgeted selection differs`).toEqual([])
    expect(diffsV2, `${diffsV2.length} turns' routing-v2 selection differs`).toEqual([])
    expect(displaced).toBe(0)
    expect(displacedV2).toBe(0)
  })

  it('armed: the request is the budgeted selection with study.* appended at its END (routing and budget cut unchanged)', () => {
    const bad = TEXTS.map((t, k) => {
      const want = [...off.req[k].names, ...onSurface(on.req[k].names, STUDY.map(c => c.name))]
      if (!['study.catalog', 'study.run'].every(n => want.includes(n))) return `${t.src} "${t.text}" (no study.catalog / study.run)`
      const ok = JSON.stringify(on.req[k].names) === JSON.stringify(want)
        && JSON.stringify(on.req[k].routing) === JSON.stringify(off.req[k].routing) && JSON.stringify(on.req[k].over) === JSON.stringify(off.req[k].over)
      return ok ? null : `${t.src} "${t.text}"`
    }).filter(Boolean)
    expect(bad, `${bad.length} armed requests are not selection + study.*`).toEqual([])
    expect(on.req.every(r => r.names.length <= MANIFEST_CONTRACT.limits.maxCapabilities)).toBe(true)
  })

  it('gate off: the v1 request is BYTE-IDENTICAL to no study (registered but not armed; /config without `study`)', () => {
    expect(configOff.armed).toBe(false)
    expect(rearmed).toBe(true)
    const a = TEXTS.filter((t, k) => on.unarmed[k].request !== off.req[k].request).map(t => t.src)
    const b = TEXTS.filter((t, k) => configOff.req[k].request !== off.req[k].request).map(t => t.src)
    expect(a, `${a.length} unarmed requests differ`).toEqual([])
    expect(b, `${b.length} config-off requests differ`).toEqual([])
  })

  it('a FUTURE study.* capability is outside the budget by construction (the domain, never a name list)', () => {
    expect(withZz.full.map(c => c.name)).toContain('study.zz')
    const diffs = TEXTS.map((t, k) => (sig(withZz.sel[k]) === sig(off.req[k]) ? null : t.src)).filter(Boolean)
    expect(diffs).toEqual([])
    const bad = withZz.req.map((r, k) => (JSON.stringify(r.names) === JSON.stringify([...withZz.sel[k].names, ...onSurface(r.names, withZz.full.filter(c => isStudy(c.name)).map(c => c.name))]) && r.names.includes('study.zz') ? null : `${TEXTS[k].src}: ${r.names.slice(-4).join(',')}`)).filter(Boolean)
    expect(bad).toEqual([])
  })

  it('the extras never take a slot: past the per-request limit they are left out whole', () => {
    const mk = (n) => Array.from({ length: n }, (_, i) => ({ name: `x.a${i}`, domain: 'x' }))
    const limit = MANIFEST_CONTRACT.limits.maxCapabilities
    const routed = { manifest: mk(limit - STUDY.length + 1), routing: null }
    expect(withOutsideBudget(routed, STUDY)).toBe(routed)
    const fits = withOutsideBudget({ manifest: mk(limit - STUDY.length), routing: { selected: [] } }, STUDY)
    expect(fits.manifest.length).toBe(limit)
    expect(fits.manifest.slice(0, limit - STUDY.length).map(c => c.name)).toEqual(mk(limit - STUDY.length).map(c => c.name))
    expect(withOutsideBudget(routed, [])).toBe(routed)
  })

  it('source rail: every planner-v1 request builder reads the armed gate (never a hard-coded `armed: true`)', () => {
    const root = path.resolve(__dirname, '../..')
    const call = /plannerV1Manifest\(manifestFor\([^)]*\)\s*,\s*\{\s*armed(?::\s*studyArmed\(\))?\s*\}\)/
    for (const f of ['useAgent.js', 'nl1/interpreter.js', 'qa/capabilityRegression/testing/route.js']) {
      const src = fs.readFileSync(path.join(root, f), 'utf8')
      expect(src, `${f} builds v1's manifest through plannerV1Manifest with the gate`).toMatch(call)
      expect(src, `${f} appends the extras after routing`).toMatch(/withOutsideBudget\(/)
    }
    expect(fs.readFileSync(path.join(root, 'useAgent.js'), 'utf8')).toMatch(/\{\s*armed:\s*studyArmed\(\)\s*\}/)
    expect(fs.readFileSync(path.join(root, 'nl1/interpreter.js'), 'utf8')).toMatch(/\{\s*armed:\s*studyArmed\(\)\s*\}/)
    expect(fs.readFileSync(path.join(root, 'qa/capabilityRegression/testing/route.js'), 'utf8')).toMatch(/armed = studyArmed\(\)/)
  })
})
