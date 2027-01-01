// (2026-12-31) The size of a signal mark nobody gave a size: large enough to find, and never reset by a later edit.
import { describe, expect, it } from 'vitest'
import { applyPatch } from './applyPatch.js'

const env = (ops, baseRevision = 0) => ({ contract: 'uct.authoring.patch/1', baseRevision, disposition: 'change', ops })
const SIG = { type: 'op', name: '>', args: [{ type: 'series', name: 'close' }, { type: 'series', name: 'open' }] }
const create = { op: 'create', name: 'Up bars', placement: 'price', primary: 'sig', outputs: [{ key: 'sig', label: 'Up', tree: SIG }] }
const markerOf = (r) => r.definition.plots.find((p) => p.marker).marker

const build = (op) => applyPatch(null, env([create, { op: 'set_marker', output: 'sig', position: 'belowBar', ...op }]), {})
describe('a mark with no size given', () => {
  it('a new triangle stands half as large again; a dot and a mark with words keep the chart\'s size', () => {
    expect(markerOf(build({ shape: 'triangleUp' })).size).toBe(1.5)
    expect(markerOf(build({ shape: 'circle' })).size).toBeUndefined()
    expect(markerOf(build({ shape: 'triangleUp', text: 'Buy' })).size).toBeUndefined()
    expect(markerOf(build({ shape: 'triangleUp', size: 0.8 })).size).toBe(0.8)
  })
  it('an edit that names no size keeps the one it had', () => {
    const first = build({ shape: 'triangleUp', size: 2 })
    const next = applyPatch(first.definition, env([{ op: 'set_marker', output: 'sig', shape: 'arrowUp', position: 'belowBar', color: '#c9a84c' }], first.revision || 1), {})
    expect(next.ok, JSON.stringify(next).slice(0, 300)).not.toBe(false)
    expect(markerOf(next).size).toBe(2)
  })
})
