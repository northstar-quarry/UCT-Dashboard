// Research S4-3 (AUDIT): the Guide never promises a planner-v2-only capability. No GUIDE_FEATURES entry may name, in its
// `caps`, a capability whose domain is in PLANNER_V2_ONLY_DOMAINS (`study`): planner v1 never offers those
// (qa/capabilityRegression/plannerV1StudyExclusion.test.jsx), so a walkthrough for one would teach a v1 member a request
// that cannot run. Keyed on the DOMAIN (the name's prefix, as capabilities.js derives a capability's domain).
import { describe, it, expect } from 'vitest'
import { GUIDE_FEATURES } from './guide/registry'
import { PLANNER_V2_ONLY_DOMAINS } from './capabilities'

const domainOf = (name) => String(name || '').split('.')[0]

/** Every (feature id, capability) pair that names a planner-v2-only domain. */
export function v2OnlyGuideCaps(features) {
  const out = []
  for (const f of features || []) for (const c of [].concat(f?.caps || [])) if (PLANNER_V2_ONLY_DOMAINS.includes(domainOf(c))) out.push(`${f.id}: ${c}`)
  return out
}

describe('the Guide names no planner-v2-only capability', () => {
  it('no GUIDE_FEATURES entry names a study.* (or any v2-only domain) capability', () => {
    expect(GUIDE_FEATURES.length).toBeGreaterThan(10)
    expect(v2OnlyGuideCaps(GUIDE_FEATURES)).toEqual([])
  })
  it('mutant: a synthetic feature with caps ["study.run"] is caught (and a future study.* too)', () => {
    expect(v2OnlyGuideCaps([...GUIDE_FEATURES, { id: 'zzResearch', caps: ['study.run'] }])).toEqual(['zzResearch: study.run'])
    expect(v2OnlyGuideCaps([{ id: 'zzFuture', caps: 'study.zz' }])).toEqual(['zzFuture: study.zz'])
  })
})
