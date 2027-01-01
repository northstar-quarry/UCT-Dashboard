// (2027-01-01) The highest and lowest over a window of any length, one that changes on every bar included: the same answers as
// walking the window, and work a 5 minute chart's 20,000 bars can hold.
import { describe, expect, it } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'

const bar = (i, v) => ({ t: 1700000000 + i * 300, o: v, h: v + 1, l: v - 1, c: v, v: 100 })
const wave = (n) => Array.from({ length: n }, (_, i) => bar(i, 100 + Math.round(20 * Math.sin(i / 37) + 9 * Math.sin(i / 5)) + (i % 3)))
const run = async (body, bars, outputs) => {
  const Q = await loadSandbox()
  const r = runScript(Q, `indicator({ outputs: { ${outputs.map((k) => `${k}: {}`).join(', ')} }, compute(bar) { ${body} } })`, { bars, data: {} })
  return Object.fromEntries(outputs.map((k) => [k, Array.from(r.columns[k], (v) => (Number.isFinite(v) ? v : null))]))
}
// by hand: the latest bar that holds the window's extreme, and its value
const walk = (x, lenAt, up) => x.map((_, i) => {
  const len = lenAt(i)
  if (i - len + 1 < 0) return { at: null, v: null }
  let best = i
  for (let k = i; k > i - len; k -= 1) { if (x[k] === null) return { at: null, v: null }; if (up ? x[k] > x[best] : x[k] < x[best]) best = k }
  return { at: best - i || 0, v: x[best] }
})
const plain = (a) => a.map((v) => (v === 0 ? 0 : v))

describe('the extreme of a window of any length', () => {
  it('⭐⭐ equals the walk, ties included, for a length that changes on every bar', async () => {
    const bars = wave(900), lenAt = (i) => 5 + ((i * 7) % 211)
    const got = await run("const n = 5 + ((bar.index * 7) % 211); return { a: bar.ta.highestbars('high', n), b: bar.ta.lowestbars('low', n), c: bar.ta.highest('high', n), d: bar.ta.lowest('low', n) }", bars, ['a', 'b', 'c', 'd'])
    const hi = walk(bars.map((b) => b.h), lenAt, true), lo = walk(bars.map((b) => b.l), lenAt, false)
    expect(plain(got.a)).toEqual(hi.map((x) => x.at)); expect(got.c).toEqual(hi.map((x) => x.v))
    expect(plain(got.b)).toEqual(lo.map((x) => x.at)); expect(got.d).toEqual(lo.map((x) => x.v))
    expect(got.a.filter((v) => v !== null).length).toBeGreaterThan(700)
  })
  it('a bar with no value in the window leaves it empty, and a value set on this bar counts', async () => {
    const bars = wave(300), x = bars.map((b, i) => (i % 90 === 40 ? null : b.c * 2))
    const got = await run("bar.set('x', bar.index % 90 === 40 ? null : bar.close * 2); return { a: bar.ta.highestbars('x', 30), c: bar.ta.highest('x', 12 + (bar.index % 30)) }", bars, ['a', 'c'])
    expect(plain(got.a)).toEqual(walk(x, () => 30, true).map((w) => w.at))
    expect(got.c).toEqual(walk(x, (i) => 12 + (i % 30), true).map((w) => w.v))
  })
  it('⭐⭐ anchored at the high and low of a growing window, 20,000 bars finish', async () => {
    const bars = wave(20000)
    const got = await run("const n = Math.min(252 * 78, bar.index + 1); return { a: bar.ta.avwap(bar.index + bar.ta.highestbars('high', n)), b: bar.ta.avwap(bar.index + bar.ta.lowestbars('low', n)) }", bars, ['a', 'b'])
    expect(got.a.at(-1)).toBeGreaterThan(0); expect(got.b.at(-1)).toBeGreaterThan(0)
  }, 60000)
})
