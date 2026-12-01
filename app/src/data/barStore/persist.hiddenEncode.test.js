// ⚡ (2026-11-30) A WRITE WHILE THE PAGE IS HIDDEN ENCODES AT ONCE. The persist encode is sliced so an input can run between
// its slices (#3479); with the page hidden no input can arrive, and every slice's yield is a timer the hidden tab throttles.
//   PH1 hidden: the encode runs synchronously, so the memory write lands inside writeOnce's own call
//   PH2 the control: visible, the sliced encode is awaited, so the memory write lands after the call returns
//   PH3 the IndexedDB write is asked for no rows back (a chunked write then reads only what its merge needs)
import { describe, it, expect, afterEach } from 'vitest'
import { createPersist } from './persist'

const t0 = 1_780_000_000 - (1_780_000_000 % 300)
const bars = Array.from({ length: 400 }, (_, i) => Object.freeze({ t: t0 + i * 300, o: 1, h: 2, l: 0.5, c: 1.5, v: 10 }))
const s = Object.freeze({ key: 'HID_5', tf: '5', bars, restSeen: true, sealedSpans: [], completeThrough: null, baseRev: 1, gen: 1 })
const registry = { peek: () => s, getSnapshot: () => s, subscribe: () => () => {} }

function setHidden(v) { Object.defineProperty(document, 'hidden', { configurable: true, get: () => v }) }
afterEach(() => { delete document.hidden })

function make() {
  const calls = { mem: 0, idbOpts: null }
  const io = {
    memPeekEntry: () => null, idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutHistory: async () => null,
    memPutMonotonic: () => { calls.mem += 1 },
    idbPutMonotonic: async (_s, _t, _r, opts) => { calls.idbOpts = opts; return null },
  }
  return { p: createPersist({ registry, io, device: null }), calls }
}

describe('a write while the page is hidden encodes at once', () => {
  it('PH1 hidden: the memory write lands inside the call', async () => {
    setHidden(true)
    const { p, calls } = make()
    const done = p.writeOnce('HID_5')
    expect(calls.mem, 'the encode yielded although the page is hidden').toBe(1)
    await done
  })

  it('PH2 visible: the sliced encode is awaited (the control)', async () => {
    setHidden(false)
    const { p, calls } = make()
    const done = p.writeOnce('HID_5')
    expect(calls.mem).toBe(0)
    await done
    expect(calls.mem).toBe(1)
  })

  it('PH3 the IndexedDB write asks for no rows back', async () => {
    setHidden(false)
    const { p, calls } = make()
    await p.writeOnce('HID_5')
    expect(calls.idbOpts?.returnRows).toBe(false)
  })
})
