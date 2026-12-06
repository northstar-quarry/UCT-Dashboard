// ⭐ Design A4: COVERAGE OVER THE DEV SETS. Real builds from the capability-sweep dev runs (never the holdout) must keep
// the readings they had, and every catalogue reading must be met by at least one real build. Mutant that must turn this
// red: delete (or break) any recogniser.
import { describe, it, expect } from 'vitest'
import FIXTURE from './readings.devset.fixture.json'
import { READINGS_CATALOGUE, readingsOf } from './readings'

const defOf = (ast) => ({ meta: { name: 't' }, compute: { kind: 'ast', ast }, plots: [{ key: 'v', style: 'line' }] })

describe('dev-set coverage', () => {
  it('every dev build keeps its readings', () => {
    for (const item of FIXTURE.items) {
      const ids = [...new Set(readingsOf(defOf(item.tree)).filter((r) => r.kind === 'interpretation').map((r) => r.id))].sort()
      expect(ids, `${item.set} ${item.item}.${item.key}`).toEqual(item.ids)
    }
  })
  it('every catalogue reading is met by a real dev build', () => {
    const met = new Set(FIXTURE.items.flatMap((i) => i.ids))
    for (const e of READINGS_CATALOGUE) expect(met.has(e.id), e.id).toBe(true)
  })
})
