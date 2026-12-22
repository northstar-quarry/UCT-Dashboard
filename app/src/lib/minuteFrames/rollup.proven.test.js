// @vitest-environment node
// rollup.applyProven (2026-12-21; rollup.js header "A HOLE PROVEN SYMBOL BY SYMBOL"): a patch's rows for ONE symbol,
// merged as the minutes it lacked, and that symbol's buckets whole again; nobody else's.
//   V1 the proven rows land exactly where the whole day's would (the held buckets and a new one); its partial lifts, the
//      other symbol stays partial; a second application changes nothing
//   V2 an EARLY file's row of the hole minute is REPLACED exactly by the patch's; a symbol the early file gave a bar the
//      patch does not is not taken at all (its hole stays)
//   V3 a proof outside any gap, and D / 60e, are untouched
import { describe, it, expect } from 'vitest'
import { createMinuteRollup } from './rollup'

const T0 = Math.floor(Date.UTC(2026, 10, 18, 15, 0) / 60000)       // 10:00 ET, unix minute
const TFS = ['1', '5', '15', '30', '60', '60e', 'D']
function sinkLog() {
  const bars = new Map()
  const said = []
  return { bars, said, upsert(sym, tf, bar) { bars.set(`${sym}|${tf}|${bar.t}`, { ...bar }) }, stale() {}, gap() {},
    proven: (sym, ranges) => said.push([sym, ranges]) }
}
const row = (k) => [10 + k, 10.5 + k, 9.5 + k, 10.2 + k, 100 + k]
const bar = (s, sym, tf, t) => s.bars.get(`${sym}|${tf}|${t}`)

function day({ hole = true, early = null } = {}) {
  const s = sinkLog()
  const r = createMinuteRollup({ sink: s, tfs: TFS })
  for (let k = 0; k < 4; k++) for (const sym of ['AAA', 'BBB']) r.applyMinute(sym, T0 + k, ...row(k))
  if (early) r.applyMinute('AAA', T0 + 4, ...early)               // an early file's row of 10:04, before the hole
  if (!hole) { for (const sym of ['AAA', 'BBB']) r.applyMinute(sym, T0 + 4, ...row(4)) }
  else r.markGap(T0 + 4, T0 + 4, { reason: 'not-published' })
  for (let k = 5; k < 7; k++) for (const sym of ['AAA', 'BBB']) r.applyMinute(sym, T0 + k, ...row(k))
  return { s, r }
}

describe('a hole proven for one symbol', () => {
  it('V1 lands exactly where the whole day would, lifts its partial only, and once', () => {
    const whole = day({ hole: false })
    const { s, r } = day()
    const t5 = (T0 + 0) * 60, t5b = (T0 + 5) * 60
    expect(bar(s, 'AAA', '5', t5).partial).toBe(true)
    expect(r.applyProven('AAA', [[T0 + 4, ...row(4)]], [[T0 + 4, T0 + 4]])).toBe(1)
    for (const tf of ['1', '5', '15', '30', '60']) {
      for (const t of [t5, t5b, (T0 + 4) * 60]) {
        const want = bar(whole.s, 'AAA', tf, t)
        if (want) expect(bar(s, 'AAA', tf, t)).toEqual(want)
      }
    }
    expect(bar(s, 'AAA', '5', t5).partial).toBeUndefined()
    expect(bar(s, 'BBB', '5', t5).partial).toBe(true)                 // not proven for BBB
    expect(r.provenOf('AAA')).toEqual([[T0 + 4, T0 + 4]])
    expect(s.said).toEqual([['AAA', [[T0 + 4, T0 + 4]]]])
    const v = bar(s, 'AAA', '15', t5).v
    expect(r.applyProven('AAA', [[T0 + 4, ...row(4)]], [[T0 + 4, T0 + 4]])).toBe(0)
    expect(bar(s, 'AAA', '15', t5).v).toBe(v)
    // D and the 60e clock grid stay partial (no patch carries the day's volume or an extended minute)
    expect(bar(s, 'AAA', 'D', Date.UTC(2026, 10, 18) / 1000).partial).toBe(true)
    // a later bucket of the proven symbol is not partial; the other's is
    r.applyMinute('AAA', T0 + 15, ...row(15))
    r.applyMinute('BBB', T0 + 15, ...row(15))
    expect(bar(s, 'AAA', '30', T0 * 60).partial).toBeUndefined()
    expect(bar(s, 'BBB', '30', T0 * 60).partial).toBe(true)
  })

  it('V2 an early file\'s row is replaced exactly; a bar the patch denies keeps the hole', () => {
    const whole = day({ hole: false })
    const early = [10.4, 10.45, 10.35, 10.4, 7]                          // inside the minute's true range: exact replace
    const { s, r } = day({ early })
    expect(r.applyProven('AAA', [[T0 + 4, ...row(4)]], [[T0 + 4, T0 + 4]], new Map([[T0 + 4, early]]))).toBe(1)
    for (const tf of ['1', '5', '15']) expect(bar(s, 'AAA', tf, tf === '1' ? (T0 + 4) * 60 : T0 * 60)).toEqual(bar(whole.s, 'AAA', tf, tf === '1' ? (T0 + 4) * 60 : T0 * 60))
    const d2 = day({ early })
    expect(d2.r.applyProven('AAA', [], [[T0 + 4, T0 + 4]], new Map([[T0 + 4, early]]))).toBe(0)
    expect(d2.r.provenOf('AAA')).toEqual([])
    expect(bar(d2.s, 'AAA', '5', T0 * 60).partial).toBe(true)
    const d3 = day({ early })                                           // the rollup's own memory says so too
    expect(d3.r.applyProven('AAA', [], [[T0 + 4, T0 + 4]])).toBe(0)
  })

  it('V3 a proof outside every gap takes nothing', () => {
    const { s, r } = day()
    expect(r.applyProven('AAA', [[T0 + 3, 1, 1, 1, 1, 1]], [[T0 + 3, T0 + 3]])).toBe(0)
    expect(bar(s, 'AAA', '1', (T0 + 3) * 60).o).toBe(row(3)[0])
    expect(s.said).toEqual([])
  })
})
