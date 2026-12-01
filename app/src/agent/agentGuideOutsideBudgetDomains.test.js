// Research S4-3 (AUDIT; owner option B 11-30): the Guide never names an OUTSIDE-BUDGET capability. No GUIDE_FEATURES entry
// may name, in its `caps`, a capability whose domain is in OUTSIDE_BUDGET_DOMAINS (`study`). The Guide advertises a feature
// from the WHOLE manifest (guide/registry.js guideFeatures: manifestFor(ctx)), but planner v1 offers these only to an armed
// admin and only AFTER its budgeted routing — left out of a request whole when appending them would pass the server's
// per-request limit (capabilities.js withOutsideBudget; qa/capabilityRegression/plannerV1StudyOutsideBudget.test.jsx). A
// walkthrough for one could teach a request that one turn does not carry. Keyed on the DOMAIN (the name's prefix, as
// capabilities.js derives a capability's domain), so a future study.* is covered too.
import { describe, it, expect } from 'vitest'
import { GUIDE_FEATURES } from './guide/registry'
import { OUTSIDE_BUDGET_DOMAINS } from './capabilities'

const domainOf = (name) => String(name || '').split('.')[0]

/** Every (feature id, capability) pair that names an outside-budget domain. */
export function outsideBudgetGuideCaps(features) {
  const out = []
  for (const f of features || []) for (const c of [].concat(f?.caps || [])) if (OUTSIDE_BUDGET_DOMAINS.includes(domainOf(c))) out.push(`${f.id}: ${c}`)
  return out
}

describe('the Guide names no outside-budget capability', () => {
  it('no GUIDE_FEATURES entry names a study.* (or any outside-budget domain) capability', () => {
    expect(OUTSIDE_BUDGET_DOMAINS).toContain('study')
    expect(GUIDE_FEATURES.length).toBeGreaterThan(10)
    expect(outsideBudgetGuideCaps(GUIDE_FEATURES)).toEqual([])
  })
  it('mutant: a synthetic feature with caps ["study.run"] is caught (and a future study.* too)', () => {
    expect(outsideBudgetGuideCaps([...GUIDE_FEATURES, { id: 'zzResearch', caps: ['study.run'] }])).toEqual(['zzResearch: study.run'])
    expect(outsideBudgetGuideCaps([{ id: 'zzFuture', caps: 'study.zz' }])).toEqual(['zzFuture: study.zz'])
  })
})
