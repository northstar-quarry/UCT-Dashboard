// THE DEVICE'S WORD THAT THE SERVER HOLDS NO ROW OF TODAY REACHES THE BAR STORE (2026-12-29; live.js `noDayRow`, read by
// barStore/quietDaily.js). Before, it stopped at the W / M join (resample.periodKnown).
//   N1 a D copy with the word: the hit carries it; without: null
//   N2 a W / M derived from that D copy (a ticker the build names), and one joined to its pack: the hit carries it
//   N3 a W / M whose D copy holds today: null
import { describe, it, expect } from 'vitest'
import { createDeviceSource } from './source'
import { composeServed } from './resample'
import { setDeviceWmNamed } from './tfs'

const NOW = Date.UTC(2026, 11, 9, 17, 0)               // Wed 2026-12-09 12:00 ET
const u = (iso) => Date.parse(`${iso}T00:00:00Z`) / 1000
const cols = (isos, extra = {}) => {
  const f = (v) => Float64Array.from(isos, () => v)
  return Object.freeze({ t: Float64Array.from(isos, u), o: f(10), h: f(12), l: f(9), c: f(11), v: f(100), whole: true, build: '20261208T0000Z', through: NOW / 1000 - 60, ...extra })
}
const DAYS = ['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08']
const quiet = cols(DAYS, { noDayRow: '2026-12-09' })
const busy = cols([...DAYS, '2026-12-09'], { forming: 'D' })
const sourceOf = (d) => createDeviceSource({ load: () => {}, now: () => NOW, tfs: new Set(['1', 'D']), packTfs: new Set(),
  current: () => ({ peekBars: (_s, tf) => (tf === 'D' ? d : null), getBars: async (_s, tf) => (tf === 'D' ? d : null), wmFromDaily: () => true }) })

describe('noDayRow on the device hit', () => {
  it('N1 a daily copy', () => {
    expect(sourceOf(quiet).peek('QUIT', 'D').noDayRow).toBe('2026-12-09')
    expect(sourceOf(busy).peek('BUSY', 'D').noDayRow).toBe(null)
  })
  it('N2, N3 a week and a month', () => {
    setDeviceWmNamed(true)
    try {
      for (const tf of ['W', 'M']) {
        const q = sourceOf(quiet).peek('QUIT', tf), b = sourceOf(busy).peek('BUSY', tf)
        expect([q?.n > 0, b?.n > 0], `NON-VACUITY: ${tf} derived`).toEqual([true, true])
        expect([q.noDayRow, b.noDayRow], tf).toEqual(['2026-12-09', null])
      }
    } finally { setDeviceWmNamed(false) }
    const pack = cols(['2026-11-27', '2026-12-04', '2026-12-11'], { pack: true, asof: '2026-12-08' })
    const long = ['2026-11-30', '2026-12-01', ...DAYS]
    expect(composeServed(pack, cols(long, { noDayRow: '2026-12-09' }), 'W', NOW)).toMatchObject({ why: 'ok', cols: { noDayRow: '2026-12-09' } })
    const other = composeServed(pack, cols([...long, '2026-12-09'], { forming: 'D' }), 'W', NOW)
    expect([other.why, 'noDayRow' in other.cols]).toEqual(['ok', false])
  })
})
