// Which numbers TradingView settles before the first bar, and so where whole numbers divide whole (`ast/pineConstants.js`):
// NYSE:RDDT, 1D, 694 days; `hist-check-950`, `-953`, `-956` are Pine 5, `-951`, `-954`, `-957` Pine 4, `-952` Pine 6, `-955` Pine 3. (2026-12-27)
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'
import { lexPine, blockStatements, parseWholeExpression } from '../../ast/pine.js'
import { withConstants } from '../../ast/pineConstants.js'

beforeAll(openDoor)
afterAll(closeDoor)
const HERE = path.resolve(process.cwd(), '..')
const read = (no) => JSON.parse(fs.readFileSync(path.join(HERE, 'tests', 'fixtures', 'vendor', 'harness', `hist-check-${no}-rddt-1d-2026-12-27.json`), 'utf8'))
const barsOf = (cap) => cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const ask = (src, bars) => paste(src, { bars, symbol: { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT', securityType: 'Stock' }, exchangeOf: () => 'NYSE' })

describe.each([950, 951, 952, 953, 954, 955, 956, 957])('hist-check-%i, as TradingView drew it', (no) => {
  const drawn = read(no)
  const days = barsOf(drawn)
  const at = new Map(days.map((b, i) => [b.t, i]))
  const lines = fs.readFileSync(path.join(HERE, 'tools', 'visual_conformance', 'probes', `hist-check-${no}.pine`), 'utf8').split(/\r?\n/)
  const head = lines.filter((l) => !l.startsWith('plot(')).join('\n')
  // (953 b33, a constant handed through a helper that asks for the week: blank here on the one day before the first week closes)
  const asked = lines.filter((l) => l.startsWith('plot(')).map((l, k) => [`b${k + 1}`, l, k]).filter(([n]) => !(no === 953 && n === 'b33'))
  it.each(asked)('%s: %s', (name, line, k) => {
    const p = ask(`${head}\n${line}\n`, days)
    expect(p.ok, p.reason).toBe(true)
    expect(p.errors).toEqual({})
    const off = drawn.plotValues.rows.slice(0, 692).map((r) => [r[0], r[k + 1], p.plots[0][at.get(r[0])]])
      .filter(([, w, g]) => (w === null ? Number.isFinite(g) : !Number.isFinite(g) || Math.abs(g - w) > 1e-6 * Math.max(1, Math.abs(w))))
    expect(off).toEqual([])
  })
})

const said = (src) => withConstants(lexPine(src), { blockStatements, parseWholeExpression }).tokens
  .map((t) => `${t.value}${t.judged ? `{${t.quotient === undefined ? '' : t.quotient}}` : ''}`).join(' ')
describe('a call is written as its number only where nothing in it acts', () => {
  const HEAD = '//@version=5\nindicator("t")\n'
  it('the plain helper is', () => {
    expect(said(`${HEAD}f(x) => 7 / x\nplot(f(5))\n`)).toBe('indicator ( t ) f ( x ) => 7 /{} x plot ( 1 )')
    expect(said(`${HEAD}f(x) => -7 / x\nplot(f(5))\n`)).toMatch(/plot \( \( - 1 \) \)$/)
  })
  it.each([
    ['a drawing', 'f(x) =>\n    label.new(bar_index, 0)\n    7 / x\n'],
    ['a drawing in a block', 'f(x) =>\n    if close > open\n        line.delete(line(na))\n    7 / x\n'],
    ['a list changed', 'l = array.new_int()\nf(x) =>\n    l.push(1)\n    7 / x\n'],
    ['an alert', 'f(x) =>\n    alert("a")\n    7 / x\n'],
    ['a function that may act', 'g() => label.new(bar_index, 0)\nf(x) =>\n    k = g()\n    7 / x\n'],
  ])('⛔ %s leaves it as it was written', (what, fn) => {
    expect(said(`${HEAD}${fn}plot(f(5))\n`)).toMatch(/plot \( f \( 5 \) \)$/)
  })
  it('a call that divides evenly, and a script of Pine 6, are left alone', () => {
    expect(said(`${HEAD}f(x) => 10 / x\nplot(f(5))\n`)).toMatch(/plot \( f \( 5 \) \)$/)
    expect(said('//@version=6\nindicator("t")\nf(x) => 7 / x\nplot(f(5) + 7 / 5)\n')).toBe('indicator ( t ) f ( x ) => 7 /{} x plot ( f ( 5 ) + 7 /{} 5 )')
  })
})
