// app/src/components/chart/engine/doorVerify/__tests__/doorVerifyDisclosures.test.js
//
// ⭐ (2026-12-10) THE DOOR HEARS THE ENGINE'S DISCLOSURES. `answer()` hands `door_self_verify` the `meta.disclosures` of
// the document it ran (what the chart could not reproduce as written), so the reply can say it
// (`door_self_verify.dropped_line`). Before, the answer carried `{meta, columns}` only and the member was told nothing.
import { describe, it, expect } from 'vitest'

import { answer, disclosuresOf } from '../doorVerifyEntry.js'

const BARS = Array.from({ length: 80 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100 + i, h: 102 + i, l: 99 + i, c: 101 + i, v: 1000 }))
const ASKED = `//@version=6
indicator("area dashed")
plot(close, "Area", style = plot.style_area, linestyle = plot.linestyle_dashed)
`
const PLAIN = `//@version=6
indicator("plain")
plot(close, "Close")
`

describe('the door answer carries the engine\'s disclosures', () => {
  it('a visual the engine does not reproduce (a dashed AREA plot) rides on the answer, in the engine\'s own sentence', () => {
    const a = answer({ lane: 'pine', source: ASKED, bars: BARS, sym: 'SPY', tf: 'D' })
    expect(a.ok, JSON.stringify(a).slice(0, 300)).toBe(true)
    expect(a.disclosures.length).toBeGreaterThan(0)
    expect(a.disclosures.map((d) => d.note).join(' ')).toMatch(/linestyle.*not reproduced on an area plot/)
  })
  it('CONTROL: a script the engine reproduces whole carries none', () => {
    const a = answer({ lane: 'pine', source: PLAIN, bars: BARS, sym: 'SPY', tf: 'D' })
    expect(a.ok).toBe(true)
    expect(a.disclosures).toEqual([])
  })
  it('disclosuresOf keeps member sentences only, bounded', () => {
    const def = { meta: { disclosures: [{ name: 'a', note: 'x' }, { name: 'b', note: '  ' }, null, { note: 7 },
      ...Array.from({ length: 12 }, (_, i) => ({ name: `n${i}`, note: `note ${i}` }))] } }
    const got = disclosuresOf(def)
    expect(got[0]).toEqual({ name: 'a', note: 'x' })
    expect(got).toHaveLength(8)
    expect(disclosuresOf({})).toEqual([])
  })
})
