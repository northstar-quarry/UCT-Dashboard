// A rule the Create box wrote is saved as formula text (api/services/screener/own_rules.py), and the formula builder opens a
// saved scan from that text. Read by the app's own parser, each must be the maths the server ran.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { astHash, parseFormula } from '../../../components/chart/engine/ast/parse'

const rules = JSON.parse(fs.readFileSync(path.resolve(globalThis.process.cwd(), '..', 'tests/fixtures/screener_own_rules_spelled.json'), 'utf8'))

test.each(rules)('$rule', ({ source, hash }) => {
  const read = parseFormula(source)
  expect(astHash(read.ast ?? read)).toBe(hash)
})
test('there are rules to read', () => { expect(rules.length).toBeGreaterThan(40) })
