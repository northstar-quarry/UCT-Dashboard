// (2026-12-29) The source hands the bar store a D copy's word (`dayOk`, engine.js `_dayOkOf`: the as-of session of a copy the
// build named the server's whole daily); null when it says none. persist puts it on the entry (reducer `deviceDayOk`).
import { describe, it, expect } from 'vitest'
import { createDeviceSource } from './source'

const cols = (words) => {
  const t = Float64Array.of(1_797_206_400, 1_797_292_800, 1_797_379_200)
  return Object.freeze({ t, o: t.map(() => 1), h: t.map(() => 2), l: t.map(() => 0.5), c: t.map(() => 1.5), v: t.map(() => 10), through: 1_797_465_600, ...words })
}

describe('source: the daily word', () => {
  it.each([[{ dayOk: '2026-12-11' }, '2026-12-11'], [{}, null], [{ dayOk: true }, null], [{ dayOk: 20261211 }, null]])('%j: %s', async (words, want) => {
    const client = { peekBars: () => cols(words), getBars: async () => cols(words) }
    const src = createDeviceSource({ load: async () => client, current: () => client })
    expect(src.peek('AAA', 'D').dayOk).toBe(want)
    expect((await src.read('AAA', 'D')).dayOk).toBe(want)
  })
})
