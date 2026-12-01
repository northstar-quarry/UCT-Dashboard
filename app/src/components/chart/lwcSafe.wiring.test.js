// (2026-11-30, rig run 46490868788: "Value is null" thrown inside the library's Line renderer, production) SOURCE RAIL:
// the writes that hand the library whole series or indicator points go through renderPlan's guard (lwcSafeData /
// lwcSafePoint), so a `{time, value: null}` point is whitespace by the time the library sees it. The guard's own
// behaviour is railed in renderPlan.test.js.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'

const read = (p) => fs.readFileSync(path.resolve(process.cwd(), p), 'utf8')

describe('the series writes are guarded', () => {
  it('StockChart `_applyData`: its full set and its update() both go through the guard', () => {
    const src = read('src/components/StockChart.jsx')
    const at = src.indexOf('const _applyData = (series, data, queued = false) => {')
    expect(at, 'the helper is found').toBeGreaterThan(0)
    const body = src.slice(at, src.indexOf('\n    }\n', at))
    expect(body).toMatch(/series\.setData\(lwcSafeData\(data\)\)/)
    expect(body).toMatch(/series\.update\(\{ \.\.\.lwcSafePoint\(p\) \}/)
    expect(body.match(/series\.(setData|update)\(/g)).toHaveLength(2)
  })

  it('the indicator binder: every setData it makes goes through the guard', () => {
    const src = read('src/components/chart/engine/binder.js')
    const sets = src.match(/\.setData\([^)]*\)?/g) || []
    expect(sets.length).toBeGreaterThan(0)
    for (const s of sets) expect(s, s).toMatch(/\.setData\(lwcSafeData\(/)
  })
})
