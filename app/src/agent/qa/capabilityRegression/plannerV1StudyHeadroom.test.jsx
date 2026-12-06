// PINNED INVARIANT (2026-12-05, ROUTING-ROOT-CAUSE §8 item 8, corrected by measurement): the outside-budget extras
// (study.*, appended AFTER routing for an armed admin: capabilities.js plannerV1Manifest + withOutsideBudget) must always
// fit in the room every router leaves under the server's per-request limit: extras ≤ limit − router budget.
// Today: limit 60, budget 55 (legacy v1, routing v2 and NL-1 alike), extras 2 (study.catalog, study.run) — no request can
// reach the cliff (measured over the corpus + golden steps: the largest armed request is 55 + 2 = 57).
// THE CLIFF: withOutsideBudget leaves the extras out WHOLE when routed + extras > limit. A 4th–6th study.* capability
// (extras > 5) would silently drop the whole study domain on every full-budget turn. This rail makes that a CI failure
// instead: raise the headroom (limit / budget) or fold capabilities, never let the domain drop. No runtime change.
import { describe, it, expect } from 'vitest'
import { registerCatalog, ALL_KINDS } from './testing/registry'
import { pinClock } from './testing/clock'
import { studyArmed } from '../../capabilities/study'
import { manifestFor, plannerV1Manifest, registerCapability, MANIFEST_CONTRACT } from '../../capabilities'
import { NL1_LIMIT, NL1_BUDGET } from '../../nl1/selection'

pinClock()
await registerCatalog(ALL_KINDS)                 // the whole catalog, the `study` flag on: armed

const LIMIT = MANIFEST_CONTRACT.limits.maxCapabilities
// every router that packs v1's budgeted pool before the extras are appended: legacy v1 + routing v2 (same opts) and NL-1
const ROUTERS = [
  { id: 'v1/routing-v2', limit: LIMIT, budget: Math.min(MANIFEST_CONTRACT.routingThreshold, LIMIT) },
  { id: 'nl1', limit: NL1_LIMIT, budget: Math.min(NL1_BUDGET, NL1_LIMIT) },
]
// every armed configuration a v1 request is built with (surface × the indicator flags useAgent / nl1 pass)
const CONFIGS = []
for (const surface of ['charts', 'terminal']) for (const createIndicator of [true, false]) for (const manageIndicators of [true, false])
  CONFIGS.push({ surface, createIndicator, manageIndicators })

const extrasOf = (cfg) => plannerV1Manifest(manifestFor(cfg), { armed: true }).extras
const violations = () => {
  const out = []
  for (const cfg of CONFIGS) {
    const n = extrasOf(cfg).length
    for (const r of ROUTERS) if (n > r.limit - r.budget)
      out.push(`${JSON.stringify(cfg)} ${r.id}: ${n} outside-budget extras > limit ${r.limit} − budget ${r.budget} = ${r.limit - r.budget}`)
  }
  return out
}

describe('outside-budget headroom: the study.* extras always fit beside a full routing budget (no silent domain drop)', () => {
  it('the catalog is armed and carries study.* on every configuration', () => {
    expect(studyArmed()).toBe(true)
    for (const cfg of CONFIGS) expect(extrasOf(cfg).map(c => c.name), JSON.stringify(cfg)).toEqual(expect.arrayContaining(['study.catalog', 'study.run']))
  })

  it('EVERY armed configuration × router: extras ≤ limit − budget', () => {
    const bad = violations()
    expect(bad, 'THE CLIFF: withOutsideBudget drops the whole outside-budget domain when routed + extras > limit. '
      + 'Adding a study.* capability past the headroom silently removes study from every full-budget turn. '
      + 'Raise the headroom or fold capabilities.\n' + bad.join('\n')).toEqual([])
  })

  it('control: the rail fires when a future study.* capability passes the headroom (synthetic, unregistered after)', () => {
    const room = Math.min(...ROUTERS.map(r => r.limit - r.budget))
    const need = room - extrasOf(CONFIGS[0]).length + 1
    const undo = Array.from({ length: need }, (_, i) => registerCapability({ name: `study.zzHeadroom${i}`, surfaces: ['charts', 'terminal'],
      target: 'market', query: true, localOnly: true, summary: 'synthetic future study capability (test only)',
      args: { type: 'object', properties: {}, required: [], additionalProperties: false }, answer: async () => 'zz' }))
    try {
      expect(extrasOf(CONFIGS[0]).length).toBe(room + 1)
      expect(violations().length).toBeGreaterThan(0)
    } finally { undo.forEach(u => u()) }
    expect(violations()).toEqual([])
  })
})
