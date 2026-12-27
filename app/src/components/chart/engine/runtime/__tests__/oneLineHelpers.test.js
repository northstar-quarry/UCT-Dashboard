// app/src/components/chart/engine/runtime/__tests__/oneLineHelpers.test.js
//
// ENGINE 154: two shapes published scripts write a helper in, on one line: `f(x) => switch x` with its arms below, and
// `add(list, x) => list.push(x)` with no type written for the list. Each is the same helper as the one written out in full.
import path from 'node:path'
import process from 'node:process'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { loadCapture } from '../../__tests__/vendorHarness/harness.js'
import { toProductBars } from '../../__tests__/vendorHarness/ourSide.js'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)
const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const BARS = toProductBars(loadCapture(path.join(DIR, 'hist-check-601-rddt-1d-2026-12-24.json')).capture).slice(0, 60)
const go = (body) => {
  const p = paste(`//@version=6\nindicator("t")\n${body}\n`, { bars: BARS })
  if (!p.ok) throw new Error(`${p.guard} ${p.reason}`)
  if (Object.keys(p.errors).length) throw new Error(JSON.stringify(Object.values(p.errors).map((e) => e.message)))
  return p.plots
}
const close = BARS.map((b) => b.c)

describe('a helper on one line', () => {
  it('that is a `switch`, a `for` or a `while`, with its lines below', () => {
    const [s, f, w] = go('pick(i) => switch i\n    0 => close\n    1 => open\n    => 7.0\n'
      + 'last(n) => for i = 0 to n\n    close * i\n'
      + 'n = 0\ncount(k) => while k > 3\n    k - 1\n'
      + 'plot(pick(bar_index % 3))\nplot(last(4))\nplot(na(count(1)) ? 1 : 0)')
    expect(s).toEqual(BARS.map((b, i) => (i % 3 === 0 ? b.c : i % 3 === 1 ? b.o : 7)))
    expect(f).toEqual(close.map((c) => c * 4))
    expect(w).toEqual(BARS.map(() => 1))
  })

  it.each([
    ['push', 'push(x)', 'a.last()', close],
    ['unshift', 'unshift(x)', 'a.first()', close],
    ['insert', 'insert(0, x)', 'a.first()', close],
    ['fill', 'fill(x)', 'a.last()', BARS.map(() => NaN)],
  ])('that adds to a list whose type is not written: %s', (_, call, read, want) => {
    const [size, got] = go(`put(l, x) => l.${call}\nvar a = array.new<float>()\nput(a, close)\nplot(a.size())\nplot(a.size() > 0 ? ${read} : na)`)
    expect(size).toEqual(BARS.map((b, i) => (Number.isNaN(want[0]) ? 0 : i + 1)))
    got.forEach((g, i) => (Number.isNaN(want[i]) ? expect(g == null || Number.isNaN(g)).toBe(true) : expect(g).toBe(want[i])))
  })

  it('⛔ whose value a line asks for is refused by name: adding to a list has none', () => {
    expect(() => go('put(l, x) => l.push(x)\nvar a = array.new<float>()\ny = put(a, close)\nplot(y)')).toThrow(/returns nothing|no value|value/)
  })
})
