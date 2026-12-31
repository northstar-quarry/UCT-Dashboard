// @vitest-environment node
// ⭐ (2026-12-30) THE LAST LETTER IS DRAWN BEFORE THE CHARTS IT DECIDES (createTypedLocal `letterFirst`).
//   LF1 a decided name whose copy is held at once waits for the letter's own frame, then is told, once; its read left with the key
//   LF2 a copy that lands after that frame: told as it lands, as before
//   LF3 (negative) the search closed, or another letter typed, before the frame: never told
//   LF4 (negative) an undecided text asks for no frame; without `letterFirst` a decided name is told in the key's own task
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createTypedLocal } from './typedLocal'
import { _resetReadSchedule } from '../../data/deviceStore/readSchedule'

const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
const ctx = { center: 'SPY', tf: '5', covers: () => true, decided: true }
function lane(o = {}) {
  const frames = [], holds = [], publish = vi.fn(() => true)
  const deviceWarm = vi.fn(() => (o.landing ? new Promise((r) => { holds.push(r) }) : Promise.resolve(true)))
  const t = createTypedLocal({ deviceWarm, devicePaints: () => true, publish, settleMs: 80, timers: { set: () => 1, clear: () => {} },
    ...(o.none ? {} : { letterFirst: vi.fn((fn) => frames.push(fn)) }) })
  return { t, deviceWarm, publish, frames, frame: () => { for (const f of frames.splice(0)) f() }, land: () => { for (const r of holds.splice(0)) r(true) } }
}
beforeEach(() => { _resetReadSchedule() })

describe('LF the letter first', () => {
  it('LF1 the name waits for the letter\'s frame and is told once', async () => {
    const l = lane()
    l.t.report(['NVDA'], ctx)
    expect(l.deviceWarm.mock.calls.map((c) => c[0]), 'the read leaves with the key').toEqual(['NVDA'])
    await flush()
    expect(l.publish, 'the charts drew before the letter').not.toHaveBeenCalled()
    l.frame(); await flush()
    expect(l.publish.mock.calls).toEqual([['SPY', 'NVDA', { decided: true }]])
  })
  it('LF2 a copy that lands later is told as it lands', async () => {
    const l = lane({ landing: true })
    l.t.report(['NVDA'], ctx)
    l.frame(); await flush()
    expect(l.publish, 'CONTROL: nothing landed yet').not.toHaveBeenCalled()
    l.land(); await flush()
    expect(l.publish).toHaveBeenCalledTimes(1)
  })
  it('LF3 (negative) closed, or typed on, before the frame: never told', async () => {
    const l = lane()
    l.t.report(['NVDA'], ctx); await flush()
    l.t.end()
    l.frame(); await flush()
    expect(l.publish).not.toHaveBeenCalled()
    l.t.report(['NVDA'], ctx); await flush()
    l.t.report(['NVDS'], ctx); await flush()
    l.frame(); await flush()
    expect(l.publish.mock.calls.map((c) => c[1])).toEqual(['NVDS'])
  })
  it('LF4 (negative) an undecided text asks for no frame; no `letterFirst`: at once, as before', async () => {
    const l = lane()
    l.t.report(['NVDA', 'NVDL'], { ...ctx, decided: false }); await flush()
    expect(l.frames.length).toBe(0)
    const n = lane({ none: true })
    n.t.report(['NVDA'], ctx); await flush()
    expect(n.publish).toHaveBeenCalledTimes(1)
  })
})
