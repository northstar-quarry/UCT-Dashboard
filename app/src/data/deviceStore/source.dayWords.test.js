// The source hands the bar store a D copy's words (2026-12-19): `seedAsof` (the pack's as-of session of a copy that is its
// rows alone, engine.js) and `noDayRow` (the server's "no row today", live.js); null when the copy says none. persist puts
// them on the entry (reducer `deviceSeedAsof` / `deviceNoDayRow`), and status.deviceDayProvenOf reads them.
import { describe, it, expect } from 'vitest'
import { createDeviceSource } from './source'

const cols = (words) => {
  const t = Float64Array.of(1_797_206_400, 1_797_292_800, 1_797_379_200)
  return Object.freeze({ t, o: t.map(() => 1), h: t.map(() => 2), l: t.map(() => 0.5), c: t.map(() => 1.5), v: t.map(() => 10), through: 1_797_465_600, ...words })
}

describe('source: the D words', () => {
  it('a worded copy names them, peeked or read; a copy with none names null', async () => {
    const cases = [
      [{ seedAsof: '2026-12-11' }, { seedAsof: '2026-12-11', noDayRow: null }],
      [{ seedAsof: '2026-12-08', noDayRow: '2026-12-09' }, { seedAsof: '2026-12-08', noDayRow: '2026-12-09' }],
      [{}, { seedAsof: null, noDayRow: null }],
      [{ seedAsof: 20261211, noDayRow: true }, { seedAsof: null, noDayRow: null }],
    ]
    for (const [words, want] of cases) {
      const client = { peekBars: () => cols(words), getBars: async () => cols(words) }
      const src = createDeviceSource({ load: async () => client, current: () => client })
      expect(src.peek('AAA', 'D'), JSON.stringify(words)).toMatchObject(want)
      expect(await src.read('AAA', 'D')).toMatchObject(want)
    }
  })
})
