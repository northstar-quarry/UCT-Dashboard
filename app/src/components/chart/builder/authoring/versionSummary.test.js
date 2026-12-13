// VERSION HISTORY AND UNDO (versionSummary.js): one line per saved version of what that save changed.
// ⛔ CONTROL first: the same document saved twice says "no changes", so every line below is the documents' doing.
import { describe, it, expect } from 'vitest'
import { parseFormula } from '../../engine/ast/parse'
import { applyPatch } from './index'
import { changeLine, historyRows, whenWords, CREATED, DELETED, NO_CHANGE, EARLIER } from './versionSummary'

const P = (src) => { const r = parseFormula(src); if (!r.ok) throw new Error(`${src}: ${r.error}`); return r.ast }
const C = 'uct.authoring.patch/1'
const GATE = { tf: 'D', symbol: 'AAPL' }
const ID = 'u_0123456789ab'
const stored = (version, outputs, name = 'Mine') => {
  const r = applyPatch(null, { contract: C, baseRevision: 0, assumptions: [], ops: [{ op: 'create', name,
    outputs: outputs.map(([key, src]) => ({ key, label: key, tree: P(src) })) }] }, { gateCtx: GATE })
  expect(r.status, JSON.stringify(r.errors)).toBe('applied')
  return { ...r.definition, id: ID, version }
}
const row = (version, definition, extra = {}) => ({ version, definition, created_at: 1765550000 + version * 60, ...extra })

const V1 = stored(1, [['fast', 'ema(close, 10)']])
const V2 = stored(2, [['fast', 'ema(close, 20)']])
const V3 = stored(3, [['fast', 'ema(close, 20)'], ['slow', 'sma(close, 50)']])

describe('changeLine', () => {
  it('CONTROL: the same document twice is "no changes"', () => {
    expect(changeLine(V1, { ...V1, version: 9 })).toBe(NO_CHANGE)
  })
  it('a setting that moved reads old -> new', () => {
    expect(changeLine(V1, V2)).toMatch(/10 -> 20/)
  })
  it('an added output is named, and further changes are counted', () => {
    expect(changeLine(V2, V3)).toMatch(/^Added SMA 50 \(\+2 more\)$/)
    expect(changeLine(V1, V3)).toMatch(/\(\+[0-9]+ more\)$/)
  })
  it('no predecessor is a creation; no document is a deletion', () => {
    expect(changeLine(null, V1)).toBe(CREATED)
    expect(changeLine(V1, null)).toBe(DELETED)
  })
})

describe('historyRows', () => {
  it('lists newest first, marks the current one, and says each save in one line', () => {
    const rows = historyRows([row(1, V1), row(2, V2), row(3, V3), row(4, V1, { restored_from: 1 })])
    expect(rows.map((r) => r.version)).toEqual([4, 3, 2, 1])
    expect(rows.map((r) => r.current)).toEqual([true, false, false, false])
    expect(rows[0].change).toBe('Restored version 1')
    expect(rows[1].change).toMatch(/^Added SMA 50/)
    expect(rows[2].change).toMatch(/10 -> 20/)
    expect(rows[3].change).toBe(CREATED)
  })
  it('a deletion says so, is never current, and the next save compares with the last live version', () => {
    const rows = historyRows([row(1, V1), row(2, null, { deleted_at: 5 }), row(3, V2)])
    expect(rows.find((r) => r.version === 2)).toMatchObject({ deleted: true, change: DELETED, current: false })
    expect(rows.find((r) => r.version === 3).change).toMatch(/10 -> 20/)
    const tomb = historyRows([row(1, V1), row(2, null, { deleted_at: 5 })])
    expect(tomb.some((r) => r.current)).toBe(false)
  })
  it('when older versions are not listed, the oldest listed one does not claim to be the first', () => {
    const rows = historyRows([row(7, V1), row(8, V2)], { olderVersions: 6 })
    expect(rows[1].change).toBe(EARLIER)
    // CONTROL: the same list with nothing held back starts at a creation
    expect(historyRows([row(1, V1), row(2, V2)])[1].change).toBe(CREATED)
  })
})

describe('whenWords', () => {
  it('says the date and the time, and nothing for an unknown time', () => {
    const w = whenWords(1765550000)
    expect(w).toMatch(/2025/)
    expect(w).toMatch(/\d{1,2}:\d{2}/)
    expect(whenWords(null)).toBe('')
  })
})
