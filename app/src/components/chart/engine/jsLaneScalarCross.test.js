// ⭐⭐ (2026-12-19, Deepvue gap census TA-45) A CROSS OF THIS BAR'S TWO VALUES. `bar.ta.crossover(fast, slow)` with two
// numbers (Pine's ta.crossover, Deepvue's scalar form, and what helperTable.json told the model: "sources or numbers") read
// them as two constants and was silently never true. Each call now remembers its own last pair.
import { describe, it, expect, beforeAll } from 'vitest'
import fs from 'fs'
import path from 'path'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'

const ROOT = path.resolve(globalThis.process.cwd(), '..')
const BARS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/js_drawings_parity.json'), 'utf8')).bars
let Q
beforeAll(async () => { Q = await loadSandbox() })

const fired = (col) => col.map((v, i) => (v === 1 ? i : -1)).filter((i) => i >= 0)
const run = (body) => runScript(Q, `indicator({ pane: 'own', outputs: { up: { type: 'marker' }, dn: { type: 'marker' }, x: { type: 'marker' } },
  compute(bar) { ${body} } })`, { bars: BARS }).columns

describe('a cross of two values computed this bar', () => {
  const NAMED = `bar.set('f', bar.ta.sma('close', 5)); bar.set('s', bar.ta.sma('close', 20));
    return { up: bar.ta.crossover('f', 's'), dn: bar.ta.crossunder('f', 's'), x: bar.ta.cross('f', 's') }`
  const SCALAR = `const f = bar.ta.sma('close', 5), s = bar.ta.sma('close', 20);
    return { up: bar.ta.crossover(f, s), dn: bar.ta.crossunder(f, s), x: bar.ta.cross(f, s) }`

  it('⭐⭐ THE CASE: fires on exactly the bars the named-series form fires on', () => {
    const want = run(NAMED)
    const got = run(SCALAR)
    expect(fired(want.up).length).toBeGreaterThan(0)          // control: the data does cross
    expect(fired(got.up)).toEqual(fired(want.up))
    expect(fired(got.dn)).toEqual(fired(want.dn))
    expect(fired(got.x)).toEqual(fired(want.x))
  })

  it('a call inside an if keeps its own memory by id', () => {
    const got = run(`const f = bar.ta.sma('close', 5), s = bar.ta.sma('close', 20);
      if (bar.index % 2 === 0) bar.ta.crossover(bar.close, bar.open);       // a slot that comes and goes
      return { up: bar.ta.crossover(f, s, 'fs'), dn: false, x: false }`)
    expect(fired(got.up)).toEqual(fired(run(NAMED).up))
  })

  it('⛔ CONTROL: a series against a level still reads the series (crossing 50 is not two constants)', () => {
    const got = run(`bar.set('r', bar.ta.rsi('close', 14)); return { up: bar.ta.crossover('r', 50), dn: bar.ta.crossunder('r', 50), x: false }`)
    expect(fired(got.up).length).toBeGreaterThan(0)
  })
})
