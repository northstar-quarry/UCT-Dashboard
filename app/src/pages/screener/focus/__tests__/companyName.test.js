import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from 'vitest'
import { nameParts } from '../companyName'

test.each([
  ['Okeanis Eco Tankers Corp.', 'Okeanis Eco Tankers', ' Corp.'],
  ['Arista Networks, Inc.', 'Arista Networks', ', Inc.'],
  ['Taiwan Semiconductor Manufacturing Company Limited', 'Taiwan Semiconductor Manufacturing', ' Company Limited'],
  ['Merck & Co., Inc.', 'Merck', ' & Co., Inc.'],
  ['CAVA Group, Inc.', 'CAVA Group', ', Inc.'],
  ['Grupo Aeroportuario del Centro Norte, S.A.B. de C.V.', 'Grupo Aeroportuario del Centro Norte', ', S.A.B. de C.V.'],
  ['Arm Holdings plc American Depositary Shares', 'Arm Holdings', ' plc American Depositary Shares'],
  ['Figure Technology Solutions, Inc. Class A Common Stock', 'Figure Technology Solutions', ', Inc. Class A Common Stock'],
])('%s', (name, first, ending) => {
  expect(nameParts(name)).toEqual([first, ending])
})

// what an ending would hide something of, and names that only look as if they had one, stay as they are
test.each(['Packaging Corporation of America', 'First Financial Bancorp', 'KeyCorp', 'Xcel Energy Inc. 6.25% Junior Subordinated Notes, Series due 2085', 'Limited', ''])('%s has no ending', name => {
  expect(nameParts(name)).toEqual([name, ''])
})
test('no name is no name, and odd spaces are one space', () => {
  expect(nameParts(null)).toEqual(['', ''])
  expect(nameParts('  Moog  Inc. ')).toEqual(['Moog', ' Inc.'])
})

// a part without room wraps to a second line, which the box, one line high, does not show
test('the box of a name is as high as one line of it', () => {
  const css = readFileSync(resolve(globalThis.process.cwd(), 'src/pages/screener/focus/board/Board.module.css'), 'utf8')
  const rule = /\n\.cardCompany, \.dSub \{([^}]*)\}/.exec(css)[1], has = name => new RegExp(`(?:^|[ ;])${name}: ([^;]+);`).exec(rule)?.[1]
  expect([has('flex-wrap'), has('overflow'), has('white-space')]).toEqual(['wrap', 'hidden', 'pre'])
  expect(has('height')).toBe(`${has('line-height')}em`)
  expect(/\n:is\(\.cardCompany, \.dSub\) > :first-child \{([^}]*)\}/.exec(css)[1]).toContain('text-overflow: ellipsis') // a name too long by itself says so
})
