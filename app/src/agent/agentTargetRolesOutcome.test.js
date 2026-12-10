// TARGET vs REFERENCE: the ledger's mapping of the role check's record kind (AUDIT-2 / integration census, 12-09). useAgent records
// `clarify-target-role` when it asks which chart should change; the ledger must settle it exactly as the other chart pick
// (`clarify-target`): asked, a pick — not merely have a key.
import { describe, it, expect } from 'vitest'
import { OUTCOME_MAP } from './ledger/outcomes.js'

describe('clarify-target-role in OUTCOME_MAP', () => {
  it('maps to exactly { outcome: asked, cause: pick }, the same as clarify-target', () => {
    expect(OUTCOME_MAP['clarify-target-role']).toEqual({ outcome: 'asked', cause: 'pick' })
    expect(OUTCOME_MAP['clarify-target-role']).toEqual(OUTCOME_MAP['clarify-target'])
  })
})
