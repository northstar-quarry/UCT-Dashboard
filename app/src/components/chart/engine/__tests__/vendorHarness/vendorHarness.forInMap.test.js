// app/src/components/chart/engine/__tests__/vendorHarness/vendorHarness.forInMap.test.js
//
// ⭐⭐ ENGINE 126 (B) — `for [key, value] in <map>`, GRADED AGAINST TRADINGVIEW, and what stays refused.
//
// `vw-w6-forin-map-rddt-1d-2026-11-16` puts "b" = 2, "a" = 1, "c" = 3 and walks the map: three passes, the values in
// the order they were put (213), each key beside its own value. ⛔ Nothing captured changes a map while it is walked.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { runOurSide } from './ourSide.js'
import { paste, walk, openDoor, closeDoor } from '../../runtime/__tests__/memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)

const CHART = walk(9, 40)
const last = (xs) => xs[xs.length - 1]
const run = (...lines) => paste(['//@version=5', 'indicator("m")', ...lines].join('\n'), { bars: CHART })
const MAP = ['p = map.new<string, float>()', 'p.put("b", 2)', 'p.put("a", close)']

it('⭐ TradingView\'s own reading, every bar of every row', () => {
  const cap = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '../tests/fixtures/vendor/harness/vw-w6-forin-map-rddt-1d-2026-11-16.json'), 'utf8'))
  const ours = runOurSide(cap)
  expect(ours.ok, ours.refusal).toBe(true)
  const titled = cap.study.plots.map((p) => p.title)
  expect(titled).toHaveLength(4)
  titled.forEach((title, k) => {
    const mine = ours.plots.find((p) => p.title === title)
    expect(mine, title).toBeTruthy()
    const values = Array.from(mine.values || mine.column).slice(-cap.plotValues.rows.length)
    expect(values, title).toEqual(cap.plotValues.rows.map((r) => r[k + 1]))
  })
})

describe('the walk', () => {
  it('the script as reported', () => {
    const r = run('p = map.new<string, float>()', 'p.put("a", close)', 'float b = 0', 'for [k, v] in p', '    b := v', 'plot(b)')
    expect(r.ok, r.reason).toBe(true)
    expect(r.plots[0]).toEqual(CHART.map((x) => x.c))
  })
  it('a key put again keeps its place; `break` and `continue` are the loop\'s', () => {
    const r = run('p = map.new<int, float>()', 'p.put(3, 1)', 'p.put(1, 2)', 'p.put(2, 3)', 'p.put(3, 4)',
      'float acc = 0', 'for [k, v] in p', '    if k == 1', '        continue', '    acc := acc * 10 + v', 'plot(acc)',
      'float one = 0', 'for [k, v] in p', '    one += v', '    break', 'plot(one)')
    expect([last(r.plots[0]), last(r.plots[1])]).toEqual([43, 4])
  })
  it('inside a function that is handed the map, and building another map from this one', () => {
    const r = run(...MAP, 'total(map<string, float> m) =>', '    float t = 0', '    for [k, v] in m', '        t += v', '    t',
      'q = map.new<string, float>()', 'for [k, v] in p', '    q.put(k + "2", v * 2)', 'plot(total(p))', 'plot(q.get("a2"))', 'plot(q.size())')
    expect(r.ok, r.reason).toBe(true)
    expect(r.plots.map(last)).toEqual([last(CHART).c + 2, last(CHART).c * 2, 2])
  })
  it('an empty map is no pass', () => {
    expect(last(run('p = map.new<string, float>()', 'float n = 7', 'for [k, v] in p', '    n += 1', 'plot(n)').plots[0])).toBe(7)
  })
})

describe('⛔ refused by name', () => {
  it.each([
    ['the walked map gets a key', [...MAP, 'for [k, v] in p', '    p.put(k + "x", v)', 'plot(p.size())'], '`p`, the map it walks'],
    ['a key is removed, in the namespace spelling', [...MAP, 'for [k, v] in p', '    map.remove(p, k)', 'plot(p.size())'], '`p`, the map it walks'],
    ['through a second name', [...MAP, 'q = p', 'for [k, v] in p', '    q.put(k + "x", v)', 'plot(p.size())'], '`q`, which may be `p`'],
    ['in a function', ['g(m) =>', '    m.remove("a")', ...MAP, 'for [k, v] in p', '    g(p)', 'plot(p.size())'], 'which may be `p`'],
    ['the name is pointed at another map', [...MAP, 'float t = 0', 'for [k, v] in p', '    t += v', '    p := map.new<string, float>()', 'plot(t)'], 'which map `p` names'],
    ['the value is written', [...MAP, 'for [k, v] in p', '    v := 1', 'plot(p.size())'], 'the loop variable `v`'],
    ['one variable', [...MAP, 'float t = 0', 'for v in p', '    t += 1', 'plot(t)'], '`for [key, value] in p`'],
  ])('%s', (_name, lines, says) => {
    const r = run(...lines)
    expect(r.ok).toBe(false)
    expect(r.declined.code).toBe('runtime:loop')
    expect(r.declined.why).toContain(says)
  })
})
