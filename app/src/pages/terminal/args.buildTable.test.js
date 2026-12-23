// TABLE's argument: the number of a saved table, read the same way by the registry and the panel.
import { describe, it, expect } from 'vitest'
import { ARG_KINDS } from './args'
import { parseTableId } from './panels/buildTableModel'

describe('savedTable', () => {
  it('args.js and the panel read a table number alike', () => {
    for (const t of ['12', '#7', '0', '-1', 'abc', '', '1234567890']) expect(ARG_KINDS.savedTable.parse(t), t).toBe(parseTableId(t))
    expect(ARG_KINDS.savedTable.describe(12)).toBe('saved table 12')
  })
})
