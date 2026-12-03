// @vitest-environment node
// A W / M DEVICE READ THAT FAILS (TERM-033, review of #3769). source.js reads a W / M pack copy (and the D copy it joins)
// from the device client. When that read throws (the client's getBars rejects, the join throws), the answer is a MISS
// (null: the chart asks the server, as for a key the device does not hold), never an error, and it is COUNTED
// (`deviceReadFailures`), as the client's load is, so a page whose W / M reads fail says so instead of reading like a
// device that holds nothing.
//   R1  a W read whose getBars REJECTS answers null and counts one failure;
//   R2  CONTROL: a W read the device simply does not hold (getBars resolves null) answers null and counts NOTHING.
import { describe, it, expect } from 'vitest'
import { createDeviceSource, deviceReadFailures } from './source'

const W = new Set(['W'])
const sourceOver = (getBars) => createDeviceSource({ current: () => ({ getBars }), load: () => null, tfs: W, packTfs: W })

describe('a W / M device read that fails is a counted miss', () => {
  it('R1: getBars rejects: null (the chart asks the server), and the failure is counted', async () => {
    const before = deviceReadFailures()
    const ds = sourceOver(() => Promise.reject(new Error('the worker went away')))
    expect(await ds.read('SIM', 'W')).toBeNull()
    expect(deviceReadFailures(), 'one failed read, counted').toBe(before + 1)
  })

  it('R2 CONTROL: a key the device does not hold (null) is a miss and counts nothing', async () => {
    const before = deviceReadFailures()
    const ds = sourceOver(() => Promise.resolve(null))
    expect(await ds.read('SIM', 'W')).toBeNull()
    expect(deviceReadFailures(), 'not a failure').toBe(before)
  })
})
