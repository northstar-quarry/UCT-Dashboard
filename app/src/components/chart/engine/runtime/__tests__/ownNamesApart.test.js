// A function's own name that is also the script's, where another function reads the script's: `Var_Func(…) =>` / `VAR = 0.0 …` beside
// `VAR = Var_Func(src, n)` and `getMA(…) => … VAR` (Optimized Trend Tracker's own lines). Asked of the week it reads what the same script
// reads with the two names written apart (`ast/pineStatementSplits.js::ownNamesApart`). (2026-12-27)
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'
import { ownNamesApart } from '../../ast/pineStatementSplits.js'
import { lexPine, blockStatements } from '../../ast/pine.js'

beforeAll(openDoor)
afterAll(closeDoor)
const cap = JSON.parse(fs.readFileSync(path.join(process.cwd(), '..', 'tests', 'fixtures', 'vendor', 'harness', 'hist-check-949-rddt-1d-2026-12-27.json'), 'utf8'))
const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const drawn = (src) => {
  const p = paste(src, { bars, symbol: { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT', securityType: 'Stock' }, exchangeOf: () => 'NYSE' })
  expect(p.ok, p.reason).toBe(true)
  expect(p.errors).toEqual({})
  return Array.from(p.plots[0], (v) => (Number.isFinite(v) ? v : null))
}
const tracker = (own) => `//@version=4
study("t")
n = input(5)
Var_Func(src, length) =>
    a = 2 / (length + 1)
    ${own} = 0.0
    ${own} := nz(a * src) + (1 - a) * nz(${own}[1])
VAR = Var_Func(close, n)
getMA(src, length) =>
    ma = 0.0
    if length > 2
        ma := VAR
        ma
    ma
plot(security(syminfo.tickerid, "W", getMA(close, n)))
`
it('the week reads the same whatever the function calls its own', () => {
  const [one, two] = [drawn(tracker('VAR')), drawn(tracker('kept'))]
  expect(one).toEqual(two)
  expect(one.filter((v) => v > 30).length).toBeGreaterThan(650)
})

const said = (src) => {
  const l = lexPine(`//@version=5\nindicator("t")\n${src}`)
  const show = (list) => list.map((s) => `${s.header.map((t) => t.value).join(' ')}${s.sub && s.sub.length ? ` { ${show(s.sub)} }` : ''}`).join(' ; ')
  const list = blockStatements(l.tokens, l.indents, 0)
  return [show(ownNamesApart(list)), show(list)]
}
describe('only where it is needed, and only where it is the same', () => {
  const READS = 'k = close\ng(x) => k + x\n'
  it('its own lines and the fields of the name follow; a label of a call does not', () => {
    expect(said(`${READS}f(x) =>\n    k = x\n    h(k = k.a, 1)\n`)[0]).toMatch(/f \( x \) => \{ k__own = x ; h \( k = k__own\.a , 1 \) \}$/)
  })
  it.each([
    ['no other function reads the script\'s', 'k = close\nf(x) =>\n    k = x * 2\n    k + 1\n'],
    ['the function reads the script\'s first', `${READS}f(x) =>\n    j = k\n    k = x * 2\n    j + k\n`],
    ['the line that declares it reads the script\'s', `${READS}f(x) =>\n    k = k + x\n    k\n`],
    ['it is a parameter', `${READS}f(k) =>\n    j = k\n    j\n`],
    ['only a block declares it', `${READS}f(x) =>\n    r = 0.0\n    if x > 1\n        k = x\n        r := k\n    r\n`],
  ])('⛔ left as written: %s', (why, src) => { const [now, was] = said(src); expect(now).toBe(was) })
})
