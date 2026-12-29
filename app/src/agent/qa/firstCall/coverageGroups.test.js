// FIRST-CALL COVERAGE SET: shape rail (capability-selection investigation 2026-12-07).
// coverage-groups.json labels the routing groups no other labelled set covers. It is NOT part of the first-call ratchet
// until an AUDIT review; this file only keeps the set honest: every expected action is registered on the charts surface
// and belongs to the group the case names, every case id is unique, and every covered group has at least 3 cases.
// The miss rates are measured by the analysis kit (branch agent/pl/capsel-analysis, tools/capsel/README.md).
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { manifestFor } from '../../capabilities'
import { groupOfAction, GROUPS } from '../../routing'
import { registerCatalog } from '../capabilityRegression/testing/registry'

await registerCatalog()
const SET = JSON.parse(fs.readFileSync(path.join(__dirname, 'coverage-groups.json'), 'utf8'))

describe('the first-call coverage set (coverage-groups.json)', () => {
  const names = new Set(manifestFor({ surface: 'charts', createIndicator: true, manageIndicators: true }).map(c => c.name))
  it('every expected action is registered and sits in the group the case names', () => {
    const bad = SET.cases.flatMap(c => c.expect.ops.map(o => o.a)
      .filter(a => !names.has(a) || groupOfAction(a) !== c.group || !c.expect.groups.includes(c.group))
      .map(a => `${c.id}: ${a}`))
    expect(bad).toEqual([])
  })
  it('ids are unique; every covered group has at least 3 cases; every group named exists', () => {
    const ids = SET.cases.map(c => c.id)
    expect(new Set(ids).size).toBe(ids.length)
    const per = {}
    for (const c of SET.cases) per[c.group] = (per[c.group] || 0) + 1
    expect(Object.entries(per).filter(([, n]) => n < 3)).toEqual([])
    expect(Object.keys(per).filter(g => !GROUPS.some(x => x.id === g))).toEqual([])
    expect(Object.keys(per).length).toBeGreaterThanOrEqual(30)
  })
})
