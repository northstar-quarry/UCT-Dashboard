// ⭐⭐ H3 — the door's answer to a request for data a formula cannot read reaches the member as one sentence.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { converseTurn, dataGapOf, dataGapLines } from './converseClient'
import { newAuthoringState } from './index'

afterEach(() => { vi.restoreAllMocks() })

const GAP = {
  families: [{ id: 'economic_data', label: 'economic data' }],
  sources: [{ symbol: 'ECON:USCPI', name: 'CPI-U All Items', agency: 'U.S. Bureau of Labor Statistics' }],
  said: 'UCT has no economic data that a formula can read. Your request for it is filed with UCT’s data requests.',
  filed: true,
}

describe('the data gap', () => {
  it('is read off the server\'s body, and is absent without one', () => {
    expect(dataGapOf({ data_gap: GAP })).toEqual({ dataGap: {
      said: GAP.said, families: ['economic_data'], filed: true,
      sources: [{ symbol: 'ECON:USCPI', name: 'CPI-U All Items', agency: 'U.S. Bureau of Labor Statistics' }] } })
    expect(dataGapOf({})).toEqual({})
    expect(dataGapOf({ data_gap: { said: '' } })).toEqual({})
    expect(dataGapLines({ dataGap: { said: 'x' } })).toEqual(['x'])
    expect(dataGapLines({})).toEqual([])
  })

  it('rides a declined turn and a refused one through the client', async () => {
    const state = newAuthoringState()
    const via = (body) => vi.fn(async () => ({ ok: true, status: 200, json: async () => body }))
    const ok = await converseTurn({ message: 'plot CPI', state, fetchImpl: via({
      ok: true, disposition: 'unsupported', reply: 'No.', turn: 'noop',
      envelope: { contract: 'uct.authoring.patch/1', baseRevision: 0, ops: [], disposition: 'unsupported' }, data_gap: GAP }) })
    const refused = await converseTurn({ message: 'plot CPI', state, fetchImpl: via(
      { ok: false, gate: 'concept:ungrounded', reason: 'No.', data_gap: GAP }) })
    expect(ok.ok).toBe(true)
    expect(refused.ok).toBe(false)
    expect(dataGapLines(ok)).toEqual([GAP.said])
    expect(dataGapLines(refused)).toEqual([GAP.said])
    expect(refused.dataGap.filed).toBe(true)
  })
})
