// The study model-projection contract vector, browser side (AUDIT S1 condition 1). The same JSON is read by
// tests/test_uct_agent_study_projection_contract.py, so the server's none/shape/values and the browser's
// none/shape/full cannot drift. The ledger types (M1 PR1, ledger/types.js) are checked when present: they are
// globbed, so this file runs before PR1 merges and enforces the vector the moment it does. types.js is not edited here.
import { describe, it, expect } from 'vitest'
import VEC from './contract/studyProjection.contract.json'

const TYPES = Object.values(import.meta.glob('./ledger/types.js', { eager: true }))[0] || null

// the rule the vector encodes, written once: default-deny, none = { type } only
function reference(desc, grant) {
  const g = VEC.map.some(([, b]) => b === grant) ? grant : VEC.default
  if (g === 'none') return { type: desc.type }
  const columns = Array.isArray(desc.columns) ? [...desc.columns] : []
  if (g === 'shape') return { type: desc.type, columns }
  return { type: desc.type, columns, rowCount: Number.isInteger(desc.rowCount) ? desc.rowCount : 0 }
}

describe('study projection contract (contract/studyProjection.contract.json)', () => {
  it('maps the three server levels onto three distinct browser words, none to none', () => {
    expect(VEC.map.map(([a]) => a)).toEqual(['none', 'shape', 'values'])
    expect(new Set(VEC.map.map(([, b]) => b)).size).toBe(3)
    expect(VEC.map[0]).toEqual(['none', 'none'])
    expect(VEC.default).toBe('none')
  })

  it('the expected projections follow the default-deny rule', () => {
    for (const [, grant] of VEC.map) expect(reference(VEC.desc, grant)).toEqual(VEC.expect[grant])
    for (const bad of VEC.browser_denied) expect(reference(VEC.desc, bad)).toEqual(VEC.expect.none)
    for (const c of VEC.edge) expect(reference(c.desc, c.grant)).toEqual(c.expect)
  })

  it.runIf(!!TYPES)('ledger/types.js agrees with the vector (enforced once M1 PR1 is on the branch)', () => {
    expect([...TYPES.MODEL_PROJECTIONS]).toEqual(VEC.map.map(([, b]) => b))
    for (const [, grant] of VEC.map) expect(TYPES.projectDescribeForModel(VEC.desc, grant)).toEqual(VEC.expect[grant])
    for (const bad of VEC.browser_denied) expect(TYPES.projectDescribeForModel(VEC.desc, bad)).toEqual(VEC.expect.none)
    for (const c of VEC.edge) expect(TYPES.projectDescribeForModel(c.desc, c.grant)).toEqual(c.expect)
  })
})
