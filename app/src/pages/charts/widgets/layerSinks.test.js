// ⚡ (2026-11-30) one settings sink per double-buffer layer (layerSinks.js): the identity never moves with the layer's role,
// and the write is the role's at the call
//   S1 the write of each role: forced / pinned keep the widget's session and preset; the front asks beforeSession; others plain
//   S2 the role is read at the CALL: the same function writes as the front, then (after a flip) as a hidden layer
import { describe, it, expect, vi } from 'vitest'
import { makeLayerSink } from './layerSinks'

function setup(role) {
  const roleRef = { current: role }
  const persist = vi.fn()
  const before = vi.fn()
  const w = { persist: { current: persist }, stored: { current: { preset: 'custom', extendedHoursShading: false } }, ext: { current: false },
    before: { current: before }, showsExtended: (s) => !!s.extendedHoursShading }
  return { roleRef, persist, before, sinks: [0, 1, 2].map((i) => makeLayerSink(i, roleRef, w)) }
}

describe('layer sinks', () => {
  it('S1 each role writes as before', () => {
    const { persist, before, sinks } = setup({ extOn: true, front: 0, exts: [null, true, null], pins: [false, false, true] })
    sinks[1]({ extendedHoursShading: true, look: 1 })   // forced
    expect(persist).toHaveBeenLastCalledWith({ extendedHoursShading: false, look: 1, preset: 'custom' })
    sinks[2]({ extendedHoursShading: true, look: 2, preset: 'x' })   // pinned
    expect(persist).toHaveBeenLastCalledWith({ extendedHoursShading: false, look: 2, preset: 'custom' })
    sinks[0]({ extendedHoursShading: true, look: 3 })   // front: a session change asks first
    expect(before).toHaveBeenCalledWith(true)
    expect(persist).toHaveBeenLastCalledWith({ extendedHoursShading: true, look: 3 })
  })
  it('S1b the session flip off: every layer writes plainly', () => {
    const { persist, before, sinks } = setup({ extOn: false, front: 0, exts: [null, true, null] })
    sinks[1]({ extendedHoursShading: true })
    expect(persist).toHaveBeenLastCalledWith({ extendedHoursShading: true })
    expect(before).not.toHaveBeenCalled()
  })
  it('S2 (red first) one function per layer; its role is the one at the call', () => {
    const { roleRef, persist, before, sinks } = setup({ extOn: true, front: 0, exts: [null, null, null], pins: [false, false, false] })
    const s1 = sinks[1]
    s1({ extendedHoursShading: true })
    expect(before, 'a hidden layer asked as the front').not.toHaveBeenCalled()
    roleRef.current = { extOn: true, front: 1, exts: [null, null, null], pins: [false, false, false] }   // the flip
    s1({ extendedHoursShading: true })
    expect(before, 'the same function, now the front, did not ask').toHaveBeenCalledTimes(1)
    roleRef.current = { extOn: true, front: 0, exts: [null, true, null], pins: [false, false, false] }   // now forced
    s1({ extendedHoursShading: true, look: 5 })
    expect(persist).toHaveBeenLastCalledWith({ extendedHoursShading: false, look: 5, preset: 'custom' })
  })
})
