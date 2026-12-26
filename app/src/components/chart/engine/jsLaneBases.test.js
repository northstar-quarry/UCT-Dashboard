// ⭐⭐ (2026-12-20, set N N145 x3) `bar.ta.bases()`: flat base, cup with handle, double bottom, each from its own peak after
// a prior advance, in weeks, with the breakout on the first close above its pivot. Hand-built daily paths.
// ⭐⭐ (2026-12-21, P5599 x6: 13 of 30 against 8 of 30) the answer is the NEWEST base and says where it stands (status, age),
// a base stays armed after one high pokes over its peak, the shape's corners are handed over, and the worked example the
// writer is given draws a cup as a cup.
import { beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import nodePath from 'node:path'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import TABLE from './jsLane/helperTable.json'

let Q
beforeAll(async () => { Q = await loadSandbox() })
const ramp = (a, b, n) => Array.from({ length: n }, (_, k) => a + (b - a) * (k + 1) / n)
const UP = [50, ...ramp(50, 100, 40)]                                  // bar 40 closes 100: the peak (high 100.5)
const mk = (closes, step = 86400) => closes.map((c, i) => ({ t: 1767225600 + i * step, o: c, h: c + 0.5, l: c - 0.5, c, v: 100 }))
const KIND = { flat: 1, 'cup-handle': 2, 'double-bottom': 3 }
const STATUS = { forming: 1, breakout: 2, failed: 3 }
const run = (bars, opts = '') => {
  const src = `indicator({ name: 'b', pane: 'own', outputs: { k: { type: 'value' }, p: { type: 'value' }, s: { type: 'value' }, e: { type: 'value' }, br: { type: 'value' }, w: { type: 'value' }, st: { type: 'value' }, age: { type: 'value' }, bb: { type: 'value' }, old: { type: 'value' } },
    compute(bar) { const b = bar.ta.bases(${opts}); if (b.kind && bar.isLast) bar.polyline('shape', b.points)
      return { k: ${JSON.stringify(KIND)}[b.kind] || 0, p: b.pivot, s: b.start, e: b.end, br: b.breakout ? 1 : 0, w: b.weeks, st: ${JSON.stringify(STATUS)}[b.status] || 0, age: b.age, bb: b.breakoutBar, old: 'last' in b ? 1 : 0 } } })`
  const r = runScript(Q, src, { bars, inputs: {} })
  if (r.error) throw new Error(JSON.stringify(r.error))
  const c = (k) => Array.from(r.columns[k], (v) => (Number.isFinite(v) ? v : null))
  const shape = r.drawings.find((d) => d.kind === 'polyline')
  return { k: c('k'), p: c('p'), s: c('s'), e: c('e'), br: c('br'), w: c('w'), st: c('st'), age: c('age'), bb: c('bb'), old: c('old'),
    points: shape ? shape.props.points.map((q) => (Array.isArray(q) ? q : [q.x, q.y])) : null }
}
const QUIET = (n, mid = 95) => Array.from({ length: n }, (_, k) => mid + 3 * Math.sin(k / 3))
const CUP = [...ramp(100, 75, 15), ...ramp(75, 98, 15), ...ramp(98, 93, 7)]        // 41-55 down, 56-70 up, 71-77 handle

describe('bar.ta.bases on hand-built paths', () => {
  it('a flat base: from its peak, at most 15% deep, at least 5 weeks; the first close above the peak breaks out', () => {
    const b = run(mk([...UP, ...QUIET(30), 102]))                      // bars 41..70, highs under 100.5
    expect([b.k[71], b.s[71], b.p[71], b.br[71]]).toEqual([KIND.flat, 40, 100.5, 1])
    expect(b.w[71]).toBeCloseTo(31 / 5)
    expect(b.br.slice(0, 71).every((x) => x === 0)).toBe(true)
    expect([b.st[70], b.age[70], b.st[71], b.bb[71]]).toEqual([STATUS.forming, 0, STATUS.breakout, 71])
    expect(b.k[60]).toBe(0)                                            // 20 bars from the peak: 4 weeks, not a base yet
    expect(b.k[66]).toBe(KIND.flat)                                    // 26 bars: past 5 weeks
  })
  it('a cup with handle: 25% deep, right side back near the top, a shallow handle in the upper half; pivot = handle high', () => {
    const b = run(mk([...UP, ...CUP, 100]))
    expect([b.k[78], b.s[78], b.p[78], b.br[78]]).toEqual([KIND['cup-handle'], 40, 98.5, 1])
  })
  it('a double bottom: the second low undercuts the first; pivot = the middle peak', () => {
    const w = [...ramp(100, 80, 10), ...ramp(80, 92, 8), ...ramp(92, 78, 8), ...ramp(78, 90, 9)]   // 41-50, 51-58, 59-66, 67-75
    const b = run(mk([...UP, ...w, 93]))
    expect([b.k[76], b.p[76], b.br[76]]).toEqual([KIND['double-bottom'], 92.5, 1])
  })
  it('CONTROL: a steady advance is never a base, and a quiet stretch with no advance before it is not one either', () => {
    expect(run(mk(ramp(50, 150, 120))).k.every((x) => x === 0)).toBe(true)
    expect(run(mk(QUIET(80))).k.every((x) => x === 0)).toBe(true)
  })
  it('a base under an older, higher peak is measured from its own peak (P5599: a rebuild after a deep correction)', () => {
    // peak 100 (bar 40), a crash to 50 (bars 41-60), a rally to 80 (61-80), then six weeks quiet under 80.5 and a close above
    const rebuild = [...ramp(100, 50, 20), ...ramp(50, 80, 20), ...QUIET(30, 76).map((x) => 76 + (x - 76) * 2 / 3)]
    const b = run(mk([...UP, ...rebuild, 82]))
    expect([b.k[111], b.s[111], b.p[111], b.br[111]]).toEqual([KIND.flat, 80, 80.5, 1])
    expect(b.br.slice(0, 111).every((x) => x === 0)).toBe(true)
  })
  it('weeks are weeks on a weekly chart', () => {
    const base = Array.from({ length: 6 }, (_, k) => 95 + 3 * Math.sin(k))
    const b = run(mk([...ramp(50, 100, 15), ...base, 102], 7 * 86400))
    expect([b.k[21], b.w[21], b.br[21]]).toEqual([KIND.flat, 7, 1])
  })
  it('refuses a bad option by name', () => {
    expect(() => runScript(Q, "indicator({ outputs: { a: { type: 'value' } }, compute(bar) { bar.ta.bases({ cupDepth: [30, 10] }); return { a: 1 } } })", { bars: mk(UP) })).toThrow(/cupDepth/)
  })
})

describe('the newest base, and where it stands (P5599 x6)', () => {
  // THE FINDING, as the rig's chart had it three bases running: a six-week flat base, ONE bar whose high pokes over the peak
  // while its close stays under, two more weeks inside the range, then the close above. The first cut dropped the base on
  // the poke, so the close above was no breakout and the newest breakout on the chart was two years old.
  const poked = () => {
    const bars = mk([...UP, ...QUIET(30), 99, ...QUIET(10), 102])      // 41-70 the base, 71 the poke, 72-81 quiet, 82 the close above
    bars[71].h = 101.2                                                 // over the 100.5 peak, closing at 99
    return bars
  }
  it('a high over the peak with no close above leaves the base armed: the later close above its pivot is the breakout', () => {
    const b = run(poked())
    expect([b.k[72], b.s[72], b.p[72], b.st[72], b.e[72]]).toEqual([KIND.flat, 40, 100.5, STATUS.forming, 71])   // still the base, grown
    expect(b.br.indexOf(1)).toBe(82)
    expect(b.br.filter((x) => x === 1)).toHaveLength(1)
    expect([b.s[82], b.p[82], b.st[82], b.e[82]]).toEqual([40, 100.5, STATUS.breakout, 81])
  })
  it('the base stays the answer after it ends, with its status and age, and there is no older base to read', () => {
    const b = run(mk([...UP, ...QUIET(30), 102, ...ramp(102, 110, 12)]))   // breakout on 71, twelve more bars up
    const n = 83
    expect([b.k[n], b.s[n], b.e[n], b.p[n], b.st[n], b.age[n], b.br[n], b.bb[n]]).toEqual([KIND.flat, 40, 70, 100.5, STATUS.breakout, 13, 0, 71])
    expect(b.w[n]).toBeCloseTo(31 / 5)                                 // its length stopped with it
    expect(b.old.every((x) => x === 0)).toBe(true)                     // no `last`: a build cannot fall back to an older base
  })
  it('THE PLAN CASE: an old broken-out base, then a newer one still forming: the answer is the newer one on every bar of it', () => {
    // base one breaks out at 71; a run to 150 (bar 111); base two under 150.5 from there, poked at 142, still forming at the end
    const closes = [...UP, ...QUIET(30), 102, ...ramp(102, 150, 40), ...QUIET(30, 144), 148, ...QUIET(8, 144)]
    const bars = mk(closes)
    bars[142].h = 151
    const b = run(bars), n = bars.length - 1
    expect([b.k[n], b.s[n], b.p[n], b.st[n], b.age[n]]).toEqual([KIND.flat, 111, 150.5, STATUS.forming, 0])
    expect(b.p.slice(137).every((x) => x === 150.5)).toBe(true)        // from five weeks in, never the old 100.5 pivot again
    expect(b.br.filter((x) => x === 1)).toHaveLength(1)                // base one's, on 71
  })
  it('a close under the base low fails it, and a later close above the old pivot is no breakout', () => {
    const b = run(mk([...UP, ...QUIET(30), 70, 68, 66, 68, 70, ...ramp(70, 103, 12)]))   // 71-75 a break down, 76-87 straight back up
    expect([b.st[71], b.st[72], b.e[72], b.age[72]]).toEqual([STATUS.forming, STATUS.failed, 70, 2])   // known the bar after the close under
    expect([b.k[87], b.s[87], b.st[87]]).toEqual([KIND.flat, 40, STATUS.failed])
    expect(b.age[87]).toBeGreaterThan(10)
    expect(b.br.every((x) => x === 0)).toBe(true)
  })
  it('CONTROL: the same cup is not bought twice off a second handle; a base from a new peak is', () => {
    // the cup breaks out at 78 on a close of 99 (under the 100.5 peak); a new week-long handle under 99.5, then 99.8
    const again = run(mk([...UP, ...CUP, 99, 98.5, 98, 97.5, 97.5, 98, 98, 99.8]))
    expect(again.br.indexOf(1)).toBe(78)
    expect(again.br.filter((x) => x === 1)).toHaveLength(1)
    expect([again.s[85], again.st[85], again.bb[85]]).toEqual([40, STATUS.breakout, 78])
    // after the breakout a run to 130 (bar 98) and six quiet weeks under 130.5: a NEW base, from its own peak, breaking out
    const next = run(mk([...UP, ...CUP, 99, ...ramp(99, 130, 20), ...QUIET(30, 125), 132]))
    expect([next.k[129], next.s[129], next.p[129], next.br[129]]).toEqual([KIND.flat, 98, 130.5, 1])
  })
  it('a cup whose handle is poked stays a cup, armed at the handle high (not relabelled a flat base off the old peak)', () => {
    const shallow = [...ramp(100, 86, 15), ...ramp(86, 98, 15), ...ramp(98, 95, 7)]   // 14.9% deep: a cup and, read loosely, a flat base
    const bars = mk([...UP, ...shallow, 97, 99.2])
    bars[78].h = 99                                                    // over the 98.5 handle high, closing at 97
    const b = run(bars)
    expect([b.k[78], b.p[78]]).toEqual([KIND['cup-handle'], 98.5])
    expect([b.k[79], b.p[79], b.br[79]]).toEqual([KIND['cup-handle'], 98.5, 1])
  })
  it('the prior advance is read over half a year: a slow 20% climb counts (at 12 weeks it did not)', () => {
    const slow = mk([50, ...ramp(50, 60, 100), ...QUIET(30, 57).map((x) => 57 + (x - 57) / 3), 61])
    expect(run(slow).br[131]).toBe(1)
    expect(run(slow, '{ priorWeeks: 12 }').k.every((x) => x === 0)).toBe(true)
  })
})

describe('the shape of a base, for bar.polyline', () => {
  it('a cup with handle: the peak, the cup low, the right side high, the handle low', () => {
    const b = run(mk([...UP, ...CUP]))
    expect(b.points.slice(0, 3)).toEqual([[40, 100.5], [55, 74.5], [70, 98.5]])
    expect(b.points[3]).toEqual([76, expect.closeTo(98 - 5 * 6 / 7 - 0.5, 6)])   // read off the bars before the last one
    expect(b.points).toHaveLength(4)
    expect(b.points.every((q, i) => i === 0 || q[0] > b.points[i - 1][0])).toBe(true)
  })
  it('a double bottom: the peak, the first low, the middle peak, the second low, the last bar', () => {
    const w = [...ramp(100, 80, 10), ...ramp(80, 92, 8), ...ramp(92, 78, 8), ...ramp(78, 90, 9)]
    const b = run(mk([...UP, ...w]))
    expect(b.points).toEqual([[40, 100.5], [50, 79.5], [58, 92.5], [66, 77.5], [74, 88 + 2 / 3]].map(([x, y]) => [x, expect.closeTo(y, 6)]))
  })
  it('a flat base: its four corners', () => {
    const b = run(mk([...UP, ...QUIET(30)]))
    const low = Math.min(...QUIET(30)) - 0.5
    expect(b.points).toEqual([[40, 100.5], [69, 100.5], [69, expect.closeTo(low, 6)], [40, expect.closeTo(low, 6)]])
  })
})

describe('what the writer is told about bases', () => {
  const bank = JSON.parse(fs.readFileSync(nodePath.resolve(globalThis.process.cwd(), '..', 'api/data/js_capability_examples.json'), 'utf8'))
  const src = bank.programs.find((p) => p.id === 'capability-bases').source
  const draw = (closes) => { const r = runScript(Q, src, { bars: mk(closes), inputs: {} }); if (r.error) throw new Error(JSON.stringify(r.error)); return r }
  const texts = (r) => r.drawings.map((d) => d.props && d.props.text).filter(Boolean)
  it('the worked example draws a cup as a line through its corners and a flat base as a box, each named with where it stands', () => {
    const cup = draw([...UP, ...CUP, 100])
    expect(cup.drawings.filter((d) => d.kind === 'polyline')).toHaveLength(1)
    expect(cup.drawings.filter((d) => d.kind === 'box')).toHaveLength(0)
    expect(texts(cup).join('|')).toMatch(/^Cup with handle, broke out: buy point 98\.50, 25\.\d% deep, 8 weeks$/)
    const flat = draw([...UP, ...QUIET(30)])
    expect(flat.drawings.filter((d) => d.kind === 'box')).toHaveLength(1)
    expect(flat.drawings.filter((d) => d.kind === 'polyline')).toHaveLength(0)
    expect(texts(flat).join('|')).toMatch(/^Flat base, forming: buy point 100\.50/)
    for (const k of Object.keys(KIND)) expect(src, k).toContain(`'${k}':`)
    expect(Array.from(cup.columns.brk).filter((v) => v === 1)).toHaveLength(1)
  })
  // ⭐⭐ (2026-12-22, rig P5599 r2: N414 x2 and every first draft of N145 stopped with "the id 'b325' already names a box")
  // THE SAME BASE CHANGES KIND AS IT GROWS: six quiet weeks under the peak are a flat base; the fall, the right side and the
  // handle that follow make the same peak's base a cup. The worked example keyed the box and the line on one id.
  const FLAT_THEN_CUP = [...UP, ...QUIET(30), ...ramp(92, 78, 10), ...ramp(78, 98, 12), ...ramp(98, 94, 6)]
  it('a base that turns from flat into a cup keeps its start: the example draws it under one id per kind, and the box goes', () => {
    const kinds = run(mk(FLAT_THEN_CUP))
    const flatAt = kinds.k.indexOf(KIND.flat), cupAt = kinds.k.indexOf(KIND['cup-handle'])
    expect(flatAt).toBeGreaterThan(0)
    expect(cupAt).toBeGreaterThan(flatAt)
    expect(kinds.s[flatAt]).toBe(40)
    expect(kinds.s[cupAt]).toBe(40)                                     // the same base, by the id every build keys on
    const r = draw(FLAT_THEN_CUP)                                      // ran to the last bar: nothing refused
    const of40 = (x) => x.drawings.map((d) => `${d.kind}:${d.id}`).filter((s) => /:b40/.test(s)).sort()
    expect(of40(r)).toEqual(['label:b40t', 'line:b40p', 'polyline:b40line'])
    const early = draw(FLAT_THEN_CUP.slice(0, flatAt + 2))             // CONTROL: while it is flat, the box and no line
    expect(of40(early)).toEqual(['box:b40box', 'label:b40t', 'line:b40p'])
  })
  it('the steer says one id per kind of drawing, to remove the other kind, and how a week is found without a weekly date', () => {
    const said = TABLE.gated.bases.say
    expect(said).toMatch(/ONE ID PER KIND OF DRAWING/)
    expect(said).toMatch(/bar\.remove\(id \+ 'line'\) then bar\.box\(id \+ 'box'/)
    expect(said).toMatch(/bar\.remove\(id \+ 'box'\) then bar\.polyline\(id \+ 'line', r\.points/)
    expect(said).not.toMatch(/bar\.(box|polyline)\(id,/)               // the words that put two kinds under one id
    expect(src).not.toMatch(/bar\.(box|polyline)\(id,/)
    expect(said).toMatch(/bar\.session\.weekday is below the bar before's/)
    // (2026-12-22) it said never to read a week's date; the engine serves it (tests/test_js_helper_new_options.py runs the read)
    expect(said).not.toMatch(/never bar\.tf\('W', 'time'\)/)
    expect(said).toMatch(/bar\.tf\('W', 'time', k\) and bar\.tf\('M', 'time', k\) are the start \(Monday, or the 1st, in ms\)/)
  })
  it('the row and the steer name what the helper returns, and no longer say a base is one box or point at an older base', () => {
    const row = TABLE.ta.find((r) => r[0].startsWith('bases('))
    const b = runScript(Q, "indicator({ outputs: { a: { type: 'value' } }, compute(bar) { const r = bar.ta.bases(); if (bar.isLast) bar.label('k', bar.index, bar.close, Object.keys(r).join(', ')); return { a: 1 } } })", { bars: mk(UP) })
    expect(row[1]).toBe(`{${b.drawings.find((d) => d.kind === 'label').props.text}}`)
    expect(row[0]).toContain('priorWeeks = 26')
    const said = TABLE.gated.bases.say
    for (const text of [row[2], said]) {
      expect(text).not.toMatch(/one box/)
      expect(text).not.toMatch(/\blast\b(?! bar)/)
      expect(text).toMatch(/bar\.polyline/)
      expect(text).toMatch(/'forming'/)
    }
    expect(said).toMatch(/every other part of the ask .* is still built in full/)
    expect(TABLE.gated.bases.example).toBe('capability-bases')
  })
})
